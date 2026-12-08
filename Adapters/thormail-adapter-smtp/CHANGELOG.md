# thormail-adapter-smtp

## 1.1.0

### Minor Changes

- [#2](https://github.com/thormail/thormail-ecosystem/pull/2) [`c05c15a`](https://github.com/thormail/thormail-ecosystem/commit/c05c15a2a52a89d0374c4dee17826c9f71daac05) Thanks [@jodacame](https://github.com/jodacame)! - Rewritten in TypeScript and published as compiled, readable code in `dist/`. Now MIT licensed, with tests. The connection, greeting and socket timeouts are below the 30 seconds of ThorMail. The `headers` of a message are merged with the configured custom headers instead of replacing them. Nodemailer is updated to 10, which fixes known vulnerabilities of older versions.
