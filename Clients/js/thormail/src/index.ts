/**
 * ThorMail JavaScript client.
 *
 * Calls the send API of a ThorMail installation. The contract is in
 * https://github.com/thormail/thormail/blob/main/docs/contracts/api/send.md
 *
 * Server-side use only: do not put your API key in a browser.
 */

/** Version sent to the server in `X-Client-SDK`. Generated from `package.json`. */
export { VERSION } from './version.ts';
import { DEFAULT_RETRY_STATUS, ThorMailError, type ErrorDetails } from './errors.ts';
import { VERSION } from './version.ts';
export { ThorMailError, type ErrorDetails, type ThorMailErrorOptions } from './errors.ts';

/** The largest batch that the send API accepts. */
export const MAX_BATCH_SIZE = 100;

const DEFAULT_TIMEOUT_MS = 30_000;
const LOW_RATE_LIMIT = 10;
const ENV = { baseUrl: 'THORMAIL_BASE_URL', workspaceId: 'THORMAIL_WORKSPACE_ID', apiKey: 'THORMAIL_API_KEY' } as const;

/** The settings of 2.0. `ThorMailClient.retryConfig` has exactly these. */
export interface BaseRetryConfig {
    /** Maximum number of retries. Default: 3. */
    maxRetries?: number;
    /** Base delay in milliseconds for the exponential backoff. Default: 1000. */
    baseDelay?: number;
    /** Longest wait between retries in milliseconds. Default: 30000. */
    maxDelay?: number;
    /** HTTP statuses that are tried again. Default: 429, 500, 502, 503 and 504. */
    retryOn?: number[];
    /** Try again after a timeout. Default: true. */
    retryOnTimeout?: boolean;
    /** Try again after a network error. Default: true. */
    retryOnNetwork?: boolean;
}

export interface RetryConfig extends BaseRetryConfig {
    /** Longest wait that a `Retry-After` of the server can ask for, in milliseconds. Default: the value of `maxDelay`. */
    maxRetryAfter?: number;
}

/** Receives what the client does. Anything with a `debug` method works, such as `console` or a logger of your own. */
export interface Logger {
    debug(message: string, data?: Record<string, unknown>): void;
}

/** What `onRetry` gets before each wait. */
export interface RetryInfo {
    /** Number of this retry: 1 for the first one. */
    attempt: number;
    /** Milliseconds that the client will wait. */
    delay: number;
    /** What went wrong. */
    error: ThorMailError;
}

/** Options of one call, which win over the settings of the client. */
export interface CallOptions {
    /** Cancels the request and the waits between retries. The error has the code `ABORTED`. */
    signal?: AbortSignal;
    /** Milliseconds to wait for each request. */
    timeout?: number;
    /** Milliseconds for the call with all its retries. The error has the code `TOTAL_TIMEOUT`. */
    totalTimeout?: number;
}

export interface ThorMailConfig {
    /** Address of your ThorMail API, such as `https://api.example.com`. */
    baseUrl: string;
    workspaceId: string | number;
    apiKey: string;
    /** Milliseconds to wait for each request. Default: 30000. */
    timeout?: number;
    retry?: RetryConfig;
    /** Log every request to the console. The API key is never logged. Default: false. */
    debug?: boolean;
    /**
     * `auto` (the default) gives every send its own idempotency key and repeats it in the retries of that call, so a
     * retry cannot send the message twice. `off` sends a key only when you pass one.
     */
    idempotency?: 'auto' | 'off';
    /** Milliseconds for a call with all its retries. Default: no limit. */
    totalTimeout?: number;
    /** Your own `fetch`, for a proxy or for tests. Default: the global one. */
    fetch?: typeof fetch;
    /** Headers for every request. They cannot replace the credentials. */
    headers?: Record<string, string>;
    /** Sent as `User-Agent`. */
    userAgent?: string;
    /** Gets the events of the client, instead of the console. */
    logger?: Logger;
    /** Called before each wait for a retry. An error that it throws is ignored. */
    onRetry?: (info: RetryInfo) => void;
}

/** A message type is open: an adapter says which type it sends. `EMAIL` is the default. */
export type MessageType = 'EMAIL' | 'SMS' | 'PUSH' | 'WEBHOOK' | (string & {});

