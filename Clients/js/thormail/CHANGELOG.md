# @thormail/client

## 2.0.0

### Major Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript. It ships ESM and CommonJS builds with the types generated from the code. The IDs of jobs are typed as strings, as the send API returns them, and `templateId` accepts the numeric ID. A batch is limited to 100 messages, as the API says. `status(id)` encodes the ID in the path. A repeated idempotency key now gives `error.isDuplicate()` and the ID of the first job in `error.details.id`. The `X-Client-SDK` header sends the real version.
