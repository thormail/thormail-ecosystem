import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
    AdapterMetadata,
    ConfigField,
    Health,
    SendParams,
    SendResult,
    ValidateResult,
    WebhookEvent,
    WebhookResult,
    WebhookStatus
} from '@thormail/tooling/adapter-types';

/**
 * Mandrill Email Adapter for ThorMail
 *
 * Sends transactional emails via Mailchimp's Mandrill Transactional API.
 *
 * API Reference: https://mailchimp.com/developer/transactional/api/messages/send-new-message/
 * Webhooks: https://mailchimp.com/developer/transactional/docs/webhooks/
 */

const BASE_URL = 'https://mandrillapp.com/api/1.0';
/** ThorMail stops waiting at 30 seconds, so every request gives up before. */
const REQUEST_TIMEOUT_MS = 20_000;
/** Pause after a rate limit when Mandrill sends no Retry-After header. */
const DEFAULT_PAUSE_SECONDS = 60;

/** Errors where a new try cannot work. Ref: https://mailchimp.com/developer/transactional/docs/error-glossary/ */
const PERMANENT_ERRORS = new Set([
    'ValidationError',
    'Invalid_Key',
    'Invalid_Reject',
    'Unknown_Message',
    'Unknown_Template',
    'Unknown_Subaccount',
    'Unknown_Sender',
    'Unknown_Url',
    'Unknown_TrackingDomain',
    'Unknown_Webhook',
    'Unknown_InboundDomain',
    'Unknown_InboundRoute',
    'Unknown_Export',
    'Invalid_CustomDNS',
    'Invalid_CustomDNSPending',
    'Invalid_Sender',
    'Invalid_Template',
    'Invalid_Tag_Name'
]);
/** Errors that Mandrill names as passing problems. */
const TEMPORARY_ERRORS = new Set(['GeneralError', 'ServiceUnavailable']);

/** Mandrill event types and the status of the ThorMail core. Other events are ignored. */
const STATUS_MAP: Record<string, WebhookStatus> = {
    hard_bounce: 'HARD-REJECT',
    soft_bounce: 'SOFT-REJECT',
    delivered: 'DELIVERED',
    open: 'OPENED',
    click: 'CLICKED',
    spam: 'COMPLAINED',
    reject: 'HARD-REJECT'
};

export interface MandrillConfig {
    apiKey?: string;
    fromEmail?: string;
    fromName?: string;
    subaccount?: string;
    webhookKey?: string;
    webhookUrl?: string;
    custom_name?: string;
}

type Json = Record<string, unknown>;

type RequestResult = { ok: true; data: unknown } | { ok: false; failure: SendResult };

interface SecurityError extends Error {
    code: 'E_SECURITY';
}

/** The download of an attachment failed. */
class DownloadError extends Error {
    readonly isTemporary: boolean;
    constructor(message: string, isTemporary: boolean) {
        super(message);
        this.isTemporary = isTemporary;
    }
}

function isRecord(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** A value that can be one address or a list of them. */
function toList(value: unknown): unknown[] {
    return Array.isArray(value) ? value.flat() : [value];
}

function isBase64(value: string): boolean {
    return Buffer.from(value, 'base64').toString('base64') === value;
}

/** Attachments can only be downloaded from a web address: a local path would read a file of the server. */
function checkAttachmentUrl(url: unknown): string {
    if (typeof url !== 'string') {
        throw Object.assign(new Error('Security Error: Attachment URL must be a string.'), {
            code: 'E_SECURITY' as const,
            responseCode: 553
        });
    }
    const lower = url.toLowerCase();
    if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
        throw Object.assign(
            new Error('Security Error: Local file paths are not allowed. Use a valid HTTP/HTTPS URL.'),
            {
                code: 'E_SECURITY' as const,
                responseCode: 553
            }
        );
    }
    return url;
}

function isSecurityError(error: unknown): error is SecurityError {
    return error instanceof Error && (error as { code?: unknown }).code === 'E_SECURITY';
}

/** Seconds of the Retry-After header, when it is a number. */
function retryAfterSeconds(header: string | null): number | undefined {
    if (header === null) return undefined;
    const seconds = Number(header);
    return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : undefined;
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== name) continue;
        return Array.isArray(value) ? value[0] : value;
    }
    return undefined;
}

export default class MandrillEmailAdapter {
    readonly #config: MandrillConfig;

