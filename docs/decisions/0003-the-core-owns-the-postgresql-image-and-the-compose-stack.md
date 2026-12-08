---
type: decision
kit: 2
title: The core owns the PostgreSQL image and the compose stack
status: active
summary: This repository no longer ships a PostgreSQL image or a compose stack: thormail/thormail builds and publishes them.
date: 2026-12-08
deciders: ThorMail maintainers
supersedes:
superseded_by:
tags: docker, postgres, core
---

# 0003. The core owns the PostgreSQL image and the compose stack

## Context

This repository had `Dockers/Compose`, a stack of the paid beta with Redis, a `frontend` image and a one-click installer, and `Dockers/Postgres18`, the image `thormail/postgres-thormail`. ThorMail 2 is free and open source, uses only PostgreSQL and builds everything from `docker/` in [thormail/thormail](https://github.com/thormail/thormail), which also publishes `postgres-thormail` in its release workflow. Two repositories that publish the same image name would conflict, and the old compose file pulls images that version 2 cannot use without the update steps.

## Decision

- Delete `Dockers/Compose` and `Dockers/Postgres18` from this repository.
- The README links to the `docker/` folder of the core.
- The core is the only publisher of `postgres-thormail`.

## Consequences

- One source of truth for the stack, and no stale instructions.
- Old links to these folders break. The README says where they went.
