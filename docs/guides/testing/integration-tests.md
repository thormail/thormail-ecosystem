---
type: guide
kit: 2
domain: testing
title: Integration tests against the images of ThorMail
status: active
summary: Run every adapter and the client against the published images of ThorMail, as the CI does, and add a case for a new adapter.
owner: ThorMail maintainers
updated: 2026-12-08
audience: maintainers, adapter authors
applies_to: integration/**, thormail-adapter-* and @thormail/client
paths: integration/**, .github/workflows/ci.yml, .github/workflows/release.yml
tags: testing, integration, docker, thormail-images
---

# Integration tests against the images of ThorMail

The unit tests of each package use an invented provider and the shared contract test. They do not tell if ThorMail can install the package and use it. These tests do, and the core does not run them for the official adapters: this repository does.

## When to use this

- You changed an adapter or the client, and want to see it work in a real ThorMail before a pull request.
- You add an adapter, and want it in the CI.
- A new version of ThorMail is out, and you want to know if the packages still work with it.

## Steps

1. Install Docker and the dependencies (`pnpm install --frozen-lockfile`). The tests need access to npmjs.org, for the dependencies of the adapters.
2. From the root, run:

    ```bash
    pnpm test:integration
    ```

    It builds and packs every package as npm would, and starts `thormail/thormail-backend`, `thormail/thormail-worker` and `thormail/postgres-thormail` (version 2 by default), a registry, a mailbox and the tests. Everything is deleted at the end. To try another version of ThorMail, set `THORMAIL_VERSION`, for example `THORMAIL_VERSION=2.0.1 pnpm test:integration`.

3. Read the result. Each adapter is installed from the registry with the same calls that the dashboard makes, it is set up, it sends a message through an invented provider, its notices are read, and a busy provider is tried again later. The client sends, waits, sends many messages, repeats a key and fails as the contract says.

The CI runs the same in the job `integration` of `ci.yml`, and `release.yml` runs it before it publishes.

## How it works

- `integration/registry.ts` is a registry. It serves the tarballs of this repository, and sends every other request to npmjs.org. ThorMail uses it through `NPM_REGISTRY`, so what is tested is the package that would be published.
- The packages have no provenance in the tests, so ThorMail does not mark them as verified. That part is the job of the release.
- The providers are invented. `integration/test/providers.ts` answers on the names of the real hosts (`api.resend.com` and the others), with a certificate that only the containers of the tests trust. Mailpit receives what the SMTP adapter sends.
- The tests are in `integration/test`. They have no dependencies: Node.js 24 runs the TypeScript.

## Add an adapter

1. Add a case in `CASES` of `integration/test/adapters.test.ts`: its `name`, the `config` that sets it up, the `host` that it calls, what the provider answers (`success`), where the recipient, the subject and the content are in its request (`read`), a failure that can be tried again (`busy`) and, if it has notices, `opened`.
2. If it calls a new host, add it to the certificate and to the aliases of the `tests` service in `integration/docker-compose.yml`.
3. Run `pnpm test:integration`.

## Errors

- **`The login`, or `It did not happen in time`:** ThorMail did not start. Read its logs with `docker compose -f integration/docker-compose.yml logs backend worker`.
- **An adapter is not installed:** read the answer of `analyze` in the test. A package without `main` or `exports`, or with install scripts, is refused by ThorMail.
- **The registry cannot be reached:** the tests need npmjs.org. Without it, the dependencies of the adapters cannot be installed.
