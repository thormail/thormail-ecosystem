import { createVerify, X509Certificate } from 'node:crypto';
import {
    GetAccountCommand,
    SESv2Client,
    SendEmailCommand,
    type SESv2ClientConfig,
    type SendEmailCommandInput
} from '@aws-sdk/client-sesv2';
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

/** ThorMail stops waiting at 30 seconds, so every request gives up before. */
const REQUEST_TIMEOUT_MS = 20_000;
const CERTIFICATE_TIMEOUT_MS = 5_000;
/** Pause after a throttling answer that has no `Retry-After` header, in seconds. */
const DEFAULT_PAUSE_SECONDS = 60;
const MAX_PAUSE_SECONDS = 3600;
/** SNS may retry a delivery for a long time, so only very old messages are refused. */
const SNS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SNS_MAX_FUTURE_MS = 5 * 60 * 1000;
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(?:\.cn)?$/;
const CERTIFICATE_CACHE_LIMIT = 20;

const TEMPORARY_ERROR_NAMES = new Set([
    'ThrottlingException',
    'LimitExceededException',
    'ServiceUnavailable',
    'InternalFailure',
    'RequestTimeout',
    'NetworkingError',
    'TimeoutError',
    'AbortError',
    'TooManyRequestsException'
]);
const THROTTLING_ERROR_NAMES = new Set(['ThrottlingException', 'LimitExceededException', 'TooManyRequestsException']);
const TEMPORARY_NETWORK_CODES = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EPIPE',
    'UND_ERR_CONNECT_TIMEOUT'
]);

export interface SesConfig {
    region?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    fromEmail?: string;
    fromName?: string;
    custom_name?: string;
    endpoint?: string;
    /** Check the Amazon SNS signature of webhook notifications. Off by default. */
    verifySnsSignature?: boolean | string;
    /** With signature checks on, accept only this topic. */
    snsTopicArn?: string;
}

interface SesError extends Error {
    code?: string;
    $metadata?: { httpStatusCode?: number };
    $response?: { headers?: Record<string, string | undefined> };
}

interface Attachment {
    filename: string;
    content: string;
    contentType: string;
    cid?: string;
}

interface MimeParams {
    from: string;
    to: string;
    cc: string | null;
    bcc: string | null;
    replyTo: string | null;
    subject: string;
    htmlBody: string;
    textBody: string | null;
    headers: Record<string, string>;
    attachments: Attachment[];
    inlineImages: Attachment[];
}

interface Tag {
    Name: string;
    Value: string;
}

type JsonObject = Record<string, unknown>;

/** A failure that already knows if another try can work. */
class AdapterError extends Error {
    readonly code: string | undefined;
    readonly temporary: boolean;

    constructor(message: string, options: { code?: string; temporary?: boolean } = {}) {
        super(message);
        this.name = 'AdapterError';
        this.code = options.code;
        this.temporary = options.temporary ?? false;
    }
}

function isObject(value: unknown): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
}

function toList(value: unknown): string[] {
    if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
    return typeof value === 'string' && value !== '' ? [value] : [];
}

function joinList(value: unknown): string | null {
    const list = toList(value);
    return list.length > 0 ? list.join(', ') : null;
}

function isTrue(value: unknown): boolean {
    return value === true || value === 'true';
}

function errorStatus(error: SesError): number | undefined {
    return error.$metadata?.httpStatusCode;
}

/** Seconds to wait, from a `Retry-After` header in seconds or as a date. */
function retryAfterSeconds(error: SesError): number {
    const header = error.$response?.headers?.['retry-after'];
    if (header !== undefined) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.ceil(seconds), MAX_PAUSE_SECONDS);
        const date = Date.parse(header);
        if (!Number.isNaN(date)) return Math.min(Math.max(Math.ceil((date - Date.now()) / 1000), 0), MAX_PAUSE_SECONDS);
    }
    return DEFAULT_PAUSE_SECONDS;
}

function isTemporaryError(error: SesError): boolean {
    const status = errorStatus(error);
    return (
        TEMPORARY_ERROR_NAMES.has(error.name) ||
        (error.code !== undefined && TEMPORARY_NETWORK_CODES.has(error.code)) ||
        status === 429 ||
        (status !== undefined && status >= 500)
    );
}

function isThrottling(error: SesError): boolean {
    return THROTTLING_ERROR_NAMES.has(error.name) || errorStatus(error) === 429;
}

/** Certificates of SNS that were already downloaded, by address. They do not change, and are public. */
const certificateCache = new Map<string, X509Certificate>();

