# thormail-adapter-onesignal

## 1.2.0

### Minor Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript, MIT licensed, with tests. A `5xx`, a timeout or a network error is now temporary, so ThorMail retries or fails over. Every request has a 20 second timeout. The webhook header token is compared in constant time. An error answer that is not JSON no longer breaks the adapter.
