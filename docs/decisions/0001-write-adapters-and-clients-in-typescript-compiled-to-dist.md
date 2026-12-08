---
type: decision
kit: 2
title: Write adapters and clients in TypeScript compiled to dist
status: active
summary: The packages are strict TypeScript, compiled with tsc to a readable dist/index.js that package.json points to.
date: 2026-12-08
deciders: ThorMail maintainers
supersedes:
superseded_by:
tags: typescript, build, adapters
---

# 0001. Write adapters and clients in TypeScript compiled to dist

## Context

The adapters and the Node.js client were plain JavaScript, with no tests and a hand-written `index.d.ts`. The core is strict TypeScript, tests included. The core loads an adapter by resolving its `package.json` (`main` and `exports`) and importing it, and Node.js does not run TypeScript inside `node_modules`. The core also shows the code of an adapter to the user before installing it.

## Decision

- Source is strict TypeScript in `src/`. Tests are TypeScript too.
- `tsc` compiles to `dist/` as ESM for Node.js 24, with declarations and sourcemaps. No bundler and no minifier.
- `main` and `exports` point to `dist/index.js`. Only `dist`, the README and the license are published.
- The wording of the core contract ("the entry file is `index.js` in the root") is changed to "resolved by `main` and `exports`". The loader already works that way.

## Consequences

- Types catch interface mistakes before a release, and `.d.ts` files are generated.
- The published code is readable JavaScript, so the review of the core and the users can read it.
- The seven adapters and the client need a migration, and tests first to protect their behavior.
- Contributors need `pnpm build` before they run an adapter.
