export type ErrorDetails = Record<string, unknown>;

/** HTTP statuses that are tried again by default. */
export const DEFAULT_RETRY_STATUS = [429, 500, 502, 503, 504];

export interface ThorMailErrorOptions {
    /** `X-Request-Id` of the answer, to give to the person who runs the server. */
    requestId?: string | null;
    /** The error that caused this one, such as the failed `fetch`. */
    cause?: unknown;
}

/** An error of the API (`statusCode` is the HTTP status), or of the connection (`statusCode` is 0). */
export class ThorMailError extends Error {
    readonly statusCode: number;
    readonly code: string | null;
    /** Seconds to wait before trying again, from `Retry-After`. */
    readonly retryAfter: number | null;
    readonly details: ErrorDetails | null;
    readonly timestamp: string;
    /** `X-Request-Id` of the answer, or `null` when there was none. */
    readonly requestId: string | null;

    constructor(
        message: string,
        statusCode: number,
        code: string | null = null,
        retryAfter: number | null = null,
        details: ErrorDetails | null = null,
        options: ThorMailErrorOptions = {}
    ) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'ThorMailError';
        this.statusCode = statusCode;
        this.code = code;
        this.retryAfter = retryAfter;
        this.details = details;
        this.timestamp = new Date().toISOString();
        this.requestId = options.requestId ?? null;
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

    /** The caller cancelled the request with its `signal`. */
    isAborted(): boolean {
        return this.code === 'ABORTED';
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
            timestamp: this.timestamp,
            // Only when there is one, so the JSON of an error without it is the same as in 2.0.
            ...(this.requestId !== null && { requestId: this.requestId })
        };
    }
}
