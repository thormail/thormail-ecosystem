# ThorMail ecosystem: rules for agents

How to work in this repository. Details are in `docs/`.

## Read first

- [docs/vision.md](docs/vision.md): what this is and what it is not.
- [docs/architecture.md](docs/architecture.md): how it is built.
- Contracts: [adapter package](docs/contracts/adapters/adapter-package.md) and [release](docs/contracts/release/release.md). What every change must keep true.
- The core lives in [thormail/thormail](https://github.com/thormail/thormail) (MIT). Its contracts for the [adapter interface](https://github.com/thormail/thormail/blob/main/docs/contracts/adapters/adapter.md) and the [send API](https://github.com/thormail/thormail/blob/main/docs/contracts/api/send.md) are the source of truth. Do not copy them here: link them.

## Layout

- `Adapters/thormail-adapter-*`: one npm package for each provider. Source in `src/`, build in `dist/`.
- `Clients/js/thormail`: `@thormail/client`, the Node.js client.
- `Clients/wordpress`: the WordPress plugin.
- `docs/`: vision, architecture, contracts, decisions and guides.
- `.changeset/`: pending version changes.

It is a pnpm workspace. Each package is built and published on its own.

## Commands

Run them from the root.

| Task | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Build every package | `pnpm build` |
| Type check | `pnpm typecheck` |
| Lint and format check | `pnpm lint` |
| Tests | `pnpm test` |
| All of the above, as the CI runs it | `pnpm check` |
| Every package against the published images of ThorMail (needs Docker) | `pnpm test:integration` |
| Declare a version change | `pnpm changeset` |

Say in your report what you ran and what you did not.

## Hard rules

- **Every change has tests, and `pnpm check` passes before a pull request.** A bug fix starts with a test that fails. A change to an adapter or the client also passes `pnpm test:integration` (the CI runs it). The core does not test the official adapters: this repository does.
- **Do not break the adapter interface or `/v1` of the core.** The packages must keep working with the published versions of ThorMail that they declare.
- **Strict TypeScript, compiled to `dist/index.js` with `main` and `exports`.** Do not minify: users read the code before they install it.
- **No telemetry, no calls to any server but the provider of the adapter.** An adapter never reads local files, runs commands or writes secrets to logs.
- **No install scripts.** The core installs adapters with `--ignore-scripts`.
- **Few dependencies.** Node.js 24 already has `fetch` and `node:crypto`. Each dependency needs a reason in the pull request.
- **Verify webhook signatures** over `rawBody` when the provider signs its events. The core does not authenticate webhook calls.
- **Every change to a published package has a changeset.** Never run `npm publish` by hand: the release workflow publishes with provenance.
- **Never commit secrets**, `.env` files, tokens or real customer data.
- **Code, comments, docs and commits are in English.** Commits follow Conventional Commits (commitlint checks them).
- Update the docs in the same change as the code they describe.