export interface MessagePayload {
    /** Recipient: an email address, a phone number, a device token... */
    to: string;
    type?: MessageType;
    subject?: string;
    /** Content, usually HTML. Ignored when `templateId` is set. */
    body?: string;
    /** Template variables and options for the adapter. */
    data?: Record<string, unknown>;
    /** ID of an active template. */
    templateId?: number | string;
    /** ISO 8601 date, or a `Date`: the earliest time to send. */
    scheduledAt?: string | Date;
    /** Sends only through this adapter and skips the routing rules, such as `thormail:smtp`. */
    adapterId?: string;
    /** Sent as `X-Idempotency-Key`: a repeated key answers `409` with the first job ID. */
    idempotencyKey?: string;
}

/** A message of a batch: any field of a message, except the idempotency key. */
export type BatchMessage = Omit<MessagePayload, 'idempotencyKey'>;

export interface BatchPayload extends Partial<Omit<MessagePayload, 'to' | 'idempotencyKey'>> {
    /** From 1 to 100 messages. The other fields are defaults for all of them, and each message can override them. */
    emails: BatchMessage[];
    /** Sent as `X-Idempotency-Key`. In a batch the key belongs to the whole request. */
    idempotencyKey?: string;
}

export interface SendResponse {
    /** Job ID. `202` means that the message is in the queue, not that it was delivered. */
    id: string;
    status: 'accepted';
}

export interface BatchResponse {
    status: 'accepted';
    count: number;
    ids: string[];
}

export type JobStatus = 'pending' | 'processing' | 'success' | 'failed' | 'bounced' | 'discarded' | 'unknown';

export interface StatusResponse {
    status: JobStatus;
    response: { id?: string; compiled?: { subject?: string; body?: string } } | null;
    provider_identifier?: string | null;
    created_at: string;
    /** Only when the job failed or bounced. */
    error?: Record<string, unknown>;
}

export interface RateLimitInfo {
    limit: number;
    remaining: number;
    /** Unix timestamp when the limit resets. */
    reset: number;
}

/** What `getConfig()` returns. It never has the API key. */
export interface PublicConfig {
    baseUrl: string;
    workspaceId: string;
    timeout: number;
    debug: boolean;
    retry: Required<RetryConfig>;
    idempotency: 'auto' | 'off';
    totalTimeout: number | null;
}

export interface WaitOptions {
    /** Milliseconds between two reads. Default: 1000. */
    interval?: number;
    /** Milliseconds to wait for the end of the job. Default: 60000. */
    timeout?: number;
    /** Tells when to stop. Default: the job is not `pending` or `processing` any more. */
    until?: (job: StatusResponse) => boolean;
    signal?: AbortSignal;
}

export interface SendManyOptions {
    /** Fields for all the messages, as in `sendBatch`. */
    defaults?: Partial<Omit<MessagePayload, 'to' | 'idempotencyKey'>>;
    /** Messages in each request, from 1 to 100. Default: 100. */
    batchSize?: number;
    /** The request number `n` is sent with the key `<key>:<n>`. Without it, each request gets its own. */
    idempotencyKey?: string;
    signal?: AbortSignal;
}

export interface SendManyResult {
    /** Messages accepted. */
    count: number;
    /** Job IDs, in the order of the messages. */
    ids: string[];
    /** Requests that were sent. */
    batches: number;
}

/** What `GET /health` answers. */
export type HealthResponse = Record<string, unknown>;

interface RequestOptions {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    /** The key was made by the client, not by the caller. */
    automaticKey?: boolean;
    call?: CallOptions;
}

interface ErrorBody {
    error?: unknown;
    code?: unknown;
    retryAfter?: unknown;
    details?: unknown;
    id?: unknown;
    index?: unknown;
    recipient?: unknown;
}

const validation = (message: string, code = 'VALIDATION_ERROR'): ThorMailError => new ThorMailError(message, 400, code);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isRecipient = (value: unknown): boolean =>
    isObject(value) && typeof value['to'] === 'string' && value['to'].trim() !== '';

const aborted = (): ThorMailError => new ThorMailError('The request was cancelled', 0, 'ABORTED');

/** A new random key, from `crypto` where there is one (Node.js 19 and later, browsers, Deno, Bun, Workers). */
function randomKey(): string {
    const webCrypto = (
        globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (bytes: Uint8Array) => Uint8Array } }
    ).crypto;
    if (typeof webCrypto?.randomUUID === 'function') return webCrypto.randomUUID();
    const bytes = new Uint8Array(16);
    if (typeof webCrypto?.getRandomValues === 'function') webCrypto.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Waits, and stops at once if the signal is cancelled. */