    /**
     * Defines the configuration form schema for the frontend.
     * Ref: https://mailchimp.com/developer/transactional/docs/authentication/
     */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'apiKey',
                label: 'API Key',
                type: 'password',
                required: true,
                placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
                hint: 'Your Mandrill API Key. Get it from Settings > SMTP & API Info in your Mandrill dashboard.',
                group: 'authentication'
            },
            {
                name: 'fromEmail',
                label: 'From Email',
                type: 'text',
                required: true,
                placeholder: 'noreply@example.com',
                hint: 'The default sender email address. Must be a verified domain in Mandrill.',
                group: 'defaults'
            },
            {
                name: 'fromName',
                label: 'From Name',
                type: 'text',
                required: false,
                placeholder: 'My App',
                hint: 'The default friendly name for the sender.',
                group: 'defaults'
            },
            {
                name: 'subaccount',
                label: 'Subaccount ID',
                type: 'text',
                required: false,
                placeholder: 'my-subaccount',
                hint: 'Optional default subaccount to use for sending. Can be overridden per message via data.subaccount.',
                group: 'settings'
            },
            {
                name: 'webhookKey',
                label: 'Webhook Authentication Key',
                type: 'password',
                required: false,
                placeholder: '',
                hint: 'The authentication key for verifying webhook signatures. Found in your Mandrill webhook settings.',
                group: 'security'
            },
            {
                name: 'webhookUrl',
                label: 'Webhook URL',
                type: 'text',
                required: false,
                placeholder: 'https://your-thormail-instance.com/webhook/mandrill',
                hint: 'The exact URL configured in Mandrill for webhooks. Required for signature verification.',
                group: 'security'
            },
            {
                name: 'custom_name',
                label: 'Adapter Name',
                type: 'text',
                required: false,
                placeholder: 'Production Mandrill',
                hint: 'Internal name for this adapter instance.',
                group: 'settings'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'Mandrill Email',
            description: 'Send transactional emails via Mailchimp Mandrill API.',
            group: 'transactional'
        };
    }

    /** The constructor makes no network calls. */
    constructor(config: MandrillConfig) {
        this.#config = config;
    }

    /**
     * Makes a request to the Mandrill API. Mandrill uses POST for all endpoints, with the API key in the body.
     * Ref: https://mailchimp.com/developer/transactional/docs/fundamentals/
     */
    async #request(endpoint: string, body: Json = {}): Promise<RequestResult> {
        let response: Response;
        try {
            response = await fetch(`${BASE_URL}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ key: this.#config.apiKey, ...body }),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
        } catch (error) {
            // Network errors and timeouts can be tried again.
            return {
                ok: false,
                failure: { success: false, error: `Network Error: ${errorMessage(error)}`, isTemporary: true }
            };
        }

        let data: unknown;
        try {
            const text = await response.text();
            try {
                data = text ? JSON.parse(text) : {};
            } catch {
                data = { message: text };
            }
        } catch (error) {
            return {
                ok: false,
                failure: { success: false, error: `Network Error: ${errorMessage(error)}`, isTemporary: true }
            };
        }

        if (!response.ok || (isRecord(data) && data['status'] === 'error')) {
            return { ok: false, failure: this.#failure(isRecord(data) ? data : {}, response) };
        }
        return { ok: true, data };
    }

    /**
     * Turns a Mandrill error into a result. Only 429, 5xx and the errors that Mandrill names as passing can be tried
     * again. Ref: https://mailchimp.com/developer/transactional/docs/error-glossary/
     */
    #failure(errorBody: Json, response: Response): SendResult {
        const status = response.status;
        const name = typeof errorBody['name'] === 'string' ? errorBody['name'] : 'Unknown';
        const message = typeof errorBody['message'] === 'string' ? errorBody['message'] : 'An unknown error occurred.';
        const code = errorBody['code'] ?? status;

        const isTemporary =
            !PERMANENT_ERRORS.has(name) && (TEMPORARY_ERRORS.has(name) || status === 429 || status >= 500);

        const result: SendResult = { success: false, error: `${name}: ${message}`, isTemporary, errorCode: code };
        if (status === 429) {
            result.pauseDuration = retryAfterSeconds(response.headers.get('retry-after')) ?? DEFAULT_PAUSE_SECONDS;
        }
        return result;
    }

    /**
     * Validates the configuration by pinging Mandrill.
     * Ref: https://mailchimp.com/developer/transactional/api/users/ping-2/
     */
    async validateConfig(): Promise<ValidateResult> {
        try {
            const result = await this.#request('/users/ping2.json');
            if (!result.ok) {
                return {
                    success: false,
                    message: `Connection failed: ${result.failure.error ?? 'unknown error'}`,
                    canValidate: true
                };
            }
            if (isRecord(result.data) && result.data['PING'] === 'PONG!') {
                return { success: true, message: 'Successfully connected to Mandrill.', canValidate: true };
            }
            return { success: true, message: 'Connected to Mandrill API.', canValidate: true };
        } catch (error) {
            return { success: false, message: `Connection failed: ${errorMessage(error)}`, canValidate: true };
        }
    }

    /**
     * Checks if the service is reachable.
     * Ref: https://mailchimp.com/developer/transactional/api/users/ping/
     */
    async healthCheck(): Promise<Health> {
        try {
            const result = await this.#request('/users/ping.json');
            return result.ok ? 'HEALTHY' : 'UNHEALTHY';
        } catch {
            return 'UNHEALTHY';
        }
    }

    /** Downloads a remote file and returns its base64 content. */
    async #downloadAttachment(url: string): Promise<{ content: string; type: string }> {
        let response: Response;
        try {
            response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        } catch (error) {
            throw new DownloadError(`Failed to download attachment: ${errorMessage(error)}`, true);
        }
        if (!response.ok) {
            throw new DownloadError(
                `Failed to download attachment: ${response.statusText}`,
                response.status === 429 || response.status >= 500
            );
        }
        const type = response.headers.get('content-type') ?? 'application/octet-stream';
        try {
            const buffer = await response.arrayBuffer();
            return { content: Buffer.from(buffer).toString('base64'), type };
        } catch (error) {
            throw new DownloadError(`Failed to download attachment: ${errorMessage(error)}`, true);
        }
    }

    /**
     * Builds the attachments of the message. With a CID they are inline images, without it regular attachments.
     * Ref: https://mailchimp.com/developer/transactional/api/messages/send-new-message/#body-message-attachments
     */
    async #buildAttachments(list: unknown[]): Promise<{ attachments: Json[]; images: Json[] }> {
        const attachments: Json[] = [];
        const images: Json[] = [];
        for (const item of list) {
            if (!isRecord(item)) continue;
            let content = item['content'];
            let type =
                [item['type'], item['contentType']].find((value) => typeof value === 'string' && value !== '') ??
                'application/octet-stream';

            const url = item['path'] || item['href'] || item['url'];
            if (url) {
                const downloaded = await this.#downloadAttachment(checkAttachmentUrl(url));
                content = downloaded.content;
                type = item['type'] || downloaded.type;
            } else if (typeof content === 'string' && content && !isBase64(content)) {
                content = Buffer.from(content).toString('base64');
            }

            const cid = item['cid'] || item['content_id'] || item['contentId'];
            if (cid) {
                images.push({ type, name: cid, content });
            } else {
                attachments.push({ type, name: item['filename'] || item['name'] || 'attachment', content });
            }
        }
        return { attachments, images };
    }

    /**
     * Sends an email via Mandrill.
     * Ref: https://mailchimp.com/developer/transactional/api/messages/send-new-message/
     * Mandrill has no idempotency key for sending, so `idempotencyKey` is not sent.
     */
    async sendMail({ to, subject, body, data }: SendParams): Promise<SendResult> {
        try {
            const message: Json = {
                html: body,
                subject,
                from_email: this.#config.fromEmail,
                from_name: this.#config.fromName ?? '',
                to: toList(to).map((email) => ({ email, type: 'to' })),
                important: false,
                track_opens: true,
                track_clicks: true,
                auto_text: true,
                auto_html: false,
                inline_css: false,
                url_strip_qs: false,
                preserve_recipients: false,
                view_content_link: false
            };
            const recipients = message['to'] as Json[];
            const headers: Json = {};
            message['headers'] = headers;

            if (data['cc']) for (const email of toList(data['cc'])) recipients.push({ email, type: 'cc' });
            if (data['bcc']) for (const email of toList(data['bcc'])) recipients.push({ email, type: 'bcc' });

            if (data['replyTo']) headers['Reply-To'] = data['replyTo'];
            if (isRecord(data['headers'])) Object.assign(headers, data['headers']);

            if (data['text']) {
                message['text'] = data['text'];
                message['auto_text'] = false;
            }

            const subaccount = data['subaccount'] || this.#config.subaccount;
            if (subaccount) message['subaccount'] = subaccount;

            if (Array.isArray(data['tags'])) {
                message['tags'] = data['tags'].map((tag: unknown) => {
                    if (typeof tag === 'string') return tag;
                    if (isRecord(tag)) return tag['name'] || tag['Name'] || JSON.stringify(tag);
                    return JSON.stringify(tag);
                });
            }

            if (isRecord(data['metadata'])) message['metadata'] = data['metadata'];
            if (typeof data['trackOpens'] === 'boolean') message['track_opens'] = data['trackOpens'];
            if (typeof data['trackClicks'] === 'boolean') message['track_clicks'] = data['trackClicks'];
            if (Array.isArray(data['global_merge_vars'])) message['global_merge_vars'] = data['global_merge_vars'];
            if (Array.isArray(data['merge_vars'])) message['merge_vars'] = data['merge_vars'];
            if (data['google_analytics_domains'])
                message['google_analytics_domains'] = data['google_analytics_domains'];
            if (data['google_analytics_campaign']) {
                message['google_analytics_campaign'] = data['google_analytics_campaign'];
            }

            if (Array.isArray(data['attachments'])) {
                const { attachments, images } = await this.#buildAttachments(data['attachments']);
                if (attachments.length > 0) message['attachments'] = attachments;
                if (images.length > 0) message['images'] = images;
            }

            // `async: false` sends synchronously to get the result at once.
            const payload: Json = { message, async: false };
            if (data['ip_pool']) payload['ip_pool'] = data['ip_pool'];
            if (data['send_at']) payload['send_at'] = data['send_at'];

            const result = await this.#request('/messages/send.json', payload);
            if (!result.ok) return result.failure;

            // Mandrill answers with one result for each recipient. ThorMail uses the first one.
            const first: unknown = Array.isArray(result.data) ? result.data[0] : result.data;
            const sendResult: Json = isRecord(first) ? first : {};
            const id = typeof sendResult['_id'] === 'string' ? sendResult['_id'] : undefined;

            // Statuses: sent, queued, scheduled, rejected, invalid
            if (sendResult['status'] === 'rejected' || sendResult['status'] === 'invalid') {
                const reason =
                    typeof sendResult['reject_reason'] === 'string' ? sendResult['reject_reason'] : 'Unknown reason';
                const failed: SendResult = {
                    success: false,
                    error: `Message ${sendResult['status']}: ${reason}`,
                    isTemporary: false
                };
                if (id !== undefined) failed.id = id;
                return failed;
            }

            const sent: SendResult = { success: true, response: sendResult, isTemporary: false };
            if (id !== undefined) sent.id = id;
            return sent;
        } catch (error) {
            if (isSecurityError(error)) {
                return {
                    success: false,
                    error: error.message,
                    isTemporary: false,
                    isLocalError: true,
                    code: error.code
                };
            }
            if (error instanceof DownloadError) {
                return { success: false, error: error.message, isTemporary: error.isTemporary };
            }
            // A fault that is not a network error or a timeout would fail again, so ThorMail must not retry it.
            return { success: false, error: `Unexpected Error: ${errorMessage(error)}`, isTemporary: false };
        }
    }

    /**
     * Processes webhooks from Mandrill. Mandrill sends a POST with `application/x-www-form-urlencoded` and one field,
     * `mandrill_events`, with a JSON list of events. Ref: https://mailchimp.com/developer/transactional/docs/webhooks/
     *
     * When `webhookKey` is set, the `X-Mandrill-Signature` header must be right, or this throws.
     * Mandrill signs no timestamp, so there is no check for old requests.
     */
    webhook(
        event: unknown,
        headers: Record<string, string | string[] | undefined>,
        rawBody?: Buffer
    ): Promise<WebhookResult> {
        try {
            const fields = rawBody ? Object.fromEntries(new URLSearchParams(rawBody.toString('utf8'))) : undefined;
            const body: Json = isRecord(event) ? event : {};

            if (this.#config.webhookKey) this.#verifySignature(fields ?? body, headers);

            return Promise.resolve(this.#mapEvents(body['mandrill_events'] ?? fields?.['mandrill_events']));
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
    }

    /**
     * The signature is `base64(HMAC-SHA1(webhookKey, webhookUrl + each field name and value, sorted by name))`.
     * Ref: https://mailchimp.com/developer/transactional/docs/webhooks/#authenticating-webhook-requests
     */
    #verifySignature(fields: Json, headers: Record<string, string | string[] | undefined>): void {
        const { webhookKey, webhookUrl } = this.#config;
        if (!webhookKey || !webhookUrl) {
            throw new Error('Webhook signature cannot be checked: set the Webhook URL together with the key.');
        }
        const received = headerValue(headers, 'x-mandrill-signature');
        if (!received) throw new Error('Missing X-Mandrill-Signature header.');

        let signed = webhookUrl;
        for (const key of Object.keys(fields).sort()) signed += key + String(fields[key]);
        const expected = createHmac('sha1', webhookKey).update(signed).digest('base64');

        const a = Buffer.from(received);
        const b = Buffer.from(expected);
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
            throw new Error('Invalid Mandrill webhook signature.');
        }
    }

    /** Maps the events to statuses of the core. Returns null when none can be mapped. */
    #mapEvents(raw: unknown): WebhookResult {
        let events: unknown = raw;
        if (typeof raw === 'string') {
            try {
                events = JSON.parse(raw);
            } catch {
                return null;
            }
        }
        if (!Array.isArray(events)) return null;

        const results: WebhookEvent[] = [];
        for (const item of events) {
            if (!isRecord(item) || typeof item['event'] !== 'string') continue;
            const status = STATUS_MAP[item['event']];
            const msg = isRecord(item['msg']) ? item['msg'] : {};
            const messageId = msg['_id'];
            if (!status || typeof messageId !== 'string') continue;
            results.push({ status, messageId, timestamp: item['ts'], event: item['event'] });
        }
        return results.length > 0 ? results : null;
    }
}
