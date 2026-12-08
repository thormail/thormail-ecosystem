# @thormail/client

## 2.1.0

### Minor Changes

- [#11](https://github.com/thormail/thormail-ecosystem/pull/11) [`155334b`](https://github.com/thormail/thormail-ecosystem/commit/155334bb968e8dcb1d757faadff73342b7a14cf1) Thanks [@jodacame](https://github.com/jodacame)! - A retry never sends a message twice. Every `send` and `sendBatch` now has its own idempotency key, and the retries of that call repeat it. If a retry finds that the first try was saved, `send` gives the job of the first try. Use `idempotency: 'off'` for the old behavior. Batch errors keep `details.index` and `details.recipient`, and errors have `requestId` and `cause`.

    New and optional: `sendMany` (any number of messages), `waitFor` and `sendAndWait`, `health`, `withOptions`, `ThorMailClient.fromEnv`, `signal`, `timeout` and `totalTimeout` for each call, `retry.maxRetryAfter`, `fetch`, `headers`, `userAgent`, `logger`, `onRetry`, and a `Date` for `scheduledAt`. Everything that 2.0 did works as before.

## 2.0.0

### Major Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript. It ships ESM and CommonJS builds with the types generated from the code. The IDs of jobs are typed as strings, as the send API returns them, and `templateId` accepts the numeric ID. A batch is limited to 100 messages, as the API says. `status(id)` encodes the ID in the path. A repeated idempotency key now gives `error.isDuplicate()` and the ID of the first job in `error.details.id`. The `X-Client-SDK` header sends the real version.
