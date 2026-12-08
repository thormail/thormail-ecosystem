# @thormail/client

Official Node.js client for the **ThorMail Self-Hosted** API. Queue-based delivery for **email**, **SMS**, **push notifications**, and **webhooks**.

[ThorMail](https://github.com/thormail/thormail) is a free and open-source, self-hosted messaging API. This is its official client for Node.js. The contract of the API is in the [send API](https://github.com/thormail/thormail/blob/main/docs/contracts/api/send.md).

[![npm version](https://img.shields.io/npm/v/@thormail/client)](https://www.npmjs.com/package/@thormail/client)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

> [!CAUTION]
> **SECURITY WARNING: SERVER-SIDE USE ONLY**
>
> This client is designed exclusively for **Node.js** (backend) environments.
> **NEVER** use this client in browser-based applications (React, Vue, etc.) as it will expose your Workspace ID and API Key to the public. exposure of these credentials can lead to unauthorized usage of your ThorMail instance.

## Features

- 🖥️ **Server-Side Optimized** - Exclusive for Node.js backends
- 🔒 **Secure** - Designed to keep your credentials safe on the server
- 📦 **Zero Dependencies** - Lightweight and fast
- 🔄 **Auto-retry** - Exponential backoff with jitter for reliability
- 🧩 **ESM and CommonJS**, with TypeScript types included
- 🔁 **Idempotency keys** - A retry never sends twice, with automatic keys
- 🧰 **`sendMany`, `waitFor`, `AbortSignal`, your own `fetch`**

## Installation

```bash
npm install @thormail/client
```

```bash
yarn add @thormail/client
```

```bash
pnpm add @thormail/client
```

## Quick Start (Node.js)

```javascript
import { ThorMailClient } from '@thormail/client';

// Initialize with your Self-Hosted instance headers
const client = new ThorMailClient({
    baseUrl: 'https://api.your-thormail-server.com', // Your implementation URL
    workspaceId: 'your-workspace-id',
    apiKey: 'your-api-key'
});

// Send a single email
try {
    const result = await client.send({
        to: 'user@example.com',
        subject: 'Welcome!',
        body: '<h1>Hello {{name}}!</h1>',
        data: { name: 'John' }
    });
    console.log('Queued with ID:', result.id);
} catch (error) {
    console.error('Delivery failed:', error.message);
}
```

## Usage

### Initialization

```javascript
import { ThorMailClient, createClient } from '@thormail/client';

// Using constructor
const client = new ThorMailClient({
    baseUrl: 'https://api.your-thormail-server.com',
    workspaceId: 'your-workspace-id',
    apiKey: 'your-api-key',
    timeout: 30000,
    retry: {
        maxRetries: 3,
        baseDelay: 1000
    }
});
```

### Send Single Message

```javascript
// With template
const result = await client.send({
    to: 'user@example.com',
    templateId: 12, // the ID of an active template
    data: {
        name: 'John Doe',
        verificationCode: 'ABC123'
    }
});

// With inline content
const result = await client.send({
    to: 'user@example.com',
    subject: 'Order Confirmation',
    body: `
    <h1>Thanks for your order, {{name}}!</h1>
    <p>Order #{{orderId}} has been confirmed.</p>
  `,
    data: {
        name: 'John',
        orderId: 'ORD-12345'
    }
});

// Schedule for later
const result = await client.send({
    to: 'user@example.com',
    templateId: 12,
    scheduledAt: '2024-12-25T09:00:00Z'
});
```

### Send SMS

```javascript
const result = await client.send({
    to: '+1234567890',
    type: 'SMS',
    body: 'Your verification code is: 123456',
    data: {
        from_number: '+0987654321'
    }
});
```

### Send Push Notification

```javascript
const result = await client.send({
    to: 'device-token-here',
    type: 'PUSH',
    subject: 'New Message',
    body: 'You have a new message from John',
    data: {
        sound: 'default'
    }
});

// Send with Idempotency Key (Safe Retry)
const result = await client.send({
    to: 'user@example.com',
    subject: 'Payment Receipt',
    body: '<h1>Receipt #123</h1>',
    idempotencyKey: 'payment-receipt-123'
});
```

### Send Batch Messages

```javascript
const result = await client.sendBatch({
    templateId: 12,
    emails: [
        { to: 'alice@example.com', data: { name: 'Alice', promo: 'SAVE20' } },
        { to: 'bob@example.com', data: { name: 'Bob', promo: 'SAVE15' } },
        { to: 'charlie@example.com', data: { name: 'Charlie' } }
    ]
});

console.log(`Queued ${result.count} messages`);
console.log('Queue IDs:', result.ids);
```

A batch has from 1 to 100 messages. It is all or nothing: if one message is invalid, none is queued. The other fields are defaults for all of them, and each message can override them.

### Safe retries

Every `send` and `sendBatch` gets its own idempotency key, and the retries of that call repeat it. If the server saved a message but the answer was lost, the retry cannot send it twice. When that happens in a `send`, you get the job of the first try. Two different calls never share a key. To use your own key, pass `idempotencyKey`. To send no key at all, as in 2.0, use `idempotency: 'off'`.

### Send many messages

`sendMany` splits any number of messages in requests of up to 100. If one request fails, the error says which one and what the earlier ones got:

```javascript
try {
    const { ids, count } = await client.sendMany(messages, {
        defaults: { templateId: 3 },
        idempotencyKey: 'import-2026-12'
    });
} catch (error) {
    console.error(error.details.batch, error.details.offset, error.details.accepted); // and error.details.index, error.details.recipient
}
```

### Wait for a job

```javascript
const { id, job } = await client.sendAndWait({ to: 'user@example.com', subject: 'Hi' }, { timeout: 30000 });
const later = await client.waitFor(id, { interval: 500, until: (job) => job.status === 'success' });
```

### Cancel and limit

Every call takes a second argument with `signal`, `timeout` and `totalTimeout`. The error of a cancelled call has the code `ABORTED`, and one that used all its time has `TOTAL_TIMEOUT`.

```javascript
await client.send(message, { signal: AbortSignal.timeout(5000), totalTimeout: 10000 });
```

### Configuration from the environment

`ThorMailClient.fromEnv()` reads `THORMAIL_BASE_URL`, `THORMAIL_WORKSPACE_ID` and `THORMAIL_API_KEY`. `client.withOptions({ ... })` makes another client with some changes and leaves the first as it was. `client.health()` asks the server if it is up.

### Your own `fetch`, headers and logs

```javascript
const client = new ThorMailClient({
    baseUrl,
    workspaceId,
    apiKey,
    fetch: myFetch, // a proxy, or a fake in your tests
    headers: { 'X-Team': 'billing' }, // they cannot replace the credentials
    userAgent: 'my-app/1.0',
    logger: console, // anything with debug(message, data)
    onRetry: ({ attempt, delay, error }) => metrics.count('thormail.retry', { status: error.statusCode })
});
```

### Check Job Status

```javascript
try {
    const jobStatus = await client.status('12345');
    console.log('Status:', jobStatus.status); // success, bounced, failed, etc.

    if (jobStatus.status === 'failed') {
        console.error('Error:', jobStatus.error);
    }
} catch (error) {
    console.error('Failed to get status:', error.message);
}
```

## API Reference

### `ThorMailClient`

#### Constructor Options

| Option                | Type                | Required | Default          | Description                                                                |
| --------------------- | ------------------- | -------- | ---------------- | -------------------------------------------------------------------------- |
| `baseUrl`             | string              | Yes      | -                | URL of your ThorMail Self-Hosted API                                       |
| `workspaceId`         | string              | Yes      | -                | Your workspace identifier                                                  |
| `apiKey`              | string              | Yes      | -                | Your private workspace API key                                             |
| `timeout`             | number              | No       | 30000            | Request timeout in milliseconds                                            |
| `retry.maxRetries`    | number              | No       | 3                | Maximum retry attempts                                                     |
| `retry.maxRetryAfter` | number              | No       | `retry.maxDelay` | Longest wait that `Retry-After` of the server can ask for, in milliseconds |
| `idempotency`         | `'auto'` \| `'off'` | No       | `'auto'`         | Give every call its own idempotency key                                    |
| `totalTimeout`        | number              | No       | none             | Milliseconds for a call with all its retries                               |
| `fetch`               | function            | No       | global `fetch`   | Your own `fetch`                                                           |
| `headers`             | object              | No       | none             | Headers for every request                                                  |
| `userAgent`           | string              | No       | none             | Sent as `User-Agent`                                                       |
| `logger`              | `{ debug }`         | No       | none             | Gets the events of the client                                              |
| `onRetry`             | function            | No       | none             | Called before each wait for a retry                                        |

#### Methods

- `send(payload: MessagePayload, options?)`: Queue a single message. Returns `{ id, status: 'accepted' }`. `202` means that it is in the queue, not that it was delivered.
- `sendBatch(payload: BatchPayload, options?)`: Queue from 1 to 100 messages in one request.
- `sendMany(messages, options?)`: Queue any number of messages, in requests of up to 100.
- `waitFor(id, options?)` and `sendAndWait(payload, options?)`: Wait until a job ends.
- `health(options?)`: Ask the server if it is up.
- `withOptions(config)`: Another client with some changes.
- `ThorMailClient.fromEnv(overrides?)`: A client from the `THORMAIL_*` variables.
- `status(id, options?)`: Read the status of a job: `pending`, `processing`, `success`, `failed`, `bounced`, `discarded` or `unknown`.
- `getRateLimitInfo()` and `isNearRateLimit()`: The limits that the last answer reported.
- `configure(config)`: Update client configuration at runtime.
- `getConfig()`: Get current configuration (sanitized).

### `ThorMailError`

Custom error class with helper methods:

- `isRateLimited()`: 429 Too Many Requests
- `isAuthError()`: 401 Unauthorized
- `isSuppressed()`: 403 Recipient Suppressed
- `isDuplicate()`: 409, the idempotency key was used before. `error.details.id` is the ID of the first job
- `isRetryable()`: Network errors, timeouts, 429 or 5xx server errors
- `isAborted()`: The call was cancelled with its `signal`
- `requestId`: The `X-Request-Id` of the answer, and `cause`: the error that caused this one
- In a batch error, `details.index` and `details.recipient` say which message is invalid

## Development

From the root of the [ecosystem repository](https://github.com/thormail/thormail-ecosystem):

```bash
docker compose run --rm workspace pnpm --filter @thormail/client test
```

The tests run against an invented server. They never call a real ThorMail.

## Requirements

- **Node.js 18+**
- A running instance of **ThorMail Self-Hosted**

## License

[MIT](LICENSE) © ThorMail
