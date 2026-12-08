import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type {
    AdapterMetadata,
    ConfigField,
    Health,
    SendParams,
    SendResult,
    ValidateResult,
    WebhookResult,
    WebhookStatus
} from '@thormail/tooling/adapter-types';

const BASE_URL = 'https://api.resend.com';

/** ThorMail stops waiting at 30 seconds, so the adapter gives up before. */
const REQUEST_TIMEOUT_MS = 20_000;

/** Webhooks older (or newer) than this many seconds are refused. */
const WEBHOOK_TOLERANCE_SECONDS = 300;

/** Seconds to stop using the adapter after a rate limit, when Resend does not say how long. */
const DEFAULT_PAUSE_SECONDS = 60;
const DAILY_QUOTA_PAUSE_SECONDS = 3600;
const MONTHLY_QUOTA_PAUSE_SECONDS = 86_400;

export interface ResendConfig {
    apiKey?: string;
    fromEmail?: string;
    fromName?: string;
    webhookSigningSecret?: string;
    custom_name?: string;
}

type Json = Record<string, unknown>;

/** The answer of the Resend API: the status, the headers and the JSON body (or `{ message }` when it is not JSON). */
interface ApiResponse {
    ok: boolean;
    status: number;
    headers: Headers;
    data: Json;
}

type ApiResult = { kind: 'response'; response: ApiResponse } | { kind: 'network-error'; message: string };

/** Resend events that ThorMail understands. The other ones (`email.sent`, `email.delivery_delayed`, ...) are ignored. */
const EVENT_STATUS = new Map<string, WebhookStatus>([
    ['email.delivered', 'DELIVERED'],
    ['email.bounced', 'HARD-REJECT'],
    ['email.complained', 'COMPLAINED'],
    ['email.clicked', 'CLICKED'],
    ['email.opened', 'OPENED']
]);

export default class ResendAdapter {
    readonly #config: ResendConfig;