function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(aborted());
            return;
        }
        const onAbort = (): void => {
            clearTimeout(timer);
            reject(aborted());
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, milliseconds);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/** The entries that have a value, for `exactOptionalPropertyTypes`: an optional field cannot hold `undefined`. */
const defined = <T extends object>(values: T): { [K in keyof T]?: Exclude<T[K], undefined> } =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as {
        [K in keyof T]?: Exclude<T[K], undefined>;
    };

/**
 * Client of the ThorMail send API. It retries temporary failures with exponential backoff and jitter.
 *
 * @example
 * const client = new ThorMailClient({ baseUrl: 'https://api.example.com', workspaceId: 'id', apiKey: 'key' });
 * const { id } = await client.send({ to: 'user@example.com', subject: 'Hello', body: '<p>Hi</p>' });
 */
export class ThorMailClient {
    baseUrl: string;
    workspaceId: string;
    timeout: number;
    debug: boolean;
    retryConfig: Readonly<Required<BaseRetryConfig>>;
    /** Milliseconds for a call with all its retries, or `null` for no limit. */
    totalTimeout: number | null;
    idempotency: 'auto' | 'off';

    #apiKey: string;
    #lastRateLimit: RateLimitInfo | null = null;
    #maxRetryAfter: number | undefined;
    #fetch: typeof fetch | undefined;
    #headers: Record<string, string>;
    #userAgent: string | undefined;
    #logger: Logger | undefined;
    #onRetry: ((info: RetryInfo) => void) | undefined;

    constructor(config: ThorMailConfig) {
        // A JavaScript caller can pass anything, so every field is checked.
        const loose = config as Partial<ThorMailConfig> | undefined;
        if (!loose) throw new Error('ThorMailClient: Configuration object is required');
        if (!loose.baseUrl) throw new Error('ThorMailClient: baseUrl is required');
        if (!loose.workspaceId) throw new Error('ThorMailClient: workspaceId is required');
        if (!loose.apiKey) throw new Error('ThorMailClient: apiKey is required');
        const mode: unknown = loose.idempotency;
        if (mode !== undefined && mode !== 'auto' && mode !== 'off') {
            throw new Error('ThorMailClient: idempotency must be "auto" or "off"');
        }

        this.baseUrl = loose.baseUrl.replace(/\/+$/, '');
        this.workspaceId = String(loose.workspaceId);
        this.#apiKey = loose.apiKey;
        this.timeout = loose.timeout ?? DEFAULT_TIMEOUT_MS;
        this.debug = loose.debug ?? false;
        this.retryConfig = Object.freeze({
            maxRetries: loose.retry?.maxRetries ?? 3,
            baseDelay: loose.retry?.baseDelay ?? 1000,
            maxDelay: loose.retry?.maxDelay ?? 30_000,
            retryOn: loose.retry?.retryOn ?? DEFAULT_RETRY_STATUS,
            retryOnTimeout: loose.retry?.retryOnTimeout ?? true,
            retryOnNetwork: loose.retry?.retryOnNetwork ?? true
        });
        this.#maxRetryAfter = loose.retry?.maxRetryAfter;
        this.totalTimeout = loose.totalTimeout ?? null;
        this.idempotency = loose.idempotency ?? 'auto';
        this.#fetch = loose.fetch;
        this.#headers = { ...loose.headers };
        this.#userAgent = loose.userAgent;
        this.#logger = loose.logger;
        this.#onRetry = loose.onRetry;

        this.#log('Client initialized', { baseUrl: this.baseUrl, workspaceId: this.workspaceId });
    }

    /**
     * A client from the variables `THORMAIL_BASE_URL`, `THORMAIL_WORKSPACE_ID` and `THORMAIL_API_KEY`. The other
     * settings go in `overrides`, which also win over the variables.
     */
    static fromEnv(
        overrides: Partial<ThorMailConfig> = {},
        env: Record<string, string | undefined> = (
            globalThis as { process?: { env?: Record<string, string | undefined> } }
        ).process?.env ?? {}
    ): ThorMailClient {
        const missing = (Object.keys(ENV) as (keyof typeof ENV)[])
            .filter((field) => !overrides[field] && !env[ENV[field]])
            .map((field) => ENV[field]);
        if (missing.length > 0) throw new Error(`ThorMailClient.fromEnv: missing ${missing.join(', ')}`);
        return new ThorMailClient({
            baseUrl: env[ENV.baseUrl] ?? '',
            workspaceId: env[ENV.workspaceId] ?? '',
            apiKey: env[ENV.apiKey] ?? '',
            ...defined(overrides)
        });
    }