export default class SESAdapter {
    readonly #config: SesConfig;
    readonly #client: SESv2Client;

    /** Defines the configuration form schema for the dashboard. */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'region',
                label: 'AWS Region',
                type: 'text',
                required: true,
                defaultValue: 'us-east-1',
                placeholder: 'us-east-1',
                hint: 'The AWS region where your SES account is located.',
                group: 'main'
            },
            {
                name: 'accessKeyId',
                label: 'Access Key ID',
                type: 'text',
                required: true,
                placeholder: 'AKIA...',
                hint: 'AWS Access Key ID with SES permissions.',
                group: 'authentication'
            },
            {
                name: 'secretAccessKey',
                label: 'Secret Access Key',
                type: 'password',
                required: true,
                placeholder: 'wJalr...',
                hint: 'AWS Secret Access Key.',
                group: 'authentication'
            },
            {
                name: 'fromEmail',
                label: 'From Email',
                type: 'text',
                required: true,
                placeholder: 'sender@example.com',
                hint: 'The default email address verified in SES.',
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
                name: 'custom_name',
                label: 'Adapter Name',
                type: 'text',
                required: false,
                placeholder: 'Production SES',
                hint: 'Internal name for this adapter instance.',
                group: 'settings'
            },
            {
                name: 'endpoint',
                label: 'Custom Endpoint',
                type: 'text',
                required: false,
                placeholder: 'https://email.us-east-1.amazonaws.com',
                hint: 'Optional custom endpoint URL. Leave empty to use default. Useful for AWS-compatible alternatives or testing with local development.',
                group: 'settings'
            },
            {
                name: 'verifySnsSignature',
                label: 'Verify SNS signatures',
                type: 'boolean',
                required: false,
                defaultValue: false,
                hint: 'Webhooks: check the Amazon SNS signature of every notification. Turn it on once your SNS topic sends to ThorMail.',
                group: 'webhooks'
            },
            {
                name: 'snsTopicArn',
                label: 'SNS Topic ARN',
                type: 'text',
                required: false,
                placeholder: 'arn:aws:sns:us-east-1:123456789012:ses-events',
                hint: 'Webhooks: when set together with signature checks, only notifications from this topic are accepted.',
                group: 'webhooks'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'Amazon SES',
            description: 'Send emails via Amazon Simple Email Service (SES) V2.',
            group: 'transactional'
        };
    }

    /** Creating the client does not connect: the first request is made by `validateConfig`, `healthCheck` or `sendMail`. */
    constructor(config: SesConfig) {
        this.#config = config;

        const clientConfig: SESv2ClientConfig = {
            // The core retries and fails over by itself. SDK retries would use up the 30 seconds.
            maxAttempts: 1
        };
        if (config.region) clientConfig.region = config.region;
        if (config.accessKeyId && config.secretAccessKey) {
            clientConfig.credentials = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey };
        }
        if (config.endpoint && config.endpoint.trim() !== '') clientConfig.endpoint = config.endpoint;

        this.#client = new SESv2Client(clientConfig);
    }

    /** Validates the configuration by checking account details. */
    async validateConfig(): Promise<ValidateResult> {
        try {
            await this.#client.send(new GetAccountCommand({}), {
                abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
            return {
                success: true,
                message: 'Successfully connected to Amazon SES v2.',
                canValidate: true
            };
        } catch (error) {
            return {
                success: false,
                message: `Connection failed: ${error instanceof Error ? error.message : String(error)}`,
                canValidate: true
            };
        }
    }

    /**
     * Checks if the service is reachable, and if the sending of the account is paused or in probation.
     */
    async healthCheck(): Promise<Health> {
        try {
            const data = await this.#client.send(new GetAccountCommand({}), {
                abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
            // Sending is disabled for the whole account.
            if (data.SendingEnabled === false) return 'UNHEALTHY';
            // In probation, sending can work but delivery is at risk.
            if (data.EnforcementStatus === 'PROBATION') return 'DEGRADED';
            return 'HEALTHY';
        } catch {
            return 'UNHEALTHY';
        }
    }

    /**
     * Sends an email via Amazon SES v2.
     * Attachments use a raw MIME message that the adapter builds itself.
     * SES has no idempotency key: the key goes in a tag (and in a header of raw messages) for tracking.
     */
    async sendMail({ to, subject, body, data, idempotencyKey }: SendParams): Promise<SendResult> {
        try {
            const options: JsonObject = isObject(data) ? data : {};
            const fromEmail = this.#config.fromEmail ?? '';
            const source = this.#config.fromName ? `"${this.#config.fromName}" <${fromEmail}>` : fromEmail;

            const headers: Record<string, string> = {};
            if (isObject(options.headers)) {
                for (const [key, value] of Object.entries(options.headers)) headers[key] = String(value);
            }
            if (idempotencyKey) headers['X-ThorMail-Idempotency-Key'] = idempotencyKey;

            const tags: Tag[] = [];
            if (idempotencyKey) tags.push({ Name: 'ThorMail-Idempotency-Key', Value: idempotencyKey });
            if (Array.isArray(options.tags)) {
                for (const tag of options.tags) {
                    if (isObject(tag) && typeof tag.Name === 'string' && typeof tag.Value === 'string') {
                        tags.push({ Name: tag.Name, Value: tag.Value });
                    }
                }
            }

            const attachments = Array.isArray(options.attachments) ? options.attachments : [];
            const input: SendEmailCommandInput =
                attachments.length > 0
                    ? await this.#rawInput(source, to, subject ?? '', body ?? '', options, headers, attachments)
                    : this.#simpleInput(source, to, subject ?? '', body ?? '', options);
            if (tags.length > 0) input.EmailTags = tags;

            const result = await this.#client.send(new SendEmailCommand(input), {
                abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });

            const sent: SendResult = { success: true, response: result, isTemporary: false };
            if (result.MessageId !== undefined) sent.id = result.MessageId;
            return sent;
        } catch (error) {
            return this.#failure(error);
        }
    }

    /**
     * Processes a notification of Amazon SNS that carries an event of SES (event publishing or identity notifications).
     * With `verifySnsSignature` on, the signature is checked and a bad one throws, so ThorMail answers 400.
     */
    async webhook(event: unknown): Promise<WebhookResult> {
        const notification = this.#parseEnvelope(event);
        if (notification === null) return null;

        if (isTrue(this.#config.verifySnsSignature)) await this.#verifySnsSignature(notification);

        // Subscriptions have to be confirmed by hand in the AWS console: the adapter never opens an address it receives.
        if (notification.Type !== 'Notification') return null;

        const message = this.#parseMessage(notification.Message);
        return message === null ? null : this.#mapEvent(message);
    }

    #parseEnvelope(event: unknown): JsonObject | null {
        let value = event;
        if (typeof value === 'string') {
            try {
                value = JSON.parse(value) as unknown;
            } catch {
                return null;
            }
        }
        if (!isObject(value) || typeof value.Type !== 'string') return null;
        return value;
    }

    #parseMessage(raw: unknown): JsonObject | null {
        if (isObject(raw)) return raw;
        if (typeof raw !== 'string') return null;
        try {
            const parsed = JSON.parse(raw) as unknown;
            return isObject(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }

    #mapEvent(message: JsonObject): WebhookEvent | null {
        const kind = asString(message.eventType) ?? asString(message.notificationType);
        const mail = isObject(message.mail) ? message.mail : {};
        const messageId = asString(mail.messageId);
        if (kind === undefined || messageId === undefined) return null;

        let status: WebhookStatus;
        let reason: string | undefined;
        switch (kind) {
            case 'Delivery':
                status = 'DELIVERED';
                break;
            case 'Bounce': {
                const bounce = isObject(message.bounce) ? message.bounce : {};
                // A permanent bounce means the address does not work: suppress it. Other bounces can pass.
                status = bounce.bounceType === 'Permanent' ? 'HARD-REJECT' : 'SOFT-REJECT';
                const recipients: unknown[] = Array.isArray(bounce.bouncedRecipients) ? bounce.bouncedRecipients : [];
                const recipient = recipients[0];
                if (isObject(recipient)) reason = asString(recipient.diagnosticCode);
                break;
            }
            case 'Complaint':
                status = 'COMPLAINED';
                break;
            case 'Reject': {
                status = 'REJECTED';
                const reject = isObject(message.reject) ? message.reject : {};
                reason = asString(reject.reason);
                break;
            }
            case 'Open':
                status = 'OPENED';
                break;
            case 'Click':
                status = 'CLICKED';
                break;
            default:
                // Send, DeliveryDelay, Rendering Failure, Subscription: nothing in the job changes.
                return null;
        }
        return reason === undefined ? { messageId, status } : { messageId, status, reason };
    }

    /** Verifies a message of Amazon SNS, as described in "Verifying the signatures of Amazon SNS messages". */
    async #verifySnsSignature(notification: JsonObject): Promise<void> {
        const reject = (reason: string): never => {
            throw new Error(`Invalid SNS message: ${reason}`);
        };

        // Anybody can sign a message with a topic of their own, so the topic of ours must be known.
        const topicArn = this.#config.snsTopicArn?.trim();
        if (!topicArn) return reject('set the SNS topic ARN to verify the signature');
        if (notification.TopicArn !== topicArn) return reject('unexpected topic');

        const signature = asString(notification.Signature);
        const certificateUrl = asString(notification.SigningCertURL);
        const version = notification.SignatureVersion;
        if (signature === undefined || certificateUrl === undefined) return reject('missing signature');
        if (version !== '1' && version !== '2') return reject('unsupported signature version');

        const timestamp = Date.parse(asString(notification.Timestamp) ?? '');
        if (Number.isNaN(timestamp)) return reject('missing timestamp');
        const age = Date.now() - timestamp;
        if (age > SNS_MAX_AGE_MS || age < -SNS_MAX_FUTURE_MS) return reject('timestamp out of range');

        const fields =
            notification.Type === 'Notification'
                ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
                : notification.Type === 'SubscriptionConfirmation' || notification.Type === 'UnsubscribeConfirmation'
                  ? ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
                  : null;
        if (fields === null) return reject('unknown message type');

        let canonical = '';
        for (const field of fields) {
            const value = notification[field];
            if (value === undefined && field === 'Subject') continue;
            if (typeof value !== 'string') return reject(`missing ${field}`);
            canonical += `${field}\n${value}\n`;
        }

        const certificate = await this.#loadCertificate(certificateUrl);
        const verifier = createVerify(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
        verifier.update(canonical, 'utf8');
        let valid = false;
        try {
            valid = verifier.verify(certificate.publicKey, signature, 'base64');
        } catch {
            valid = false;
        }
        if (!valid) reject('signature does not match');
    }

    async #loadCertificate(address: string): Promise<X509Certificate> {
        let url: URL;
        try {
            url = new URL(address);
        } catch {
            throw new Error('Invalid SNS message: bad certificate address');
        }
        const trusted =
            url.protocol === 'https:' &&
            SNS_HOST.test(url.hostname) &&
            url.port === '' &&
            url.username === '' &&
            url.password === '' &&
            url.pathname.endsWith('.pem');
        if (!trusted) throw new Error('Invalid SNS message: certificate is not from Amazon SNS');

        const cached = certificateCache.get(url.href);
        if (cached) return cached;

        const response = await fetch(url, { signal: AbortSignal.timeout(CERTIFICATE_TIMEOUT_MS), redirect: 'error' });
        if (!response.ok) throw new Error(`Could not download the SNS certificate (HTTP ${response.status})`);
        const certificate = new X509Certificate(await response.text());

        if (certificateCache.size >= CERTIFICATE_CACHE_LIMIT) certificateCache.clear();
        certificateCache.set(url.href, certificate);
        return certificate;
    }

    #failure(error: unknown): SendResult {
        if (!(error instanceof Error)) return { success: false, error: String(error), isTemporary: false };
        const failure = error as SesError;

        if (failure.code === 'E_SECURITY') {
            return { success: false, error: failure.message, isTemporary: false, isLocalError: true };
        }
        if (failure instanceof AdapterError) {
            return { success: false, error: failure.message, isTemporary: failure.temporary };
        }

        const result: SendResult = {
            success: false,
            error: `${failure.name}: ${failure.message}`,
            isTemporary: isTemporaryError(failure)
        };
        if (isThrottling(failure)) result.pauseDuration = retryAfterSeconds(failure);
        return result;
    }

    #simpleInput(
        source: string,
        to: string | string[],
        subject: string,
        body: string,
        options: JsonObject
    ): SendEmailCommandInput {
        const cc = toList(options.cc);
        const bcc = toList(options.bcc);
        const replyTo = asString(options.replyTo);
        const input: SendEmailCommandInput = {
            FromEmailAddress: source,
            Destination: { ToAddresses: Array.isArray(to) ? to : [to] },
            Content: {
                Simple: {
                    Subject: { Data: subject, Charset: 'UTF-8' },
                    Body: { Html: { Data: body, Charset: 'UTF-8' } }
                }
            }
        };
        if (cc.length > 0 && input.Destination) input.Destination.CcAddresses = cc;
        if (bcc.length > 0 && input.Destination) input.Destination.BccAddresses = bcc;
        if (replyTo) input.ReplyToAddresses = [replyTo];
        return input;
    }

    async #rawInput(
        source: string,
        to: string | string[],
        subject: string,
        body: string,
        options: JsonObject,
        headers: Record<string, string>,
        rawAttachments: unknown[]
    ): Promise<SendEmailCommandInput> {
        const attachments: Attachment[] = [];
        const inlineImages: Attachment[] = [];

        for (const raw of rawAttachments) {
            if (!isObject(raw)) continue;
            const content = typeof raw.content === 'string' || Buffer.isBuffer(raw.content) ? raw.content : undefined;
            const filename = this._sanitizeFilename(asString(raw.filename) ?? asString(raw.name) ?? 'attachment');
            let contentType = asString(raw.type) ?? asString(raw.contentType) ?? 'application/octet-stream';

            const url = raw.path ?? raw.href ?? raw.url;
            let encoded = '';
            if (url) {
                this._validateAttachmentUrl(url);
                const downloaded = await this._downloadAttachment(url as string);
                encoded = downloaded.buffer.toString('base64');
                if (contentType === 'application/octet-stream') contentType = downloaded.contentType;
            } else if (content !== undefined) {
                if (Buffer.isBuffer(content)) encoded = content.toString('base64');
                else encoded = this._isBase64(content) ? content : Buffer.from(content).toString('base64');
            }

            const cid = asString(raw.cid) ?? asString(raw.content_id) ?? asString(raw.contentId);
            if (cid) inlineImages.push({ filename, content: encoded, contentType, cid });
            else attachments.push({ filename, content: encoded, contentType });
        }

        const rawData = this._buildRawMimeMessage({
            from: source,
            to: Array.isArray(to) ? to.join(', ') : to,
            cc: joinList(options.cc),
            bcc: joinList(options.bcc),
            replyTo: asString(options.replyTo) ?? null,
            subject,
            htmlBody: body,
            textBody: asString(options.text) ?? null,
            headers,
            attachments,
            inlineImages
        });
        return { Content: { Raw: { Data: rawData } } };
    }

    /** Downloads a remote file and returns its buffer and content type. */
    async _downloadAttachment(url: string): Promise<{ buffer: Buffer; contentType: string }> {
        let response: Response;
        try {
            response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: 'error' });
        } catch (error) {
            const reason = error instanceof Error ? error.name : 'error';
            throw new AdapterError(`Failed to download attachment: ${reason}`, { temporary: true });
        }

        if (!response.ok) {
            throw new AdapterError(`Failed to download attachment: ${response.statusText || response.status}`, {
                temporary: response.status === 429 || response.status >= 500
            });
        }

        const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
        return { buffer: await readLimited(response), contentType };
    }

    /** Validates that a URL is a remote HTTP/HTTPS URL (security check). */
    _validateAttachmentUrl(url: unknown): void {
        if (typeof url !== 'string') {
            throw new AdapterError('Security Error: Attachment URL must be a string.', { code: 'E_SECURITY' });
        }
        const lowerUrl = url.toLowerCase();
        if (!lowerUrl.startsWith('http://') && !lowerUrl.startsWith('https://')) {
            throw new AdapterError('Security Error: Local file paths are not allowed. Use a valid HTTP/HTTPS URL.', {
                code: 'E_SECURITY'
            });
        }
    }

    /** Checks if a string is valid base64. */
    _isBase64(value: string): boolean {
        return Buffer.from(value, 'base64').toString('base64') === value;
    }

    /** Builds a raw MIME message with attachments. A line break in any header would add headers of its own. */
    _buildRawMimeMessage({
        from,
        to,
        cc,
        bcc,
        replyTo,
        subject,
        htmlBody,
        textBody,
        headers,
        attachments,
        inlineImages
    }: MimeParams): Buffer {
        const boundary = `----=_Part_${Date.now()}_${Math.random().toString(36).substring(2)}`;
        const mixedBoundary = `----=_Mixed_${Date.now()}_${Math.random().toString(36).substring(2)}`;

        let mimeMessage = '';

        mimeMessage += `From: ${headerText(from)}\r\n`;
        mimeMessage += `To: ${headerText(to)}\r\n`;
        if (cc) mimeMessage += `Cc: ${headerText(cc)}\r\n`;
        if (bcc) mimeMessage += `Bcc: ${headerText(bcc)}\r\n`;
        if (replyTo) mimeMessage += `Reply-To: ${headerText(replyTo)}\r\n`;
        mimeMessage += `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=\r\n`;
        mimeMessage += `MIME-Version: 1.0\r\n`;

        for (const [key, value] of Object.entries(headers)) {
            mimeMessage += `${headerText(key)}: ${headerText(value)}\r\n`;
        }

        const hasAttachments = attachments.length > 0;
        const hasInlineImages = inlineImages.length > 0;

        if (hasAttachments) {
            mimeMessage += `Content-Type: multipart/mixed; boundary="${mixedBoundary}"\r\n\r\n`;
            mimeMessage += `--${mixedBoundary}\r\n`;
            mimeMessage += hasInlineImages
                ? `Content-Type: multipart/related; boundary="${boundary}"\r\n\r\n`
                : `Content-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n`;
        } else if (hasInlineImages) {
            mimeMessage += `Content-Type: multipart/related; boundary="${boundary}"\r\n\r\n`;
        } else {
            mimeMessage += `Content-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n`;
        }

        if (textBody) {
            mimeMessage += `--${boundary}\r\n`;
            mimeMessage += `Content-Type: text/plain; charset=UTF-8\r\n`;
            mimeMessage += `Content-Transfer-Encoding: base64\r\n\r\n`;
            mimeMessage += `${this._wrapBase64(Buffer.from(textBody).toString('base64'))}\r\n`;
        }

        mimeMessage += `--${boundary}\r\n`;
        mimeMessage += `Content-Type: text/html; charset=UTF-8\r\n`;
        mimeMessage += `Content-Transfer-Encoding: base64\r\n\r\n`;
        mimeMessage += `${this._wrapBase64(Buffer.from(htmlBody).toString('base64'))}\r\n`;

        for (const img of inlineImages) {
            mimeMessage += `--${boundary}\r\n`;
            mimeMessage += `Content-Type: ${headerText(img.contentType)}\r\n`;
            mimeMessage += `Content-Transfer-Encoding: base64\r\n`;
            mimeMessage += `Content-ID: <${headerText(img.cid ?? '')}>\r\n`;
            mimeMessage += `Content-Disposition: inline; filename="${headerText(img.filename)}"\r\n\r\n`;
            mimeMessage += `${this._wrapBase64(img.content)}\r\n`;
        }

        mimeMessage += `--${boundary}--\r\n`;

        if (hasAttachments) {
            for (const att of attachments) {
                mimeMessage += `--${mixedBoundary}\r\n`;
                mimeMessage += `Content-Type: ${headerText(att.contentType)}; name="${headerText(att.filename)}"\r\n`;
                mimeMessage += `Content-Transfer-Encoding: base64\r\n`;
                mimeMessage += `Content-Disposition: attachment; filename="${headerText(att.filename)}"\r\n\r\n`;
                mimeMessage += `${this._wrapBase64(att.content)}\r\n`;
            }
            mimeMessage += `--${mixedBoundary}--\r\n`;
        }

        return Buffer.from(mimeMessage);
    }

    /** Wraps a base64 string at 76 characters per line (MIME standard). */
    _wrapBase64(base64: string): string {
        const lines: string[] = [];
        for (let i = 0; i < base64.length; i += 76) lines.push(base64.substring(i, i + 76));
        return lines.join('\r\n');
    }

    /** Sanitizes a filename to prevent MIME header injection and encoding issues. */
    _sanitizeFilename(filename: string): string {
        // Remove path separators and null bytes, then characters that break MIME headers.
        let sanitized = filename.replace(/[/\\\0]/g, '').replace(/["\r\n]/g, '_');

        if (sanitized.length > 200) {
            const ext = sanitized.slice(-10); // Keep the extension
            sanitized = sanitized.slice(0, 190) + ext;
        }
        return sanitized || 'attachment';
    }
}

/** The largest file that the adapter downloads for one attachment. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** A header value cannot have line breaks: they would end the header and start another one. */
function headerText(value: string): string {
    if (/[\r\n]/.test(value)) {
        throw new AdapterError('Security Error: A header or an address has a line break.', { code: 'E_SECURITY' });
    }
    return value;
}

/** Reads the body of an answer, and stops when it is larger than the limit. */
async function readLimited(response: Response): Promise<Buffer> {
    const tooLarge = (): AdapterError =>
        new AdapterError(`Attachment is larger than ${String(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB.`, {
            temporary: false
        });
    if (Number(response.headers.get('content-length')) > MAX_ATTACHMENT_BYTES) throw tooLarge();
    if (!response.body) return Buffer.alloc(0);

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > MAX_ATTACHMENT_BYTES) throw tooLarge();
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
