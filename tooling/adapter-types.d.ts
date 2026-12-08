/**
 * The adapter interface of the ThorMail core, as types. Source of truth:
 * https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md
 *
 * Adapters import these as `import type`, so nothing of this file reaches the published package.
 */

export type FieldType =
    'text' | 'password' | 'number' | 'boolean' | 'select' | 'textarea' | 'json-template' | 'customHeaders';

export interface ConfigField {
    name: string;
    label: string;
    type: FieldType;
    required?: boolean;
    options?: string[];
    placeholder?: string;
    hint?: string;
    group?: string;
    defaultValue?: unknown;
}

export interface AdapterMetadata {
    name: string;
    description?: string;
    /** Type of message it sends. Without it, the adapter sends email. */
    type?: string;
    icon?: string;
    group?: string;
}

export interface SendParams {
    to: string;
    subject?: string;
    body?: string;
    /** Template variables and options for the adapter. Always an object. */
    data: Record<string, unknown>;
    /** The same in every attempt of one job. */
    idempotencyKey: string;
}

export interface SendResult {
    success: boolean;
    /** Message ID of the provider. Needed to match webhooks. */
    id?: string;
    error?: string;
    /** `true` allows failover and retries. `false` ends the job. */
    isTemporary?: boolean;
    /** Seconds to stop using this adapter, for example after a rate limit. */
    pauseDuration?: number;
    [extra: string]: unknown;
}

export interface ValidateResult {
    success: boolean;
    message: string;
    canValidate: boolean;
}

export type WebhookStatus =
    | 'ACCEPTED'
    | 'DELIVERED'
    | 'SOFT-REJECT'
    | 'BOUNCED'
    | 'HARD-REJECT'
    | 'REJECTED'
    | 'COMPLAINED'
    | 'SPAM'
    | 'OPENED'
    | 'CLICKED';

export interface WebhookEvent {
    messageId: string;
    status: WebhookStatus | (string & {});
    [extra: string]: unknown;
}

export type WebhookResult = WebhookEvent | WebhookEvent[] | null;

export type Health = 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY' | null;

/** What an adapter instance offers to the core. */
export interface AdapterInstance {
    validateConfig(): Promise<ValidateResult>;
    sendMail(params: SendParams): Promise<SendResult>;
    /** `rawBody` has the bytes that the provider sent, to verify a signature made over them. */
    webhook(
        event: unknown,
        headers: Record<string, string | string[] | undefined>,
        rawBody?: Buffer
    ): Promise<WebhookResult>;
    healthCheck?(): Promise<Health>;
}