    /** Sends one message. */
    async send(payload: MessagePayload, options: CallOptions = {}): Promise<SendResponse> {
        const loose = payload as Partial<MessagePayload> | undefined;
        if (!isObject(loose)) throw validation('Payload must be an object');
        if (!isRecipient(loose)) throw validation('Missing or invalid "to" field');
        if (loose.scheduledAt && Number.isNaN(new Date(loose.scheduledAt).getTime())) {
            throw validation('Invalid "scheduledAt" date format');
        }

        const { idempotencyKey, ...message } = payload;
        const body =
            message.scheduledAt instanceof Date
                ? { ...message, scheduledAt: message.scheduledAt.toISOString() }
                : message;
        return await this.#request<SendResponse>('/v1/send', body, { ...this.#key(idempotencyKey), call: options });
    }

    /** Sends up to 100 messages in one request. It is all or nothing: if one is invalid, none is queued. */
    async sendBatch(payload: BatchPayload, options: CallOptions = {}): Promise<BatchResponse> {
        const loose = payload as Partial<BatchPayload> | undefined;
        if (!isObject(loose)) throw validation('Payload must be an object');
        const { emails } = loose;
        if (!Array.isArray(emails)) throw validation('Missing or invalid "emails" array');
        if (emails.length === 0) throw validation('The "emails" array cannot be empty');
        if (emails.length > MAX_BATCH_SIZE) {
            throw validation(
                `Batch size ${String(emails.length)} exceeds maximum of ${String(MAX_BATCH_SIZE)}`,
                'BATCH_SIZE_EXCEEDED'
            );
        }
        emails.forEach((recipient, index) => {
            if (!isObject(recipient)) throw validation(`Invalid recipient at index ${String(index)}`);
            if (!isRecipient(recipient)) throw validation(`Missing or invalid "to" field at index ${String(index)}`);
        });

        const { idempotencyKey, ...body } = payload;
        const dated = (message: object): object =>
            'scheduledAt' in message && message.scheduledAt instanceof Date
                ? { ...message, scheduledAt: message.scheduledAt.toISOString() }
                : message;
        return await this.#request<BatchResponse>(
            '/v1/send-batch',
            { ...dated(body), emails: body.emails.map(dated) },
            { ...this.#key(idempotencyKey), call: options }
        );
    }

    /**
     * Sends any number of messages, in requests of up to 100. The requests go one after the other. If one fails, the
     * error has `details.batch` (its number), `details.offset` (the position of its first message) and `details.accepted`
     * (the IDs that the earlier requests got).
     */
    async sendMany(messages: BatchMessage[], options: SendManyOptions = {}): Promise<SendManyResult> {
        if (!Array.isArray(messages) || messages.length === 0) throw validation('Missing or empty "messages" array');
        const size = options.batchSize ?? MAX_BATCH_SIZE;
        if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH_SIZE) {
            throw validation(`"batchSize" must be an integer from 1 to ${String(MAX_BATCH_SIZE)}`);
        }

