---
type: architecture
kit: 2
title: Architecture
status: active
summary: How the packages of the ecosystem are organized, built, tested and published, and how they meet the ThorMail core.
owner: ThorMail maintainers
updated: 2026-12-08
scope: the whole repository
paths: Adapters/**, Clients/**, .changeset/**, .github/workflows/**, tsconfig.base.json, pnpm-workspace.yaml
tags: monorepo, pnpm, typescript, npm, release
---

# Architecture

## Overview

```
 your application ──HTTP /v1──▶  ThorMail core  ──loads──▶  thormail-adapter-*  ──▶  provider
   (@thormail/client,            (backend, worker)          (npm packages          (SES, SMTP,
    WordPress plugin)                                        from this repo)         Resend...)
```

This repository holds the two edges of that picture: the **clients** that call the core, and the **adapters** that the core loads. Neither depends on the code of the core. They meet it only through its two public contracts:

- The [send API](https://github.com/thormail/thormail/blob/main/docs/contracts/api/send.md), used by the clients.
- The [adapter interface](https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md), implemented by the adapters.

## Layers and modules

It is a pnpm workspace. Every package is independent: its own version, changelog and npm release.

| Path                                   | Package                       | Role                                                                      |
| -------------------------------------- | ----------------------------- | ------------------------------------------------------------------------- |
| `Adapters/thormail-adapter-<provider>` | `thormail-adapter-<provider>` | One provider. A default-exported class that the core loads                |
| `Clients/js/thormail`                  | `@thormail/client`            | Node.js client of the send API                                            |
| `Clients/wordpress/thormail-client`    | not on npm                    | WordPress plugin that sends through the API                               |
| `tooling/`                             | private                       | Shared test helpers: the adapter contract test and a mock provider server |

`@thormail/client` is built twice, to `dist/esm` and `dist/cjs`, because applications use both module systems. `exports` picks the right one and carries its types.

### An adapter package

```
thormail-adapter-x/
├── src/index.ts      the class, in strict TypeScript
├── test/             node:test, with a mock provider
├── dist/index.js     generated, not minified, published
├── package.json      main and exports -> dist/index.js
└── README.md
```

- The class implements the interface of the core: `getMetadata`, `getConfigSchema`, `constructor(config)`, `validateConfig`, `sendMail`, `webhook` and `healthCheck`.
- It runs inside the backend and the worker with full access, so it keeps dependencies to a minimum and never touches anything but its provider.
- The constructor makes no network calls. `sendMail` returns failures and does not throw. `isTemporary` tells the core if it may retry or fail over.

## Data flow

1. **Send:** the application calls `POST /v1/send`. The core queues it. A worker calls `sendMail` of the adapter and stores the result.
2. **Webhook:** the provider calls `POST /api/v1/webhooks/<workspace>/<adapter>`. The core calls `webhook(event, headers, rawBody)`, and the adapter verifies the signature over `rawBody` and returns the event status.

## Build, test and release

- **Build:** `tsc` compiles `src/` to `dist/` as ESM for Node.js 24. No bundler and no minifier: the core shows the code to the user before installing it.
- **Tests:** `node:test`. Each adapter runs the shared contract test (it loads `dist/index.js` the way the core does) and its own tests against a mock provider. Tests never call a real provider.
- **Integration tests:** `integration/` installs every packed package, as the dashboard does, in the published images of ThorMail (`thormail/thormail-backend:2` and `-worker:2`), sets it up, sends through an invented provider and reads its notices. The client runs against the same ThorMail. The core does not test the official adapters, so this is where it is done. See the [guide](guides/testing/integration-tests.md). The CI runs it, and the release workflow runs it before it publishes.
- **Release:** every change to a package has a Changeset. The release workflow opens a version PR. Merging it publishes the changed packages to npm with [Trusted Publishing](decisions/0002-publish-to-npm-with-trusted-publishing-and-changesets.md) (OIDC) and provenance. Nobody holds an npm token.

## Decisions that shape it

- [0001 TypeScript compiled to dist](decisions/0001-write-adapters-and-clients-in-typescript-compiled-to-dist.md)
- [0002 Trusted Publishing and Changesets](decisions/0002-publish-to-npm-with-trusted-publishing-and-changesets.md)
- [0003 The core owns the PostgreSQL image](decisions/0003-the-core-owns-the-postgresql-image-and-the-compose-stack.md)

Contracts: [adapter package](contracts/adapters/adapter-package.md) and [release](contracts/release/release.md).

## Constraints

- Node.js 24 and ESM only.
- Packages published with `--ignore-scripts` in mind: no `preinstall`, `install` or `postinstall`.
- The package name starts with `thormail-adapter-`, so the Repository of the core can find it in npm. The core marks as verified only the publishers `thormail` and `jodacame`.
- A change that breaks a published adapter's behavior for existing users is a major version.
