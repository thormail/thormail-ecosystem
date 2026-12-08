import { createHash, timingSafeEqual } from 'node:crypto';
import type {
    AdapterMetadata,
    ConfigField,
    Health,
    SendParams,
    SendResult,
    ValidateResult,
    WebhookResult
} from '@thormail/tooling/adapter-types';
import { containsHtmlTags, escapeHtml, escapeMarkdownV2, sanitizeHtml, sanitizeMarkdown } from './format.ts';

/** ThorMail stops waiting at 30 seconds, so every request gives up before. */
const REQUEST_TIMEOUT_MS = 20_000;
/** Pause when Telegram limits the rate and does not say for how long, in seconds. */
const DEFAULT_PAUSE_SECONDS = 30;
const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

export interface TelegramConfig {
    botToken: string;
    defaultChatId?: string;
    /** Optional. The `secret_token` given to Telegram in `setWebhook`. */
    webhookSecret?: string;
}

/** The part of a Telegram answer that the adapter uses. */
interface TelegramReply {
    ok: boolean;
    description?: string | undefined;
    errorCode?: number | undefined;
    retryAfter?: number | undefined;
    result?: Record<string, unknown> | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads a Telegram answer defensively: the body can be anything, for example an HTML page from a proxy. */
function parseReply(body: unknown): TelegramReply {
    if (!isRecord(body)) return { ok: false };
    const parameters = isRecord(body.parameters) ? body.parameters : {};
    return {
        ok: body.ok === true,
        description: typeof body.description === 'string' ? body.description : undefined,
        errorCode: typeof body.error_code === 'number' ? body.error_code : undefined,
        retryAfter: typeof parameters.retry_after === 'number' ? parameters.retry_after : undefined,
        result: isRecord(body.result) ? body.result : undefined
    };
}

function sha256(value: string): Buffer {
    return createHash('sha256').update(value).digest();
}

export default class TelegramAdapter {
    readonly #config: TelegramConfig;
    readonly #baseUrl: string;

    /** Defines the configuration form schema for the dashboard. */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'botToken',
                label: 'Bot Token',
                type: 'password',
                required: true,
                placeholder: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
                hint: 'Your Telegram Bot Token from @BotFather',
                group: 'authentication'
            },
            {
                name: 'defaultChatId',
                label: 'Default Chat ID',
                type: 'text',
                required: false,
                placeholder: '123456789',
                hint: 'Default Chat ID to send messages to if not specified in the "to" field.',
                group: 'defaults'
            },
            {
                name: 'webhookSecret',
                label: 'Webhook Secret Token',
                type: 'password',
                required: false,
                hint: 'Optional. The secret_token you gave to Telegram in setWebhook. When set, incoming webhooks without it are refused.',
                group: 'authentication'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'Telegram',
            description: 'Send messages via Telegram Bot API',
            group: 'chat',
            type: 'TELEGRAM'
        };
    }

    /** The constructor makes no network calls. */
    constructor(config: TelegramConfig) {
        this.#config = config;
        this.#baseUrl = `https://api.telegram.org/bot${config.botToken}`;
    }

    /** Removes the bot token from a text, because the token is part of every Telegram URL. */
    #redact(text: string): string {
        return this.#config.botToken ? text.split(this.#config.botToken).join('[redacted]') : text;
    }

    #errorMessage(err: unknown): string {
        return this.#redact(err instanceof Error ? err.message : String(err));
    }

    async #getMe(): Promise<TelegramReply> {
        const response = await fetch(`${this.#baseUrl}/getMe`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        return parseReply(await response.json().catch(() => null));
    }

    /** Checks the bot token with `getMe`. */
    async validateConfig(): Promise<ValidateResult> {
        try {
            const reply = await this.#getMe();
            if (reply.ok) {
                const username = typeof reply.result?.username === 'string' ? reply.result.username : '';
                return { success: true, message: `Valid! Connected as @${username}`, canValidate: true };
            }
            return { success: false, message: reply.description || 'Invalid Bot Token', canValidate: true };
        } catch (err) {
            return { success: false, message: this.#errorMessage(err), canValidate: true };
        }
    }

    /** Sends a message. Failures are returned, never thrown. Telegram has no idempotency key. */
    async sendMail({ to, subject, body, data: rawData }: SendParams): Promise<SendResult> {
        try {
            const data = rawData as Record<string, unknown> | undefined;
            const chatId = to || this.#config.defaultChatId;
            if (!chatId) {
                return {
                    success: false,
                    error: 'No Chat ID provided (in "to" field) and no default Chat ID configured.',
                    isTemporary: false
                };
            }

            // If they say Markdown but it is HTML, use HTML mode.
            const isMarkdown = data?._isMarkdown === true && !containsHtmlTags(body);

            let text = '';
            if (subject) {
                text += isMarkdown ? `*${escapeMarkdownV2(subject)}*\n\n` : `<b>${escapeHtml(subject)}</b>\n\n`;
            }
            text += isMarkdown ? sanitizeMarkdown(body) : sanitizeHtml(body);

            const response = await fetch(`${this.#baseUrl}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: chatId,
                    text,
                    parse_mode: isMarkdown ? 'MarkdownV2' : 'HTML',
                    disable_web_page_preview: data?._disableWebPagePreview ? true : false
                }),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });

            const reply = parseReply(await response.json().catch(() => null));
            const messageId = reply.result?.message_id;
            if (reply.ok && (typeof messageId === 'number' || typeof messageId === 'string')) {
                return { success: true, id: String(messageId) };
            }

            const code = reply.errorCode ?? response.status;
            const result: SendResult = {
                success: false,
                error: reply.description ?? `Telegram answered with status ${response.status}`,
                isTemporary: code === 429 || code >= 500
            };
            if (code === 429) {
                const header = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
                result.pauseDuration =
                    reply.retryAfter ?? (Number.isFinite(header) && header > 0 ? header : DEFAULT_PAUSE_SECONDS);
            }
            return result;
        } catch (err) {
            return { success: false, error: this.#errorMessage(err), isTemporary: true };
        }
    }

    async healthCheck(): Promise<Health> {
        try {
            return (await this.#getMe()).ok ? 'HEALTHY' : 'UNHEALTHY';
        } catch {
            return 'UNHEALTHY';
        }
    }

    /**
     * Telegram sends no delivery status for messages, only the updates of the bot, so every event maps to `null`.
     * When `webhookSecret` is set, the `X-Telegram-Bot-Api-Secret-Token` header is checked first and a wrong or
     * missing one throws, so the core answers 400.
     */
    webhook(_event: unknown, headers: Record<string, string | string[] | undefined>): Promise<WebhookResult> {
        const secret = this.#config.webhookSecret;
        if (secret) {
            const header = Object.entries(headers).find(([name]) => name.toLowerCase() === SECRET_HEADER)?.[1];
            const received = Array.isArray(header) ? header[0] : header;
            if (!received || !timingSafeEqual(sha256(received), sha256(secret))) {
                return Promise.reject(new Error('Invalid webhook secret token'));
            }
        }
        return Promise.resolve(null);
    }
}
