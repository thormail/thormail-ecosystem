---
type: contract
kit: 2
domain: release
title: Release and publishing
status: active
summary: How a package of this repository goes from a merged change to a verified version on npm.
owner: ThorMail maintainers
updated: 2026-12-08
area: release
paths: .changeset/**, .github/workflows/**, Adapters/*/package.json, Clients/js/*/package.json
version: 1.0
consumers: maintainers, people who install the packages
enforced_by: .github/workflows/release.yml and the CI
tags: release, npm, changesets, provenance
---

# Release and publishing

## Types and shapes

- **Changeset:** a file in `.changeset/` that names the packages that change, the bump (`patch`, `minor` or `major`) and a note for the changelog.
- **Version PR:** the pull request that Changesets opens on `main`. It applies the bumps and writes `CHANGELOG.md` of each package.
- **Release:** the publication to npm of every package whose version changed.

## Interfaces

1. A pull request that changes a published package includes a changeset.
2. Merging to `main` runs the CI, and then the release workflow opens or updates the version PR.
3. Merging the version PR publishes the changed packages and creates a Git tag for each one.

## Rules and invariants

- Only the release workflow publishes. Nobody runs `npm publish` by hand. The workflow runs `scripts/publish.ts`, which calls `npm publish` for each version that is not on npm, and fails if the registry does not have the version afterwards. (`changeset publish` through pnpm reported success in the first release and published nothing.)
- The workflow authenticates with **npm Trusted Publishing** (OIDC). There is no `NPM_TOKEN`. Each package has the workflow of this repository set as its trusted publisher in npmjs.com, by the owner of the npm account.
- Every version has **provenance**.
- The build and the tests run in the same workflow, before publishing.
- The npm account that owns the packages is `thormail`: the core marks that publisher as verified.
- A published version is never replaced. A bad version is fixed with a new one and `npm deprecate`.
- A major version needs a note that says what breaks and how to migrate.

## Errors

- Publishing fails if the package has no changeset-made version, if the tests fail, or if npm refuses the OIDC identity. The workflow stops and nothing is published for that package.
