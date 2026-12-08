# thormail-adapter-resend

## 1.1.0

### Minor Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript, MIT licensed, with tests. Webhook signatures (Svix) are verified over the raw body when `webhookSigningSecret` is set, and a wrong or missing one is now refused instead of ignored. Only network errors, timeouts, `429` and `5xx` are temporary. An attachment with a local path ends the job instead of being retried forever. Every request has a 20 second timeout.
