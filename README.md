<h1 align="center">ThorMail ecosystem</h1>

<p align="center">
  The official adapters and clients of <a href="https://github.com/thormail/thormail">ThorMail</a>,<br>
  the free and open-source, self-hosted messaging API.
</p>

<p align="center">
  <a href="https://github.com/thormail/thormail-ecosystem/actions/workflows/ci.yml"><img src="https://github.com/thormail/thormail-ecosystem/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License"></a>
  <a href="https://www.npmjs.com/org/thormail"><img src="https://img.shields.io/badge/npm-%40thormail-CB3837?logo=npm&logoColor=white" alt="npm"></a>
</p>

---

ThorMail takes a message from your application, saves it in a queue and delivers it through the providers that you choose. It does not talk to any provider by itself: each provider is an **adapter**, an npm package that ThorMail installs and loads. Your applications call ThorMail with a **client**.

This repository has both:

| | What | Where |
|---|---|---|
| **Adapters** | One npm package for each provider | [`Adapters/`](Adapters) |
| **Clients** | The Node.js client and the WordPress plugin | [`Clients/`](Clients) |
| **Docs** | Vision, architecture, contracts and decisions | [`docs/`](docs) |

The core (backend, worker and dashboard) is in [thormail/thormail](https://github.com/thormail/thormail), also under the MIT license. To run ThorMail, start there: [Start](https://github.com/thormail/thormail#start).

## Official adapters

Install one from the dashboard, in **Adapters > Repository**, or write your own. "Official" means that the ThorMail project maintains it. It is not endorsed by the providers.

| Provider | Package | Sends | Delivery notices (webhooks) |
|---|---|---|---|
| SMTP | [`thormail-adapter-smtp`](Adapters/thormail-adapter-smtp) | Email | None: SMTP has no webhooks |
| Amazon SES | [`thormail-adapter-ses`](Adapters/thormail-adapter-ses) | Email | Amazon SNS, with an optional signature check |
| Resend | [`thormail-adapter-resend`](Adapters/thormail-adapter-resend) | Email | Svix signature |
| Mandrill (Mailchimp Transactional) | [`thormail-adapter-mandrill-email`](Adapters/thormail-adapter-mandrill-email) | Email | HMAC signature |
| OneSignal | [`thormail-adapter-onesignal`](Adapters/thormail-adapter-onesignal) | Email | Shared header token |
| Telegram | [`thormail-adapter-telegram`](Adapters/thormail-adapter-telegram) | `TELEGRAM` messages | None (only an optional secret-token check) |
| Any HTTP API | [`thormail-adapter-generic-rest`](Adapters/thormail-adapter-generic-rest) | `REST` messages | None |

Each package has its own README with its fields, its behavior and its limits. An adapter that sends another kind of message sets its `type`, and ThorMail routes the messages of that type to it. Learn more in the [adapter guide of the core](https://github.com/thormail/thormail/blob/main/docs/guides/adapters/write-an-adapter.md).

## Official clients

| Client | For | Install |
|---|---|---|
| [`@thormail/client`](Clients/js/thormail) | Node.js, with ESM, CommonJS and types | `pnpm add @thormail/client` |
| [WordPress plugin](Clients/wordpress) | Sends the email of WordPress through ThorMail | [Plugin guide](Clients/wordpress/README.md) |

```ts
import { ThorMailClient } from '@thormail/client';

const client = new ThorMailClient({
    baseUrl: 'https://thormail.example.com',
    workspaceId: 'your-workspace-id',
    apiKey: 'your-api-key'
});

const { id } = await client.send({
    to: 'person@example.com',
    subject: 'Welcome',
    body: '<p>Hello {{name}}</p>',
    data: { name: 'Ana' },
    idempotencyKey: 'welcome-42'
});
```

> Use the client on a server only. Never put your API key in a browser.

## Write your own adapter

Your provider has no adapter? An adapter is a small package: a class with a form for its settings, a `sendMail` method and, if the provider sends events, a `webhook` method.

1. Read the [adapter guide](https://github.com/thormail/thormail/blob/main/docs/guides/adapters/write-an-adapter.md) and the [adapter interface](https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md) of the core.
2. Start from a package of this repository. [`thormail-adapter-smtp`](Adapters/thormail-adapter-smtp) is the simplest.
3. Pass the [rules of an adapter package](docs/contracts/adapters/adapter-package.md), which the shared contract test checks.
4. Name it `thormail-adapter-<provider>` and publish it from your own npm account. ThorMail finds it by that name.

To have it maintained here as an official adapter, open a [new adapter discussion](https://github.com/thormail/thormail-ecosystem/discussions/new?category=new-adapter) first.

## Develop

Nothing is installed on your computer: everything runs in a container with Node.js 24 and pnpm.

```bash
docker compose run --rm workspace pnpm install
docker compose run --rm workspace pnpm check   # build, type check, lint and tests of every package
docker compose run --rm workspace pnpm --filter thormail-adapter-smtp test
```

If you have Node.js 24, `pnpm install` and `pnpm check` work without the container. `pnpm test:integration` (it needs Docker) tests every package in the published images of ThorMail.

The tests use invented providers. They never send a real message. Read [CONTRIBUTING.md](CONTRIBUTING.md) before your first pull request, and [docs/](docs) to see how it is built:

- [Vision](docs/vision.md) and [architecture](docs/architecture.md)
- [Adapter package rules](docs/contracts/adapters/adapter-package.md) and [release rules](docs/contracts/release/release.md)
- [Decisions](docs/decisions)
- [How a release is made](docs/guides/release/release-a-package.md)

## Security

Do not open a public issue for a vulnerability. Read [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Free to use, change and share, also in commercial products. The WordPress plugin is GPLv2 or later, as WordPress asks. Read [LEGAL.md](LEGAL.md) for the warranty and the trademark notes.
