# thormail-adapter-mandrill-email

## 2.0.0

### Major Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript, MIT licensed, with tests. When `webhookKey` is set, a wrong or missing `X-Mandrill-Signature` is refused, and the Webhook URL must be set with it (before, the check was skipped without the URL). `PaymentRequired` is now a permanent failure. Every request has a 20 second timeout, and a `429` pauses the adapter by its `Retry-After`.
