---
type: contract
kit: 2
domain: adapters
title: Adapter package
status: active
summary: What every official adapter package of this repository must keep true so the ThorMail core can install, review and load it.
owner: ThorMail maintainers
updated: 2026-12-08
area: adapter-package
paths: Adapters/**, tooling/**
version: 1.0
consumers: ThorMail core (installer, package review, worker), people who install adapters
enforced_by: tooling/contract.ts (shared contract test, run by every adapter) and pnpm check
tags: adapters, npm, package, quality
---

# Adapter package

The behavior of the class is defined by the core: the [adapter interface](https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md). This contract adds what this repository requires of each package. If the two disagree, the core wins and this file is fixed.

## Types and shapes

### `package.json`

| Field             | Value                                                          |
| ----------------- | -------------------------------------------------------------- |
| `name`            | `thormail-adapter-` plus lowercase letters, numbers and `-`    |
| `version`         | Semver, changed only by Changesets                             |
| `type`            | `module`                                                       |
| `main`, `exports` | `./dist/index.js`                                              |
| `files`           | `["dist", "README.md", "LICENSE"]`                             |
| `license`         | `MIT`                                                          |
| `keywords`        | Includes `thormail` and `thormail-adapter`                     |
| `engines.node`    | `>=24`                                                         |
| `repository`      | This repository, with `directory` set to the package folder    |
| `publishConfig`   | `access: public` and `provenance: true`                        |
| `scripts`         | No `preinstall`, `install` or `postinstall`                    |
| `dependencies`    | Only what the provider needs, each one justified in its README |

## Interfaces

The package default-exports a class with the methods of the core interface. The build is plain `tsc` output: readable, not minified, with no bundled code and no declaration files, because the core does not use types. The types of the interface live in `tooling/adapter-types.d.ts` and are imported with `import type`, so they never reach the package.

## Rules and invariants

- `getMetadata().name` is the official name of the provider. The README says that the adapter is not endorsed by the provider.
- Loading the module and constructing the class take no network calls and no more than 5 seconds.
- `sendMail` has an internal timeout lower than 30 seconds, the limit of the core. It returns failures instead of throwing.
- `isTemporary` is `true` only for network errors, timeouts, rate limits (`429`) and `5xx`. Any other provider answer ends the job.
- `idempotencyKey` is passed to the provider when it supports one.
- Credentials never appear in logs, errors or results.
- `webhook` verifies the signature over `rawBody` when the provider signs its events. The secret is an optional field of the configuration: when it is set, an event with a wrong or missing signature is refused; when it is not, the event is accepted so installations that already work keep working, and the README says that a secret should be set. A provider without signatures says so in the README.
- The adapter does not read local files and does not run commands.
- Every package passes the shared contract test: the built `dist/index.js` loads the way the core loads it, and its metadata, schema and methods have the shapes of the core.
- Every package has tests with a mock provider. Tests never reach a real provider.
- Every adapter has a case in the [integration tests](../../guides/testing/integration-tests.md), which install it in the published images of ThorMail and send through an invented provider.

## Errors

- A change that fails the contract test or `pnpm check` does not merge.
- A change in the behavior that existing users rely on, such as a renamed configuration field, needs a major version and a note in the changelog.
