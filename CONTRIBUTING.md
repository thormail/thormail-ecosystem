# Contributing

Thank you for helping. Adapters and clients are how ThorMail reaches every provider and every application, so your work matters here.

By contributing you agree to the [MIT license](LICENSE) (the WordPress plugin is GPLv2 or later) and the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- **A new adapter:** open a [new adapter discussion](https://github.com/thormail/thormail-ecosystem/discussions/new?category=new-adapter) first. You can also publish it from your own npm account as `thormail-adapter-<provider>`, and ThorMail will find it.
- **A big change:** open a discussion first, so nobody wastes time.
- **A problem of the core** (backend, worker, dashboard): use [thormail/thormail](https://github.com/thormail/thormail/issues/new/choose).
- **A vulnerability:** read [SECURITY.md](SECURITY.md). Do not open an issue.

Read [AGENTS.md](AGENTS.md) and the [docs](docs): the rules there are the ones that review checks, whether you are a person or an AI agent.

## Set up

Nothing is installed on your computer:

```bash
docker compose run --rm workspace pnpm install
docker compose run --rm workspace pnpm check
```

With Node.js 24 and pnpm, `pnpm install` and `pnpm check` work directly. `pnpm check` builds, type checks, lints and tests every package. One package: `pnpm --filter <name> test`. `pnpm test:integration` installs every package in the published images of ThorMail (it needs Docker); the CI runs it, and [the guide](docs/guides/testing/integration-tests.md) says how to add a case.

## What a good pull request has

1. **Tests.** Every change has tests, and a bug fix starts with a test that fails. Tests use an invented provider (see `tooling/` and the tests of any adapter) and never reach a real one.
2. **A changeset.** Run `pnpm changeset` and say what changes for the people who use the package. Use `major` for anything that can break an installation that works.
3. **Docs.** The README of the package and the docs say what the code does.
4. **A Conventional Commit message**, such as `fix(ses): refuse an unsigned SNS notice`. The CI checks it.
5. **No secrets** in code, tests, logs or screenshots.

## Rules of an adapter

The full list is in the [adapter package contract](docs/contracts/adapters/adapter-package.md), and the behavior of the class is in the [core contract](https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md). The ones that are rejected most:

- It sends data only to its provider. No telemetry. No reading of local files. No commands.
- The constructor makes no network calls. `sendMail` returns failures and does not throw, and it gives up before 30 seconds.
- Only network errors, timeouts, `429` and `5xx` are temporary (`isTemporary: true`).
- Credentials never appear in logs, errors or results.
- Webhook signatures are verified over `rawBody`, with a constant-time comparison.
- Few dependencies, and no install scripts.
- Strict TypeScript that compiles to readable code. No minifier.

## Release

Maintainers publish. Merging your pull request does not publish anything: the release workflow opens a version pull request from the changesets, and merging it publishes. See [the release guide](docs/guides/release/release-a-package.md).
