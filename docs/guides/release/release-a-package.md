---
type: guide
kit: 2
domain: release
title: Release a package
status: active
summary: Declare a change with a changeset, and publish it to npm from the CI with Trusted Publishing. Includes the one-time npm setup.
owner: ThorMail maintainers
updated: 2026-12-08
audience: maintainers
applies_to: releases of thormail-adapter-* packages and @thormail/client
paths: .changeset/**, .github/workflows/release.yml, scripts/publish.ts, Adapters/*/package.json, Clients/js/*/package.json
tags: release, npm, changesets, trusted-publishing
---

# Release a package

The rules are in the [release contract](../../contracts/release/release.md). This guide is the how.

## When to use this

- You changed a published package and want its next version on npm.
- You add a new package, or set up npm for the first time.

## Steps

### 1. Declare the change in your pull request

```bash
docker compose run --rm workspace pnpm changeset
```

Choose the packages, the bump and write a note for people who use the package.

| Bump    | When                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------- |
| `patch` | A fix with no change for people who already use it                                                        |
| `minor` | A new feature, or a new optional configuration field                                                      |
| `major` | A change that can break an installation that works: a renamed field, a stricter check, a removed behavior |

The CI fails if a package changed and has no changeset. The private packages (`tooling`, `scripts` and `integration`) are in `ignore` of `.changeset/config.json` and need none: add a new private package there.

### 2. Merge to `main`

The release workflow runs `pnpm check` and the [integration tests](../testing/integration-tests.md), and then opens, or updates, the pull request **chore: version packages**. It has the new versions and the `CHANGELOG.md` of each package.

### 3. Merge the version pull request

The workflow runs the same tests again. Then `scripts/publish.ts` publishes with `npm publish` the versions that are not on npm yet, with provenance. It creates a Git tag for each one. Nobody publishes by hand.

### 4. Check it

- The package page on npmjs.com shows the new version and the green "Provenance" mark.
- In a ThorMail dashboard, **Adapters > Repository** shows the new version as official. The publisher can be **GitHub Actions**: the core knows the package by its provenance, which names this repository.

## One-time setup in npm

The owner of the npm account does this. The account is `thormail`, one of the publishers that the ThorMail core marks as verified (`VERIFIED_PUBLISHERS` in the core).

1. A package that does not exist yet needs its **first version published once** from the npm account (`npm publish --access public` from the built package folder). Trusted Publishing can only be set for a package that exists.
2. For **each package**, open `https://www.npmjs.com/package/<name>/access` and go to **Trusted Publisher**.
3. Choose **GitHub Actions** and write:
    - Organization or user: `thormail`
    - Repository: `thormail-ecosystem`
    - Workflow filename: `release.yml`
    - Environment name: empty
    - Allowed actions: check **Allow `npm publish`**. The workflow runs `npm publish` (from `scripts/publish.ts`); `npm stage publish` alone is not enough. Leave **Allow `npm dist-tag`** unchecked: the workflow publishes to `latest` and does not manage tags.
4. Check that the fields are right, because they cannot be changed later: to change them, delete the connection and create a new one. Then save. There is no token to create and nothing to store in GitHub.
5. Optional: in the package settings, choose **Require two-factor authentication and disallow tokens**, so only the workflow can publish.

## What can go wrong

- **`E404` or "not authorized" when publishing:** the trusted publisher of that package is missing, has another workflow name, or does not allow `npm publish`. Check step 3 of the setup.
- **The checks do not run on the version pull request:** GitHub does not start workflows for a pull request that the default `GITHUB_TOKEN` opens. If `pnpm check` is a required status, close and reopen the pull request, or give the release workflow a token of a GitHub App.
- **The version PR does not open:** there are no changesets on `main`. Check `.changeset/`.
- **A bad version is out:** never replace it. Publish a fix with a new changeset and run `npm deprecate <name>@<version> "reason"`.
- **The integration tests fail:** nothing is published. Run `pnpm test:integration` to see the failure on your machine (it needs Docker).
- **Some packages were published and others were not:** fix the cause and run the workflow again. The versions that are on npm already are skipped.
- **The new version is not on npm after a green run:** the registry can answer from a cache for some minutes. Read the log of the run (`Published <name>@<version>`) before you change anything.
- **`You cannot publish over the previously published versions` in the log of a green run:** it is expected. The same cache hid a version that exists, and the script counts it as published.
