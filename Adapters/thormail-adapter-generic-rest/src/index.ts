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
const REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_SUCCESS_CODES = [200, 201, 202];
const ALLOWED_METHODS = new Set(['POST', 'PUT', 'PATCH', 'GET']);
/** Used when a 429 answer has no usable `Retry-After`. */
const DEFAULT_PAUSE_SECONDS = 60;
const MAX_PAUSE_SECONDS = 3600;
/** Headers that the HTTP client sets by itself: a user value would break the request. */
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding']);
const IDEMPOTENCY_HEADERS = ['Idempotency-Key', 'X-Idempotency-Key', 'X-Request-Id'];

export interface GenericRestConfig {
    custom_name?: string;
    baseUrl?: string;
    method?: string;
    customHeaders?: unknown;
    payloadTemplate?: string;
    successStatus?: string | number;
    from_email?: string;
    from_name?: string;
}

/** The result of one HTTP request, before it becomes a `SendResult`. */
type RequestOutcome = { ok: true; status: number; data: unknown } | { ok: false; result: SendResult };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(
    error: string,
    isTemporary: boolean,
    extra: Record<string, unknown> = {}
): { ok: false; result: SendResult } {
    return { ok: false, result: { success: false, error, isTemporary, ...extra } };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export default class GenericRestAdapter {
    readonly #config: GenericRestConfig;
    readonly #successCodes: number[];

    /** Defines the configuration form schema for the frontend. */
    static getConfigSchema(): ConfigField[] {
        return [
            {
                name: 'custom_name',
                label: 'Name',
                type: 'text',
                required: false,
                placeholder: 'My Generic API',
                hint: 'Internal name for this adapter instance.',
                group: 'settings'
            },
            {
                name: 'baseUrl',
                label: 'Base URL',
                type: 'text',
                required: true,
                placeholder: 'https://api.myservice.com/v1/send',
                hint: 'The full URL endpoint where the request will be sent.',
                group: 'connection'
            },
            {
                name: 'method',
                label: 'HTTP Method',
                type: 'select',
                required: true,
                options: ['POST', 'PUT', 'PATCH', 'GET'],
                placeholder: 'POST',
                hint: 'The HTTP method to use for sending the message.',
                group: 'connection'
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
                name: 'payloadTemplate',
                label: 'Payload Template',
                type: 'json-template',
                required: false,
                placeholder: '{\n  "recipient": "{{to}}",\n  "content": "{{body}}"\n}',
                hint: 'A JSON template for the request body. Values like {{to}}, {{subject}}, and {{body}} will be automatically replaced.',
                group: 'payload'
            },
            {
                name: 'successStatus',
                label: 'Success Status Code(s)',
                type: 'text',
                required: false,
                placeholder: '200,201,202',
                hint: 'Comma-separated list of HTTP status codes to treat as success. Defaults to 200, 201, 202.',
                group: 'validation'
            },
            {
                name: 'from_email',
                label: 'From Email',
                type: 'text',
                required: false,
                placeholder: 'noreply@yourdomain.com',
                hint: 'Default sender email address if required by the destination API.',
                group: 'defaults'
            },
            {
                name: 'from_name',
                label: 'From Name',
                type: 'text',
                required: false,
                placeholder: 'My App',
                hint: 'Default sender name.',
                group: 'defaults'
            }
        ];
    }

    /** Defines adapter metadata for the registry. */
    static getMetadata(): AdapterMetadata {
        return {
            name: 'Generic REST API',
            description: 'Send messages via any generic REST API with custom payloads and headers.',
            group: 'generic',
            type: 'REST'
        };
    }

    /** The constructor makes no network calls. */
    constructor(config: GenericRestConfig) {
        this.#config = config;
        const codes = String(config.successStatus ?? '')
            .split(',')
            .map((code) => Number.parseInt(code.trim(), 10))
            .filter((code) => Number.isInteger(code));
        this.#successCodes = codes.length > 0 ? codes : DEFAULT_SUCCESS_CODES;
    }

    /**
     * Validates configuration by attempting a request to the base URL, with the configured method and no body.
     * This is an optimistic check: some APIs may reject an empty request.
     */
    async validateConfig(): Promise<ValidateResult> {
        try {
            const headers = new Headers();
            const invalid = applyHeaders(headers, parseHeaders(this.#config.customHeaders));
            if (invalid) return { success: false, message: invalid, canValidate: true };
            const result = await this.#request(this.#config.method ?? 'GET', this.#config.baseUrl, null, headers);
            if (result.ok) {
                return {
                    success: true,
                    message: `Successfully reached the endpoint (Status ${String(result.status)}).`,
                    canValidate: true
                };
            }
            return {
                success: false,
                message: `Endpoint returned error: ${result.result.error ?? 'unknown error'}`,
                canValidate: true
            };
        } catch (error) {
            return { success: false, message: `Validation failed: ${errorMessage(error)}`, canValidate: true };
        }
    }

    /** Checks if the external service is reachable. */
    async healthCheck(): Promise<Health> {
        const result = await this.validateConfig();
        return result.success ? 'HEALTHY' : 'UNHEALTHY';
    }

    /** Dispatches a message via the configured REST API. */
    async sendMail(params: SendParams): Promise<SendResult> {
        const { data, idempotencyKey } = params;
        try {
            const headers = new Headers();
            // Headers of the message win over the ones of the configuration.
            const invalid =
                applyHeaders(headers, parseHeaders(this.#config.customHeaders)) ??
                applyHeaders(headers, parseHeaders(data['headers']));
            if (invalid) return { success: false, error: invalid, isTemporary: false };

            // Common idempotency headers. The ones the user set are kept.
            if (idempotencyKey) {
                for (const name of IDEMPOTENCY_HEADERS) {
                    if (!headers.has(name)) headers.set(name, idempotencyKey);
                }
            }

            const payload = this.#buildPayload(params);
            const result = await this.#request(this.#config.method ?? 'POST', this.#config.baseUrl, payload, headers);
            if (!result.ok) return result.result;

            return {
                success: true,
                id: responseId(result.data),
                response: result.data,
                isTemporary: false
            };
        } catch (error) {
            // A fault that is not a network error or a timeout would fail again, so ThorMail must not retry it.
            return { success: false, error: `Unexpected Error: ${errorMessage(error)}`, isTemporary: false };
        }
    }

    /**
     * A generic endpoint has no known webhook format, so notices are ignored.
     * Use a specialized adapter when the destination service has webhooks.
     */
    webhook(): Promise<WebhookResult> {
        return Promise.resolve(null);
    }

    /** The template with the values of the message, or a default payload. */
    #buildPayload({ to, subject, body, data }: SendParams): unknown {
        const template = this.#config.payloadTemplate;
        if (!template) return { to, subject, content: body, data };

        const replacements: Record<string, unknown> = {
            ...data,
            to,
            subject,
            body,
            from_email: this.#config.from_email || data['from_email'],
            from_name: this.#config.from_name || data['from_name']
        };
        const replace = (escape: boolean): string =>
            template.replace(/\{\{([^}]+)\}\}/g, (match, name: string) => {
                const key = name.trim();
                if (!Object.hasOwn(replacements, key)) return match;
                const value = replacements[key];
                if (value === undefined) return match;
                const text = typeof value === 'string' ? value : JSON.stringify(value);
                // Inside a JSON string, quotes and line breaks of the value must not break the JSON.
                return escape ? JSON.stringify(text).slice(1, -1) : text;
            });

        // JSON-escaped values first, so a quote in the body cannot break a JSON template.
        // A template that is not JSON gets the plain values and is sent as text.
        const escaped = replace(true);
        try {
            return JSON.parse(escaped) as unknown;
        } catch {
            const plain = replace(false);
            try {
                return JSON.parse(plain) as unknown;
            } catch {
                return plain;
            }
        }
    }

    /**
     * One HTTP request. Only http and https addresses are used. Redirects are not followed, so the custom headers
     * never go to another address. Nothing of the configuration (URL or header values) goes into an error.
     */
    async #request(
        method: string,
        baseUrl: string | undefined,
        body: unknown,
        headers: Headers
    ): Promise<RequestOutcome> {
        const verb = method.toUpperCase();
        if (!ALLOWED_METHODS.has(verb)) {
            return fail('Configuration error: unsupported HTTP method.', false);
        }
        const url = checkedUrl(baseUrl);
        if (typeof url === 'string') return fail(url, false);

        const init: RequestInit = {
            method: verb,
            headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        };
        if (body !== null && body !== undefined) {
            if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
            if (verb !== 'GET') init.body = typeof body === 'string' ? body : JSON.stringify(body);
        }

        let response: Response;
        let text: string;
        try {
            response = await fetch(url, init);
            text = await response.text();
        } catch (error) {
            return fail(`Network/Fetch Error: ${errorMessage(error)}`, true);
        }

        const status = response.status;
        const data = parseBody(text);
        if (this.#successCodes.includes(status)) return { ok: true, status, data };

        // 429 and 5xx can work later. Any other answer is final.
        const isRateLimit = status === 429;
        const failure = fail(
            `HTTP ${String(status)}: ${text.substring(0, 500)}`,
            isRateLimit || (status >= 500 && status < 600),
            { status, response: data }
        );
        if (isRateLimit) failure.result.pauseDuration = pauseSeconds(response.headers.get('retry-after'));
        return failure;
    }
}

/** The address as a URL, or an error text. Only `http` and `https`, and no user or password in the address. */
function checkedUrl(baseUrl: string | undefined): URL | string {
    let url: URL;
    try {
        url = new URL(baseUrl ?? '');
    } catch {
        return 'Configuration error: Base URL is not a valid URL.';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return 'Configuration error: Base URL must use http or https.';
    }
    if (url.username || url.password) {
        return 'Configuration error: Base URL must not contain a user or password. Use custom headers.';
    }
    return url;
}

function parseBody(text: string): unknown {
    if (!text) return {};
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return { raw: text };
    }
}

/** Seconds from a `Retry-After` header (a number of seconds or a date), within limits. */
function pauseSeconds(retryAfter: string | null): number {
    if (retryAfter) {
        const seconds = Number(retryAfter);
        const wait = Number.isFinite(seconds) ? seconds : (Date.parse(retryAfter) - Date.now()) / 1000;
        if (Number.isFinite(wait) && wait > 0) return Math.min(Math.ceil(wait), MAX_PAUSE_SECONDS);
    }
    return DEFAULT_PAUSE_SECONDS;
}

/** The ID of the message in the answer, or a local one when the service gives none. */
function responseId(data: unknown): string {
    if (isRecord(data)) {
        const nested = isRecord(data['result']) ? data['result']['id'] : undefined;
        for (const candidate of [data['id'], data['messageId'], nested]) {
            if (typeof candidate === 'string' && candidate) return candidate;
            if (typeof candidate === 'number') return String(candidate);
        }
    }
    return `rest-${String(Date.now())}`;
}

/** Sets the headers. Returns an error text when HTTP does not allow a name or a value (the value is never shown). */
function applyHeaders(target: Headers, source: Record<string, string>): string | undefined {
    for (const [name, value] of Object.entries(source)) {
        if (FORBIDDEN_HEADERS.has(name.toLowerCase())) continue;
        try {
            target.set(name, value);
        } catch {
            return `Configuration error: invalid header "${name}".`;
        }
    }
    return undefined;
}

/** Headers as a list of keys and values, an object, or JSON text. Values that are not text or numbers are ignored. */
function parseHeaders(config: unknown): Record<string, string> {
    const headers: Record<string, string> = {};
    let source = config;
    if (typeof source === 'string') {
        try {
            source = JSON.parse(source) as unknown;
        } catch {
            return headers;
        }
    }
    if (Array.isArray(source)) {
        for (const entry of source as unknown[]) {
            if (isRecord(entry) && typeof entry['key'] === 'string' && typeof entry['value'] === 'string') {
                if (entry['key'] && entry['value']) headers[entry['key']] = entry['value'];
            }
        }
    } else if (isRecord(source)) {
        for (const [name, value] of Object.entries(source)) {
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                headers[name] = String(value);
            }
        }
    }
    return headers;
}
