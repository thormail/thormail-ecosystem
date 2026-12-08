---
type: decision
kit: 2
title: Publish to npm with Trusted Publishing and Changesets
status: active
summary: Packages are versioned with Changesets and published by the CI with npm Trusted Publishing (OIDC) and provenance, with no stored token.
date: 2026-12-08
deciders: ThorMail maintainers
supersedes:
superseded_by:
tags: npm, release, security, changesets
---

# 0002. Publish to npm with Trusted Publishing and Changesets

## Context

Eight packages are published on their own versions. The npm account that owns them is not the GitHub account of the repository, and publishing by hand from a laptop leaves no proof of where a version came from. A long-lived token stored as a secret can leak. The core shows a "verified publisher" check, so the packages must keep coming from the project's npm account.

## Decision

- Versions and changelogs come from **Changesets**. Each pull request declares its bump, and a version PR groups them.
- The release workflow publishes with **npm Trusted Publishing** (OIDC) and **provenance**. There is no `NPM_TOKEN`.
- The owner of the npm account sets the workflow as trusted publisher of each package once, in npmjs.com.
- Nobody publishes by hand.

## Consequences

- No secret to rotate or leak, and every version links to its commit and workflow run.
- The one-time setup of the trusted publisher is manual and has to be done for each package, including new ones. The release guide lists the steps.
- A new package's first version must be published once with the same account before OIDC can be configured for it.
