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

const BASE_URL = 'https://api.onesignal.com';
/** ThorMail stops waiting at 30 seconds, so the adapter gives up before. */
const REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_PAUSE_SECONDS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface OneSignalConfig {
    appId?: string;
    apiKey?: string;
    fromEmail?: string;
    fromName?: string;
    custom_name?: string;
    webhookHeaderKey?: string;
    webhookHeaderValue?: string;
}

/** Event kinds of OneSignal Event Streams, and the status of ThorMail for each. */
const EVENT_STATUS: Record<string, string> = {
    sent: 'ACCEPTED',
    received: 'ACCEPTED',
    delivered: 'ACCEPTED',
    opened: 'OPENED',
    clicked: 'CLICKED',
    bounced: 'HARD-REJECT',
    hardbounced: 'HARD-REJECT',
    failed: 'SOFT-REJECT',
    errored: 'SOFT-REJECT',
    spam_report: 'COMPLAINED',
    reported_as_spam: 'COMPLAINED',
    unsubscribed: 'HARD-REJECT',
    supressed: 'HARD-REJECT',
    suppressed: 'HARD-REJECT'
};

/** Fuzzy fallback, in order, for kinds that are not in the table. */
const FUZZY_STATUS: Array<[string[], string]> = [
    [['opened'], 'OPENED'],
    [['clicked'], 'CLICKED'],
    [['sent', 'delivered', 'received'], 'ACCEPTED'],
    [['unsubscribed'], 'HARD-REJECT'],
    [['spam'], 'COMPLAINED'],
    [['boun'], 'HARD-REJECT'],
    [['fail'], 'SOFT-REJECT']
];

/** An error of the API that carries what the adapter needs to decide on a retry. */
class OneSignalError extends Error {
    readonly isTemporary: boolean;
    readonly pauseDuration?: number;

