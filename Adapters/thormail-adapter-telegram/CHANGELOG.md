# thormail-adapter-telegram

## 1.1.0

### Minor Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript, MIT licensed, with tests. New optional field `webhookSecret` checks the `X-Telegram-Bot-Api-Secret-Token` header. The bot token is removed from error messages. A subject is HTML-escaped in HTML mode. A `429` pauses the adapter. Every request has a 20 second timeout.
