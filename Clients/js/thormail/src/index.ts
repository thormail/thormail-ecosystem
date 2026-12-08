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
import { VERSION } from './version.ts';

/** The largest batch that the send API accepts. */
export const MAX_BATCH_SIZE = 100;

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRY_STATUS = [429, 500, 502, 503, 504];
const LOW_RATE_LIMIT = 10;

export interface RetryConfig {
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
    /** ISO 8601 date: the earliest time to send. */
    scheduledAt?: string;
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
}

export type ErrorDetails = Record<string, unknown>;

/** An error of the API (`statusCode` is the HTTP status), or of the connection (`statusCode` is 0). */
export class ThorMailError extends Error {
    readonly statusCode: number;
    readonly code: string | null;
    /** Seconds to wait before trying again, from `Retry-After`. */
    readonly retryAfter: number | null;
    readonly details: ErrorDetails | null;
    readonly timestamp: string;

    constructor(
        message: string,
        statusCode: number,
        code: string | null = null,
        retryAfter: number | null = null,
        details: ErrorDetails | null = null
    ) {
        super(message);
        this.name = 'ThorMailError';
        this.statusCode = statusCode;
        this.code = code;
        this.retryAfter = retryAfter;
        this.details = details;
        this.timestamp = new Date().toISOString();
    }

    isRateLimited(): boolean {
        return this.statusCode === 429;
    }

    isValidationError(): boolean {
        return this.statusCode === 400;
    }

    isAuthError(): boolean {
        return this.statusCode === 401;
    }

    isForbidden(): boolean {
        return this.statusCode === 403;
    }

    /** The recipient is in the suppression list. */
    isSuppressed(): boolean {
        return this.statusCode === 403 && this.code === 'suppression_list';
    }

    isNotFound(): boolean {
        return this.statusCode === 404;
    }

    /** The idempotency key was used before. `details.id` is the ID of the first job. */
    isDuplicate(): boolean {
        return this.statusCode === 409 && this.code === 'idempotency_key_exists';
    }

    isServerError(): boolean {
        return this.statusCode >= 500 && this.statusCode < 600;
    }

    isTimeout(): boolean {
        return this.code === 'TIMEOUT';
    }

    isNetworkError(): boolean {
        return this.code === 'NETWORK_ERROR';
    }

    isRetryable(): boolean {
        return DEFAULT_RETRY_STATUS.includes(this.statusCode) || this.isTimeout() || this.isNetworkError();
    }

    toJSON(): Record<string, unknown> {
        return {
            name: this.name,
            message: this.message,
            statusCode: this.statusCode,
            code: this.code,
            retryAfter: this.retryAfter,
            details: this.details,
            timestamp: this.timestamp
        };
    }
}

interface RequestOptions {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
}

interface ErrorBody {
    error?: unknown;
    code?: unknown;
    retryAfter?: unknown;
    details?: unknown;
    id?: unknown;
}