        const ids: string[] = [];
        let batches = 0;
        for (let offset = 0; offset < messages.length; offset += size) {
            const batch = batches;
            try {
                const answer = await this.sendBatch(
                    {
                        ...options.defaults,
                        emails: messages.slice(offset, offset + size),
                        ...(options.idempotencyKey !== undefined && {
                            idempotencyKey: `${options.idempotencyKey}:${String(batch)}`
                        })
                    },
                    defined({ signal: options.signal })
                );
                ids.push(...answer.ids);
                batches++;
            } catch (error) {
                if (!(error instanceof ThorMailError)) throw error;
                throw new ThorMailError(
                    error.message,
                    error.statusCode,
                    error.code,
                    error.retryAfter,
                    { ...error.details, batch, offset, accepted: [...ids] },
                    { requestId: error.requestId, cause: error }
                );
            }
        }
        return { count: ids.length, ids, batches };
    }

    /** Reads the status of a job. */
    async status(id: string | number, options: CallOptions = {}): Promise<StatusResponse> {
        const text = String((id as string | number | undefined) ?? '');
        if (text === '') throw validation('Job ID is required');
        return await this.#request<StatusResponse>(`/v1/status/${encodeURIComponent(text)}`, undefined, {
            method: 'GET',
            call: options
        });
    }

    /** Reads the status of a job until it ends (or until `until` says so), and gives the last one. */
    async waitFor(id: string | number, options: WaitOptions = {}): Promise<StatusResponse> {
        const interval = options.interval ?? 1000;
        const timeout = options.timeout ?? 60_000;
        const ended =
            options.until ?? ((job: StatusResponse) => job.status !== 'pending' && job.status !== 'processing');
        const deadline = Date.now() + timeout;

        for (;;) {
            const job = await this.status(id, defined({ signal: options.signal }));
            if (ended(job)) return job;
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new ThorMailError(
                    `Job ${String(id)} did not end in ${String(timeout)}ms`,
                    0,
                    'WAIT_TIMEOUT',
                    null,
                    {
                        id: String(id),
                        lastStatus: job.status
                    }
                );
            }
            await sleep(Math.min(interval, left), options.signal);
        }
    }

    /** Sends a message and waits for its end. */
    async sendAndWait(
        payload: MessagePayload,
        options: WaitOptions = {}
    ): Promise<{ id: string; job: StatusResponse }> {
        const { id } = await this.send(payload, defined({ signal: options.signal }));
        return { id, job: await this.waitFor(id, options) };
    }

    /** Asks the server if it is up (`GET /health`). */
    async health(options: CallOptions = {}): Promise<HealthResponse> {
        return await this.#request<HealthResponse>('/health', undefined, { method: 'GET', call: options });
    }

    /** Changes the configuration. Returns the client, to chain calls. */
    configure(config: Partial<ThorMailConfig>): this {
        if (config.baseUrl) this.baseUrl = config.baseUrl.replace(/\/+$/, '');
        if (config.workspaceId) this.workspaceId = String(config.workspaceId);
        if (config.apiKey) this.#apiKey = config.apiKey;
        if (typeof config.timeout === 'number') this.timeout = config.timeout;
        if (typeof config.debug === 'boolean') this.debug = config.debug;
        if (config.retry) {
            const { maxRetryAfter, ...retry } = config.retry;
            this.retryConfig = Object.freeze({ ...this.retryConfig, ...retry });
            if (maxRetryAfter !== undefined) this.#maxRetryAfter = maxRetryAfter;
        }
        if (config.idempotency === 'auto' || config.idempotency === 'off') this.idempotency = config.idempotency;
        if (typeof config.totalTimeout === 'number') this.totalTimeout = config.totalTimeout;
        if (config.fetch) this.#fetch = config.fetch;
        if (config.headers) this.#headers = { ...config.headers };
        if (config.userAgent !== undefined) this.#userAgent = config.userAgent;
        if (config.logger) this.#logger = config.logger;
        if (config.onRetry) this.#onRetry = config.onRetry;
        return this;
    }

    /** Another client with these changes, and this one as it was. Use it when many requests share one client. */
    withOptions(options: Partial<ThorMailConfig>): ThorMailClient {
        return new ThorMailClient({
            baseUrl: this.baseUrl,
            workspaceId: this.workspaceId,
            apiKey: this.#apiKey,
            timeout: this.timeout,
            debug: this.debug,
            idempotency: this.idempotency,
            headers: this.#headers,
            ...defined({
                totalTimeout: this.totalTimeout ?? undefined,
                fetch: this.#fetch,
                userAgent: this.#userAgent,
                logger: this.#logger,
                onRetry: this.#onRetry
            }),
            ...defined(options),
            retry: {
                ...this.retryConfig,
                ...defined({ maxRetryAfter: this.#maxRetryAfter }),
                ...defined(options.retry ?? {})
            }
        });
    }

    /** The limits that the last answer reported, or `null` if none did. */
    getRateLimitInfo(): RateLimitInfo | null {
        return this.#lastRateLimit;
    }

    /** `true` when the last answer said that 10 requests or fewer remain. */
    isNearRateLimit(): boolean {
        return this.#lastRateLimit !== null && this.#lastRateLimit.remaining <= LOW_RATE_LIMIT;
    }

    /** The configuration, without the API key. */
    getConfig(): PublicConfig {
        return {
            baseUrl: this.baseUrl,
            workspaceId: this.workspaceId,
            timeout: this.timeout,
            debug: this.debug,
            retry: { ...this.retryConfig, maxRetryAfter: this.#maxRetryAfter ?? this.retryConfig.maxDelay },
            idempotency: this.idempotency,
            totalTimeout: this.totalTimeout
        };
    }

    /** The key of the caller, or a new one for this call, so its retries cannot send twice. */
    #key(userKey: string | undefined): RequestOptions {
        const own = idempotencyHeader(userKey);
        if (own.headers || this.idempotency === 'off') return own;
        return { headers: { 'X-Idempotency-Key': randomKey() }, automaticKey: true };
    }

    #log(message: string, data?: Record<string, unknown>): void {
        if (this.#logger) {
            this.#logger.debug(message, data);
            return;
        }
        if (!this.debug) return;
        console.log(`[ThorMail ${new Date().toISOString()}] ${message}`, data ? JSON.stringify(data) : '');
    }

    /** Exponential backoff with jitter (plus or minus 25%). A `Retry-After` from the server wins. */
    #backoff(attempt: number, serverRetryAfter: number | null = null): number {
        const { baseDelay, maxDelay } = this.retryConfig;
        if (serverRetryAfter !== null && serverRetryAfter > 0) {
            return Math.min(serverRetryAfter * 1000, this.#maxRetryAfter ?? maxDelay);
        }
        const exponential = baseDelay * 2 ** attempt;
        const jitter = exponential * 0.25 * (Math.random() * 2 - 1);
        return Math.min(Math.max(exponential + jitter, 0), maxDelay);
    }

    #shouldRetry(error: ThorMailError, attempt: number): boolean {
        const { maxRetries, retryOn, retryOnTimeout, retryOnNetwork } = this.retryConfig;
        if (attempt >= maxRetries) return false;
        if (error.isTimeout()) return retryOnTimeout;
        if (error.isNetworkError()) return retryOnNetwork;
        return retryOn.includes(error.statusCode);
    }

    #readRateLimit(response: Response): void {
        const limit = response.headers.get('X-RateLimit-Limit');
        const remaining = response.headers.get('X-RateLimit-Remaining');
        const reset = response.headers.get('X-RateLimit-Reset');
        if (limit && remaining && reset) {
            this.#lastRateLimit = {
                limit: Number.parseInt(limit, 10),
                remaining: Number.parseInt(remaining, 10),
                reset: Number.parseInt(reset, 10)
            };
        }
    }

    async #request<T>(endpoint: string, body?: object, options: RequestOptions = {}): Promise<T> {
        const method = options.method ?? 'POST';
        const call = options.call ?? {};
        const headers = {
            ...this.#headers,
            ...(this.#userAgent !== undefined && { 'User-Agent': this.#userAgent }),
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Workspace-ID': this.workspaceId,
            'X-API-Key': this.#apiKey,
            'X-Client-SDK': `@thormail/client/${VERSION}`,
            ...options.headers
        };
        const totalTimeout = call.totalTimeout ?? this.totalTimeout;
        const deadline = totalTimeout === null ? Infinity : Date.now() + totalTimeout;
        const totalError = (cause: ThorMailError | null): ThorMailError =>
            new ThorMailError(`Total timeout of ${String(totalTimeout)}ms exceeded`, 0, 'TOTAL_TIMEOUT', null, null, {
                cause
            });
        let lastError: ThorMailError | null = null;

        for (let attempt = 0; attempt <= this.retryConfig.maxRetries; attempt++) {
            if (call.signal?.aborted) throw aborted();
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw totalError(lastError);

            this.#log(`Request attempt ${String(attempt + 1)}/${String(this.retryConfig.maxRetries + 1)}`, {
                endpoint,
                method
            });
            const failure = await this.#attempt(
                `${this.baseUrl}${endpoint}`,
                method,
                headers,
                body,
                Math.min(call.timeout ?? this.timeout, remaining),
                call.signal
            );
            if (!(failure instanceof ThorMailError)) return failure.data as T;

            // The first try was saved, and its answer got lost: the server has the job of that key.
            const first = failure.details?.['id'];
            if (
                attempt > 0 &&
                options.automaticKey &&
                endpoint === '/v1/send' &&
                failure.isDuplicate() &&
                (typeof first === 'string' || typeof first === 'number')
            ) {
                this.#log('The first try was saved', { id: String(first) });
                return { id: String(first), status: 'accepted' } as T;
            }
            if (failure.isAborted() || !this.#shouldRetry(failure, attempt)) throw failure;
            lastError = failure;

            const delay = this.#backoff(attempt, failure.retryAfter);
            if (Date.now() + delay >= deadline) throw totalError(failure);
            this.#log(
                `${failure.code ?? 'HTTP ' + String(failure.statusCode)}, retrying in ${String(Math.round(delay))}ms`
            );
            try {
                this.#onRetry?.({ attempt: attempt + 1, delay, error: failure });
            } catch (error) {
                this.#log('onRetry failed', { error: String(error) });
            }
            await sleep(delay, call.signal);
        }

        // Unreachable while `#shouldRetry` stops at `maxRetries`. It is here so a change there cannot return nothing.
        throw (
            lastError ??
            new ThorMailError(
                `Request failed after ${String(this.retryConfig.maxRetries)} retries`,
                0,
                'MAX_RETRIES_EXCEEDED'
            )
        );
    }

    /** One try. It returns the data, or the error that the caller can retry or throw. */
    async #attempt(
        url: string,
        method: string,
        headers: Record<string, string>,
        body: object | undefined,
        timeout: number,
        signal: AbortSignal | undefined
    ): Promise<{ data: unknown } | ThorMailError> {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();
        }, timeout);
        const cancel = (): void => {
            controller.abort();
        };
        signal?.addEventListener('abort', cancel, { once: true });

        try {
            const init: RequestInit = { method, headers, signal: controller.signal };
            if (method !== 'GET' && body) init.body = JSON.stringify(body);
            const response = await (this.#fetch ?? fetch)(url, init);
            this.#readRateLimit(response);

            const data = await readJson(response);
            if (response.ok) {
                this.#log('Request successful', { status: response.status });
                return { data };
            }
            return errorFromResponse(response, data as ErrorBody);
        } catch (error) {
            if (signal?.aborted) return aborted();
            if (error instanceof Error && error.name === 'AbortError') {
                return new ThorMailError(`Request timeout after ${String(timeout)}ms`, 0, 'TIMEOUT');
            }
            if (error instanceof TypeError) {
                return new ThorMailError(
                    'Network error: Unable to connect to ThorMail API',
                    0,
                    'NETWORK_ERROR',
                    null,
                    { originalError: error.message },
                    { cause: error }
                );
            }
            return new ThorMailError(
                error instanceof Error && error.message ? error.message : 'An unexpected error occurred',
                0,
                'UNKNOWN_ERROR',
                null,
                { originalError: String(error) },
                { cause: error }
            );
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
        }
    }
}

