# Adapters

One npm package for each provider. Each folder has its own README with the fields, the behavior and the limits of the adapter.

| Provider | Package |
|---|---|
| SMTP | [`thormail-adapter-smtp`](thormail-adapter-smtp) |
| Amazon SES | [`thormail-adapter-ses`](thormail-adapter-ses) |
| Resend | [`thormail-adapter-resend`](thormail-adapter-resend) |
| Mandrill | [`thormail-adapter-mandrill-email`](thormail-adapter-mandrill-email) |
| OneSignal | [`thormail-adapter-onesignal`](thormail-adapter-onesignal) |
| Telegram | [`thormail-adapter-telegram`](thormail-adapter-telegram) |
| Any HTTP API | [`thormail-adapter-generic-rest`](thormail-adapter-generic-rest) |

## Write an adapter

- The behavior of the class (methods, results, errors, webhooks) is defined by the core: [adapter interface](https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md) and [guide to write an adapter](https://github.com/thormail/thormail/blob/main/docs/guides/adapters/write-an-adapter.md).
- What this repository asks of each package (TypeScript, `dist/`, license, tests, no install scripts) is in the [adapter package contract](../docs/contracts/adapters/adapter-package.md).
- Start from [`thormail-adapter-smtp`](thormail-adapter-smtp): it has the structure, the tests with an invented server and the shared contract test.

Do not copy the interface here: the core is the source of truth.