    constructor(message: string, isTemporary: boolean, pauseDuration?: number) {
        super(message);
        this.isTemporary = isTemporary;
        if (pauseDuration !== undefined) this.pauseDuration = pauseDuration;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

/** OneSignal needs a UUID as idempotency key. Other keys become a stable UUID-like string. */
function toIdempotencyUuid(key: string): string {
    if (UUID.test(key)) return key;
    const h = createHash('sha1').update(key).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export default class OneSignalAdapter {
    readonly #config: OneSignalConfig;

    /** Defines the configuration form schema for the dashboard. */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'appId',
                label: 'App ID',
                type: 'text',
                required: true,
                placeholder: 'e.g., 00000000-0000-0000-0000-000000000000',
                hint: 'Your OneSignal App ID found in Settings > Keys & IDs.',
                group: 'main'
            },
            {
                name: 'apiKey',
                label: 'REST API Key',
                type: 'password',
                required: true,
                placeholder: 'e.g., ZT...kY',
                hint: 'Your OneSignal REST API Key found in Settings > Keys & IDs.',
                group: 'main'
            },
            {
                name: 'fromEmail',
                label: 'From Email',
                type: 'text',
                required: true,
                placeholder: 'sender@domain.com',
                hint: 'The email address that will appear as the sender. Must be verified in OneSignal.',
                group: 'defaults'
            },
            {
                name: 'fromName',
                label: 'From Name',
                type: 'text',
                required: false,
                placeholder: 'My Company',
                hint: 'Friendly name for the sender.',
                group: 'defaults'
            },
            {
                name: 'custom_name',
                label: 'Adapter Name',
                type: 'text',
                required: false,
                placeholder: 'Marketing OneSignal',
                hint: 'Internal name for this adapter instance.',
                group: 'settings'
            },
            {
                name: 'webhookHeaderKey',
                label: 'Webhook Header Key',
                type: 'text',
                required: false,
                placeholder: 'e.g., X-Webhook-Token',
                hint: 'The name of the header OneSignal will send for authentication (e.g., X-Webhook-Token).',
                group: 'security'
            },
            {
                name: 'webhookHeaderValue',
                label: 'Webhook Header Value',
                type: 'password',
                required: false,
                placeholder: 'e.g., my-secret-value',
                hint: 'The value that the header must contain to authorize the request.',
                group: 'security'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'OneSignal',
            description: 'Send transactional and marketing emails via OneSignal.',
            group: 'marketing'
        };
    }

    constructor(config: OneSignalConfig) {
        this.#config = config;
    }

    /** Calls the API. Throws a OneSignalError that says if another try can work. */
    async #request(method: 'GET' | 'POST', endpoint: string, body?: Record<string, unknown>): Promise<unknown> {
        let response: Response;
        try {
            response = await fetch(`${BASE_URL}${endpoint}`, {
                method,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    Authorization: `Key ${this.#config.apiKey ?? ''}`
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
        } catch (error) {
            const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
            throw new OneSignalError(timedOut ? 'OneSignal request timeout' : 'Network error reaching OneSignal', true);
        }

        const text = await response.text().catch(() => '');
        let data: unknown;
        try {
            data = JSON.parse(text);
        } catch {
            data = { raw: text };
        }

        if (response.ok) return data;

        if (response.status === 429) {
            const retryAfter = Number.parseInt(response.headers.get('Retry-After') ?? '', 10);
            const pause = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : DEFAULT_PAUSE_SECONDS;
            throw new OneSignalError('OneSignal Rate Limit Exceeded.', true, pause);
        }

        const errors = isRecord(data) ? data['errors'] : undefined;
        const detail =
            errors === undefined
                ? response.statusText
                : Array.isArray(errors)
                  ? errors.map(String).join(', ')
                  : JSON.stringify(errors);
        throw new OneSignalError(`OneSignal API Error: ${detail}`, response.status >= 500);
    }

    /** Validates the configuration by attempting to fetch app details. */
    async validateConfig(): Promise<ValidateResult> {
        try {
            await this.#request('GET', `/apps/${this.#config.appId ?? ''}`);
            return { success: true, message: 'Successfully connected to OneSignal.', canValidate: true };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            return { success: false, message: `Connection failed: ${message}`, canValidate: true };
        }
    }

    /** Sends an email via OneSignal. */
    async sendMail({ to, subject, body, data, idempotencyKey }: SendParams): Promise<SendResult> {
        try {
            // `email_to` creates the email subscription when it does not exist in OneSignal.
            const payload: Record<string, unknown> = {
                app_id: this.#config.appId,
                email_to: [to],
                email_from_address: this.#config.fromEmail
            };

            if (this.#config.fromName) payload['email_from_name'] = this.#config.fromName;
            if (idempotencyKey) payload['idempotency_key'] = toIdempotencyUuid(idempotencyKey);

            const extra = isRecord(data) ? data : {};
            if (extra['_useProviderTemplate'] && extra['_templateId']) {
                payload['template_id'] = extra['_templateId'];
                const rest = { ...extra };
                delete rest['_useProviderTemplate'];
                delete rest['_templateId'];
                Object.assign(payload, rest);
            } else {
                payload['email_subject'] = subject;
                // `email_body` expects HTML, so plain text is wrapped.
                let html = body;
                if (html && !html.trim().startsWith('<')) html = `<div>${html.replace(/\n/g, '<br>')}</div>`;
                payload['email_body'] = html;
                const rest = { ...extra };
                delete rest['html'];
                Object.assign(payload, rest);
            }

            const result = await this.#request('POST', '/notifications?c=email', payload);
            const id = isRecord(result) ? result['id'] : undefined;
            if (typeof id !== 'string' || id === '') {
                const errors = isRecord(result) ? result['errors'] : undefined;
                return {
                    success: false,
                    error: typeof errors === 'string' ? errors : JSON.stringify(errors ?? result),
                    isTemporary: false
                };
            }
            return { success: true, id, response: result, isTemporary: false };
        } catch (error) {
            if (error instanceof OneSignalError) {
                return {
                    success: false,
                    error: error.message,
                    isTemporary: error.isTemporary,
                    ...(error.pauseDuration !== undefined ? { pauseDuration: error.pauseDuration } : {})
                };
            }
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
                isTemporary: false
            };
        }
    }

    /** Checks if the service is reachable. */
    async healthCheck(): Promise<Health> {
        try {
            await this.#request('GET', `/apps/${this.#config.appId ?? ''}`);
            return 'HEALTHY';
        } catch {
            return 'UNHEALTHY';
        }
    }

    /**
     * Processes an Event Streams webhook. OneSignal has no signature scheme, so the only check is the
     * optional shared header of the configuration, compared in constant time.
     */
    webhook(event: unknown, headers: Record<string, string | string[] | undefined>): Promise<WebhookResult> {
        return new Promise((resolve) => {
            resolve(this.#parseWebhook(event, headers));
        });
    }

    #parseWebhook(event: unknown, headers: Record<string, string | string[] | undefined>): WebhookResult {
        const { webhookHeaderKey, webhookHeaderValue } = this.#config;
        if (webhookHeaderKey && webhookHeaderValue) {
            const name = Object.keys(headers).find((h) => h.toLowerCase() === webhookHeaderKey.toLowerCase());
            const raw = name === undefined ? undefined : headers[name];
            const value = Array.isArray(raw) ? raw[0] : raw;
            if (value === undefined || !safeEqual(value, webhookHeaderValue)) {
                throw new Error('Invalid Webhook Header Value');
            }
        }

        const eventData = isRecord(event) ? event : {};
        const messageData = isRecord(eventData['message']) ? eventData['message'] : {};

        const kind = eventData['kind'];
        if (typeof kind !== 'string' || kind === '') return null;
        let status = EVENT_STATUS[kind];
        if (status === undefined) {
            status = FUZZY_STATUS.find(([words]) => words.some((w) => kind.includes(w)))?.[1];
        }
        if (status === undefined) return null;

        const candidates = [eventData['external_id'], messageData['id']];
        const externalId = candidates.find((c): c is string => typeof c === 'string' && c !== '');
        if (externalId === undefined) return null;
        return { status, messageId: externalId };
    }
}