    /** Defines the configuration form schema for the dashboard. */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'apiKey',
                label: 'API Key',
                type: 'password',
                required: true,
                placeholder: 're_123...',
                hint: 'Your Resend API Key.',
                group: 'authentication'
            },
            {
                name: 'fromEmail',
                label: 'From Email',
                type: 'text',
                required: true,
                placeholder: 'onboarding@resend.dev',
                hint: 'The email address to send from (must be a verified domain).',
                group: 'defaults'
            },
            {
                name: 'webhookSigningSecret',
                label: 'Webhook Signing Secret',
                type: 'password',
                required: false,
                placeholder: 'whsec_...',
                hint: 'The signing secret to verify webhook events from Resend.',
                group: 'security'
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
                name: 'custom_name',
                label: 'Adapter Name',
                type: 'text',
                required: false,
                placeholder: 'Production Resend',
                hint: 'Internal name for this adapter instance.',
                group: 'settings'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'Resend',
            description: 'Send emails via Resend API.',
            group: 'transactional'
        };
    }

    /** The constructor only keeps the configuration: it makes no network call. */
    constructor(config: ResendConfig) {
        this.#config = config;
    }

    /** Makes a request to the Resend API. Network errors and timeouts are returned, not thrown. */
    async #request(
        method: 'GET' | 'POST',
        endpoint: string,
        body?: Json,
        extraHeaders?: HeaderMap
    ): Promise<ApiResult> {
        const init: RequestInit = {
            method,
            headers: {
                Authorization: `Bearer ${this.#config.apiKey ?? ''}`,
                'Content-Type': 'application/json',
                ...extraHeaders
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        };
        if (body) init.body = JSON.stringify(body);

        try {
            const response = await fetch(`${BASE_URL}${endpoint}`, init);
            const text = await response.text();
            return {
                kind: 'response',
                response: {
                    ok: response.ok,
                    status: response.status,
                    headers: response.headers,
                    data: parseJson(text)
                }
            };
        } catch (error) {
            return { kind: 'network-error', message: errorMessage(error) };
        }
    }

    /**
     * Validates the configuration by checking if the API Key is valid
     * and if the sender domain is verified.
     * Ref: https://resend.com/docs/api-reference/domains/list-domains
     */
    async validateConfig(): Promise<ValidateResult> {
        const result = await this.#request('GET', '/domains');
        if (result.kind === 'network-error') return connectionFailed(`Network Error: ${result.message}`);
        if (!result.response.ok) return connectionFailed(describeError(result.response.data));

        const domains = result.response.data['data'];
        const senderDomain = this.#config.fromEmail?.split('@')[1];
        if (senderDomain && Array.isArray(domains)) {
            const domain = (domains as unknown[]).find(
                (entry): entry is Json => isRecord(entry) && entry['name'] === senderDomain
            );
            if (!domain) {
                return {
                    success: false,
                    message: `Domain "${senderDomain}" is not registered in your Resend account.`,
                    canValidate: true
                };
            }
            if (domain['status'] !== 'verified') {
                return {
                    success: false,
                    message: `Domain "${senderDomain}" is not verified (status: ${String(domain['status'])}).`,
                    canValidate: true
                };
            }
        }

        return {
            success: true,
            message: 'Successfully connected to Resend. Domain is verified.',
            canValidate: true
        };
    }

    /** Checks if the service is reachable. */
    async healthCheck(): Promise<Health> {
        const result = await this.#request('GET', '/domains');
        return result.kind === 'response' && result.response.ok ? 'HEALTHY' : 'UNHEALTHY';
    }

    /**
     * Sends an email via Resend.
     * Ref: https://resend.com/docs/api-reference/emails/send-email
     */
    async sendMail({ to, subject, body, data, idempotencyKey }: SendParams): Promise<SendResult> {
        let payload: Json;
        try {
            payload = this.#buildPayload(to, subject, body, data);
        } catch (error) {
            if (error instanceof SecurityError) {
                return { success: false, error: error.message, isTemporary: false, isLocalError: true };
            }
            return { success: false, error: `Unexpected Error: ${errorMessage(error)}`, isTemporary: false };
        }

        // Ref: https://resend.com/docs/api-reference/introduction#idempotency
        const extraHeaders: HeaderMap | undefined = idempotencyKey
            ? { 'Idempotency-Key': createHash('sha1').update(idempotencyKey).digest('hex') }
            : undefined;

        const result = await this.#request('POST', '/emails', payload, extraHeaders);
        if (result.kind === 'network-error') {
            return { success: false, error: `Network Error: ${result.message}`, isTemporary: true };
        }
        const { response } = result;
        if (!response.ok) return failure(response, payload);

        const id = response.data['id'];
        return {
            success: true,
            ...(typeof id === 'string' ? { id } : {}),
            response: response.data,
            isTemporary: false
        };
    }

    #buildPayload(to: string, subject: string | undefined, body: string | undefined, data: Json): Json {
        const { fromName, fromEmail } = this.#config;
        const headers: Json = isRecord(data['headers']) ? { ...data['headers'] } : {};

        const tags = Array.isArray(data['tags'])
            ? (data['tags'] as unknown[]).filter(isRecord).map((tag) => ({
                  name: tag['Name'] ?? tag['name'],
                  value: tag['Value'] ?? tag['value']
              }))
            : [];

        const payload: Json = {
            from: fromName ? `"${fromName}" <${fromEmail ?? ''}>` : (fromEmail ?? ''),
            to: toList(to),
            subject,
            html: body,
            headers,
            tags: tags.length > 0 ? tags : undefined
        };

        if (data['text']) payload['text'] = data['text'];
        if (data['cc']) payload['cc'] = toList(data['cc']);
        if (data['bcc']) payload['bcc'] = toList(data['bcc']);
        if (data['replyTo']) payload['reply_to'] = data['replyTo'];
        // Fallback for Reply-To in headers if not in top-level data
        else if (headers['Reply-To']) payload['reply_to'] = headers['Reply-To'];

        payload['attachments'] = Array.isArray(data['attachments'])
            ? (data['attachments'] as unknown[]).filter(isRecord).map(toAttachment)
            : [];

        return payload;
    }

    /**
     * Processes webhooks from Resend. Resend signs them with Svix.
     * Ref: https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests
     *
     * When `webhookSigningSecret` is set, a missing, wrong or old signature throws.
     * When it is not set, the event is accepted without verification.
     */
    webhook(
        event: unknown,
        headers: Record<string, string | string[] | undefined>,
        rawBody?: Buffer
    ): Promise<WebhookResult> {
        try {
            const secret = this.#config.webhookSigningSecret;
            if (secret) verifySignature(secret, headers, rawBody);
            return Promise.resolve(mapEvent(event));
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error('Webhook rejected'));
        }
    }
}

type HeaderMap = Record<string, string>;

class SecurityError extends Error {}