const validation = (message: string, code = 'VALIDATION_ERROR'): ThorMailError => new ThorMailError(message, 400, code);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isRecipient = (value: unknown): boolean =>
    isObject(value) && typeof value['to'] === 'string' && value['to'].trim() !== '';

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
    retryConfig: Readonly<Required<RetryConfig>>;

    #apiKey: string;
    #lastRateLimit: RateLimitInfo | null = null;

    constructor(config: ThorMailConfig) {
        // A JavaScript caller can pass anything, so every field is checked.
        const loose = config as Partial<ThorMailConfig> | undefined;
        if (!loose) throw new Error('ThorMailClient: Configuration object is required');
        if (!loose.baseUrl) throw new Error('ThorMailClient: baseUrl is required');
        if (!loose.workspaceId) throw new Error('ThorMailClient: workspaceId is required');
        if (!loose.apiKey) throw new Error('ThorMailClient: apiKey is required');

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

        this.#log('Client initialized', { baseUrl: this.baseUrl, workspaceId: this.workspaceId });
    }

    /** Sends one message. */
    async send(payload: MessagePayload): Promise<SendResponse> {
        const loose = payload as Partial<MessagePayload> | undefined;
        if (!isObject(loose)) throw validation('Payload must be an object');
        if (!isRecipient(loose)) throw validation('Missing or invalid "to" field');
        if (loose.scheduledAt && Number.isNaN(new Date(loose.scheduledAt).getTime())) {
            throw validation('Invalid "scheduledAt" date format');
        }

        const { idempotencyKey, ...message } = payload;
        return await this.#request<SendResponse>('/v1/send', message, idempotencyHeader(idempotencyKey));
    }

    /** Sends up to 100 messages in one request. It is all or nothing: if one is invalid, none is queued. */
    async sendBatch(payload: BatchPayload): Promise<BatchResponse> {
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
        return await this.#request<BatchResponse>('/v1/send-batch', body, idempotencyHeader(idempotencyKey));
    }

    /** Reads the status of a job. */
    async status(id: string | number): Promise<StatusResponse> {
        const text = String((id as string | number | undefined) ?? '');
        if (text === '') throw validation('Job ID is required');
        return await this.#request<StatusResponse>(`/v1/status/${encodeURIComponent(text)}`, undefined, {
            method: 'GET'
        });
    }

    /** Changes the configuration. Returns the client, to chain calls. */
    configure(config: Partial<ThorMailConfig>): this {
        if (config.baseUrl) this.baseUrl = config.baseUrl.replace(/\/+$/, '');
        if (config.workspaceId) this.workspaceId = String(config.workspaceId);
        if (config.apiKey) this.#apiKey = config.apiKey;
        if (typeof config.timeout === 'number') this.timeout = config.timeout;
        if (typeof config.debug === 'boolean') this.debug = config.debug;
        if (config.retry) this.retryConfig = Object.freeze({ ...this.retryConfig, ...config.retry });
        return this;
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
            retry: { ...this.retryConfig }
        };
    }

    #log(message: string, data?: Record<string, unknown>): void {
        if (!this.debug) return;
        console.log(`[ThorMail ${new Date().toISOString()}] ${message}`, data ? JSON.stringify(data) : '');
    }

    /** Exponential backoff with jitter (plus or minus 25%). A `Retry-After` from the server wins. */
    #backoff(attempt: number, serverRetryAfter: number | null = null): number {
        const { baseDelay, maxDelay } = this.retryConfig;
        if (serverRetryAfter !== null && serverRetryAfter > 0) return Math.min(serverRetryAfter * 1000, maxDelay);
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
        const headers = {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Workspace-ID': this.workspaceId,
            'X-API-Key': this.#apiKey,
            'X-Client-SDK': `@thormail/client/${VERSION}`,
            ...options.headers
        };
        let lastError: ThorMailError | null = null;

        for (let attempt = 0; attempt <= this.retryConfig.maxRetries; attempt++) {
            this.#log(`Request attempt ${String(attempt + 1)}/${String(this.retryConfig.maxRetries + 1)}`, {
                endpoint,
                method
            });
            const failure = await this.#attempt(`${this.baseUrl}${endpoint}`, method, headers, body);
            if (!(failure instanceof ThorMailError)) return failure.data as T;

            if (!this.#shouldRetry(failure, attempt)) throw failure;
            lastError = failure;
            const delay = this.#backoff(attempt, failure.retryAfter);
            this.#log(
                `${failure.code ?? 'HTTP ' + String(failure.statusCode)}, retrying in ${String(Math.round(delay))}ms`
            );
            await new Promise((resolve) => setTimeout(resolve, delay));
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
        body: object | undefined
    ): Promise<{ data: unknown } | ThorMailError> {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();
        }, this.timeout);

        try {
            const init: RequestInit = { method, headers, signal: controller.signal };
            if (method !== 'GET' && body) init.body = JSON.stringify(body);
            const response = await fetch(url, init);
            this.#readRateLimit(response);

            const data = await readJson(response);
            if (response.ok) {
                this.#log('Request successful', { status: response.status });
                return { data };
            }
            return errorFromResponse(response, data as ErrorBody);
        } catch (error) {
            if (error instanceof Error && error.name === 'AbortError') {
                return new ThorMailError(`Request timeout after ${String(this.timeout)}ms`, 0, 'TIMEOUT');
            }
            if (error instanceof TypeError) {
                return new ThorMailError('Network error: Unable to connect to ThorMail API', 0, 'NETWORK_ERROR', null, {
                    originalError: error.message
                });
            }
            return new ThorMailError(
                error instanceof Error && error.message ? error.message : 'An unexpected error occurred',
                0,
                'UNKNOWN_ERROR',
                null,
                { originalError: String(error) }
            );
        } finally {
            clearTimeout(timer);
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

    return new ThorMailError(
        typeof body.error === 'string' && body.error
            ? body.error
            : `Request failed with status ${String(response.status)}`,
        response.status,
        typeof body.code === 'string' ? body.code : null,
        Number.isNaN(retryAfterHeader) || retryAfterHeader === 0 ? retryAfterBody : retryAfterHeader,
        Object.keys(details).length > 0 ? details : null
    );
}

export default { ThorMailClient, ThorMailError, createClient };