/** Creates a client. The same as `new ThorMailClient(config)`. */
export function createClient(config: ThorMailConfig): ThorMailClient {
    return new ThorMailClient(config);
}

function idempotencyHeader(key: string | undefined): RequestOptions {
    if (key === undefined || key === '') return {};
    if (typeof key !== 'string') throw validation('Invalid "idempotencyKey" format, must be string');
    return { headers: { 'X-Idempotency-Key': key } };
}

async function readJson(response: Response): Promise<unknown> {
    if (!response.headers.get('Content-Type')?.includes('application/json')) return {};
    try {
        return await response.json();
    } catch {
        // An empty or invalid answer has no data.
        return {};
    }
}

function errorFromResponse(response: Response, body: ErrorBody): ThorMailError {
    const retryAfterHeader = Number.parseInt(response.headers.get('Retry-After') ?? '', 10);
    const retryAfterBody = typeof body.retryAfter === 'number' ? body.retryAfter : null;
    const details: ErrorDetails = isObject(body.details) ? { ...body.details } : {};
    // A repeated idempotency key answers with the ID of the first job.
    if (body.id !== undefined) details['id'] = body.id;
    // In a batch, these say which message is invalid.
    if (body.index !== undefined) details['index'] = body.index;
    if (body.recipient !== undefined) details['recipient'] = body.recipient;

    return new ThorMailError(
        typeof body.error === 'string' && body.error
            ? body.error
            : `Request failed with status ${String(response.status)}`,
        response.status,
        typeof body.code === 'string' ? body.code : null,
        Number.isNaN(retryAfterHeader) || retryAfterHeader === 0 ? retryAfterBody : retryAfterHeader,
        Object.keys(details).length > 0 ? details : null,
        { requestId: response.headers.get('X-Request-Id') }
    );
}

export default { ThorMailClient, ThorMailError, createClient };
