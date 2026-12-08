---
'@thormail/client': minor
---

A retry never sends a message twice. Every `send` and `sendBatch` now has its own idempotency key, and the retries of that call repeat it. If a retry finds that the first try was saved, `send` gives the job of the first try. Use `idempotency: 'off'` for the old behavior. Batch errors keep `details.index` and `details.recipient`, and errors have `requestId` and `cause`.

New and optional: `sendMany` (any number of messages), `waitFor` and `sendAndWait`, `health`, `withOptions`, `ThorMailClient.fromEnv`, `signal`, `timeout` and `totalTimeout` for each call, `retry.maxRetryAfter`, `fetch`, `headers`, `userAgent`, `logger`, `onRetry`, and a `Date` for `scheduledAt`. Everything that 2.0 did works as before.