function isRecord(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function parseJson(text: string): Json {
    if (!text) return {};
    try {
        const parsed: unknown = JSON.parse(text);
        return isRecord(parsed) ? parsed : { message: text };
    } catch {
        return { message: text };
    }
}

function connectionFailed(reason: string): ValidateResult {
    return { success: false, message: `Connection failed: ${reason}`, canValidate: true };
}

/** `name: message` of an error body of Resend: `{ name, message, statusCode }`. */
function describeError(body: Json): string {
    const name = stringOr(body['name'] ?? body['code'], 'unknown_error');
    return `${name}: ${stringOr(body['message'], 'An unknown error occurred.')}`;
}

function stringOr(value: unknown, fallback: string): string {
    return typeof value === 'string' && value ? value : fallback;
}

/** A recipient list can be a text, a list or a list of lists. */
function toList(value: unknown): unknown[] {
    return Array.isArray(value) ? (value as unknown[]).flat() : [value];
}

/** Attachments can only be downloaded from a web address: a local path would read a file of the server. */
function toAttachment(attachment: Json): Json {
    const path = attachment['path'];
    if (typeof path === 'string' && !/^https?:\/\//i.test(path)) {
        throw new SecurityError(
            "Security Error: Local file paths are not allowed. Use 'path' or 'href' with a valid URL."
        );
    }
    const content = attachment['content'];
    return {
        filename: attachment['filename'],
        content: typeof content === 'string' && content ? Buffer.from(content).toString('base64') : undefined,
        path: typeof path === 'string' ? path : undefined,
        content_id: attachment['contentId'] || attachment['content_id'] || attachment['cid'] || undefined
    };
}

/**
 * A Resend error becomes a result. Only a rate limit (429) or a server error (5xx) can be tried again.
 * Any other answer of Resend ends the job.
 */
function failure(response: ApiResponse, payload: Json): SendResult {
    const { status, data } = response;
    const errorName = stringOr(data['name'] ?? data['code'], 'unknown_error');

    // Two sends with the same key at the same time: the first one is in progress, so another send would be a duplicate.
    if (errorName === 'concurrent_idempotent_requests') {
        const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex').substring(0, 16);
        return {
            success: true,
            id: `concurrent_id_${hash}`,
            message: 'Request in progress (Concurrent), Must be validated in your resend dashboard',
            isTemporary: false
        };
    }

    const result: SendResult = {
        success: false,
        error: describeError(data),
        isTemporary: status === 429 || status >= 500,
        errorCode: errorName
    };

    if (status === 429) {
        result.pauseDuration = pauseSeconds(errorName, response.headers);
    }
    if (errorName === 'invalid_idempotent_request') {
        result.message = 'Idempotency key is invalid';
    }
    return result;
}

function pauseSeconds(errorName: string, headers: Headers): number {
    if (errorName === 'daily_quota_exceeded') return DAILY_QUOTA_PAUSE_SECONDS;
    if (errorName === 'monthly_quota_exceeded') return MONTHLY_QUOTA_PAUSE_SECONDS;
    const retryAfter = Number.parseInt(headers.get('Retry-After') ?? '', 10);
    return Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : DEFAULT_PAUSE_SECONDS;
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === name) return Array.isArray(value) ? value.join(' ') : value;
    }
    return undefined;
}

/** Verifies the Svix signature over the raw body: `HMAC-SHA256(secret, "<id>.<timestamp>.<body>")`. Throws when it is not valid. */
function verifySignature(
    secret: string,
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer | undefined
): void {
    const id = headerValue(headers, 'svix-id');
    const timestamp = headerValue(headers, 'svix-timestamp');
    const signatures = headerValue(headers, 'svix-signature');
    if (!id || !timestamp || !signatures) throw new Error('Missing webhook signature headers');
    if (!rawBody) throw new Error('Webhook signature cannot be verified without the raw body');

    const seconds = Number(timestamp);
    if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > WEBHOOK_TOLERANCE_SECONDS) {
        throw new Error('Webhook timestamp is outside the allowed time window');
    }

    const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
    const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest();

    const valid = signatures.split(' ').some((entry) => {
        const [scheme, value] = entry.split(',');
        if (scheme !== 'v1' || !value) return false;
        const received = Buffer.from(value, 'base64');
        return received.length === expected.length && timingSafeEqual(received, expected);
    });
    if (!valid) throw new Error('Invalid webhook signature');
}

/** Maps a Resend event to a ThorMail status. Returns null for the events that are not mapped. */
function mapEvent(event: unknown): WebhookResult {
    if (!isRecord(event) || typeof event['type'] !== 'string') return null;
    const status = EVENT_STATUS.get(event['type']);
    const data = event['data'];
    if (!status || !isRecord(data) || typeof data['email_id'] !== 'string') return null;
    return { status, messageId: data['email_id'] };
}
