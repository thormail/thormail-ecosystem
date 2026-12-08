---
type: vision
kit: 2
title: Vision
status: active
summary: The open ecosystem around ThorMail: the adapters that connect providers and the clients that call the API.
owner: ThorMail maintainers
updated: 2026-12-08
audience: contributors, adapter authors, people who run ThorMail
tags: ecosystem, adapters, clients, open-source
---

# Vision

## The problem

ThorMail is a self-hosted messaging API. It does not talk to any provider by itself, and it should not: every provider has its own API, limits and failures, and the list never ends. Applications also need a simple way to call ThorMail from their language or platform.

## Who it is for

- **People who run ThorMail** and need an adapter for their provider, or a client for their application.
- **Adapter authors** who connect a provider that has no adapter yet.
- **Maintainers** of the core, who need the adapters and clients to stay true to its contracts.

## What it is

- The **official adapters**: npm packages named `thormail-adapter-*`, one for each provider (SMTP, Amazon SES, Resend, Mandrill, OneSignal, Telegram and a generic REST one).
- The **official clients**: `@thormail/client` for Node.js and a plugin for WordPress.
- The **reference** for anyone who writes an adapter: small, readable, tested and without surprises.
- All of it under the [MIT license](../LICENSE), like the [core](https://github.com/thormail/thormail).

## What it is not

- It is not the core. The backend, the worker and the dashboard live in [thormail/thormail](https://github.com/thormail/thormail), and the contracts that this repository follows are there.
- It is not a list of every adapter in the world. Anybody can publish a `thormail-adapter-*` package from their own account. The ones here are the ones the ThorMail project maintains.
- It is not affiliated with the providers. "Official" means maintained by the ThorMail project, not endorsed by the provider.

## What success looks like

- A new ThorMail user installs an adapter from the dashboard and its review shows a verified publisher, a license, no install scripts and readable code.
- A change in the core contracts is caught here by the tests, before users notice.
- A new adapter takes an afternoon: copy the structure, implement the interface, pass the shared contract tests.
- Every published version comes from the CI, with provenance, and has a changelog.
