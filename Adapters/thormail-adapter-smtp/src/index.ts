import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import type {
    AdapterMetadata,
    ConfigField,
    Health,
    SendParams,
    SendResult,
    ValidateResult,
    WebhookResult
} from '@thormail/tooling/adapter-types';

/** ThorMail stops waiting at 30 seconds, so the adapter gives up before. */
const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 20_000;

/** Nodemailer error codes where another try can work. */
const TEMPORARY_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ESOCKET', 'ECONNECTION', 'EDNS', 'ENOTFOUND']);

export interface SmtpConfig {
    host?: string;
    port?: string | number;
    secure?: boolean | string;
    auth_user?: string;
    auth_pass?: string;
    fromEmail?: string;
    fromName?: string;
    customHeaders?: unknown;
    custom_name?: string;
}

interface SmtpError extends Error {
    code?: string;
    response?: string;
    responseCode?: number;
}

/** The part of the answer of Nodemailer that the adapter uses. */
interface SentInfo {
    messageId: string;
    response: string;
}

type Headers = Record<string, string>;

export default class SMTPAdapter {
    readonly #config: SmtpConfig;
    readonly #transporter: Transporter;

    /** Defines the configuration form schema for the dashboard. */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'host',
                label: 'SMTP Host',
                type: 'text',
                required: true,
                placeholder: 'smtp.example.com',
                hint: 'The hostname or IP address of your SMTP server.',
                group: 'main'
            },
            {
                name: 'port',
                label: 'SMTP Port',
                type: 'number',
                required: true,
                defaultValue: 587,
                placeholder: '587',
                hint: 'The port to connect to (e.g., 587, 465, 25).',
                group: 'main'
            },
            {
                name: 'secure',
                label: 'Use TLS/SSL',
                type: 'boolean',
                defaultValue: false,
                hint: 'If true, the connection will use TLS when connecting to server. If false (the default), TLS is used if server supports the STARTTLS extension.',
                group: 'security'
            },
            {
                name: 'auth_user',
                label: 'Username',
                type: 'text',
                required: true,
                placeholder: 'user@example.com',
                hint: 'Your SMTP username.',
                group: 'authentication'
            },
            {
                name: 'auth_pass',
                label: 'Password',
                type: 'password',
                required: true,
                placeholder: '••••••••',
                hint: 'Your SMTP password.',
                group: 'authentication'
            },
            {
                name: 'fromEmail',
                label: 'From Email',
                type: 'text',
                required: true,
                placeholder: 'sender@example.com',
                hint: 'The default email address that will appear as the sender.',
                group: 'defaults'
            },
            {
                name: 'fromName',
                label: 'From Name',
                type: 'text',
                required: false,
                placeholder: 'My Company',
                hint: 'The default friendly name for the sender.',
                group: 'defaults'
            },
            {
                name: 'customHeaders',
                label: 'Custom Headers',
                type: 'customHeaders',
                required: false,
                hint: 'Optional HTTP headers to include in the request (e.g., Authorization, X-API-Key).',
                group: 'authentication'
            },
            {
                name: 'custom_name',
                label: 'Adapter Name',
                type: 'text',
                required: false,
                placeholder: 'My SMTP Server',
                hint: 'Internal name for this adapter instance.',
                group: 'settings'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'SMTP',
            description: 'Send emails using any standard SMTP server.',
            group: 'transactional'
        };
    }

    /** Creating the transporter does not connect: the connection opens in `validateConfig` and `sendMail`. */
    constructor(config: SmtpConfig) {
        this.#config = config;
        this.#transporter = nodemailer.createTransport({
            host: config.host,
            port: Number.parseInt(String(config.port), 10),
            // true for 465, false for other ports
            secure: config.secure === true || config.secure === 'true',
            auth: { user: config.auth_user, pass: config.auth_pass },
            connectionTimeout: CONNECTION_TIMEOUT_MS,
            greetingTimeout: GREETING_TIMEOUT_MS,
            socketTimeout: SOCKET_TIMEOUT_MS
        });
    }

    /** Validates the configuration by connecting to the server. */
    async validateConfig(): Promise<ValidateResult> {
        try {
            await this.#transporter.verify();
            return { success: true, message: 'Successfully connected to SMTP server.', canValidate: true };
        } catch (error) {
            return { success: false, message: `Connection failed: ${(error as Error).message}`, canValidate: true };
        }
    }

    /** Sends an email through the SMTP server. */
    async sendMail({ to, subject, body, data }: SendParams): Promise<SendResult> {
        try {
            const { fromName, fromEmail } = this.#config;
            const options: SendMailOptions = {
                from: fromName ? `"${fromName}" <${fromEmail ?? ''}>` : (fromEmail ?? ''),
                to,
                // ThorMail body is HTML
                html: body,
                headers: parseHeaders(this.#config.customHeaders, data['headers']),
                attachments: checkedAttachments(data['attachments'])
            };
            if (subject !== undefined) options.subject = subject;
            if (typeof data['text'] === 'string') options.text = data['text'];

            const info = (await this.#transporter.sendMail(options)) as SentInfo;
            return { success: true, id: info.messageId, response: info.response, isTemporary: false };
        } catch (error) {
            return failure(error as SmtpError);
        }
    }

    async healthCheck(): Promise<Health> {
        try {
            await this.#transporter.verify();
            return 'HEALTHY';
        } catch {
            return 'UNHEALTHY';
        }
    }

    /** Standard SMTP has no webhooks, so the notice is ignored. */
    webhook(): Promise<WebhookResult> {
        return Promise.resolve(null);
    }
}

/** An SMTP error becomes a result. A 4xx answer or a network error can be tried again. A 5xx answer or a failed login cannot. */
function failure(error: SmtpError): SendResult {
    const code = error.code;
    const responseCode = error.responseCode;
    const isAuthError = code === 'EAUTH' || responseCode === 535;
    const isPermanent = isAuthError || (responseCode !== undefined && responseCode >= 500);
    const isSoftBounce = responseCode !== undefined && responseCode >= 400 && responseCode < 500;
    const isTemporary = !isPermanent && ((code !== undefined && TEMPORARY_CODES.has(code)) || isSoftBounce);

    // Nodemailer often puts the raw SMTP answer in `response`.
    const details = error.response ? ` (${error.response})` : '';
    return {
        success: false,
        error: `${error.message}${details}`,
        code,
        isTemporary,
        isLocalError: code === 'E_SECURITY'
    };
}

/** Attachments can only be downloaded from a web address: a local path would read a file of the server. */
function checkedAttachments(attachments: unknown): NonNullable<SendMailOptions['attachments']> {
    if (!Array.isArray(attachments)) return [];
    return attachments.map((attachment: Record<string, unknown>) => {
        for (const source of [attachment['path'], attachment['href']]) {
            if (typeof source === 'string' && !/^https?:\/\//i.test(source)) {
                throw Object.assign(
                    new Error(
                        "Security Error: Local file paths are not allowed. Use 'path' or 'href' with a valid URL."
                    ),
                    { code: 'E_SECURITY', responseCode: 553 }
                );
            }
        }
        return attachment;
    });
}

/** Headers of the configuration (a list of keys and values, an object, or JSON text), and then the ones of the message. */
function parseHeaders(config: unknown, fromMessage: unknown): Headers {
    const headers: Headers = {};
    if (Array.isArray(config)) {
        for (const entry of config as { key?: string; value?: string }[]) {
            if (entry.key && entry.value) headers[entry.key] = entry.value;
        }
    } else if (typeof config === 'string') {
        try {
            Object.assign(headers, JSON.parse(config));
        } catch {
            // Invalid JSON is ignored.
        }
    } else if (config && typeof config === 'object') {
        Object.assign(headers, config);
    }
    return { ...headers, ...(fromMessage && typeof fromMessage === 'object' ? (fromMessage as Headers) : {}) };
}
