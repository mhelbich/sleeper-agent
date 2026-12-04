# ADR-0001: Postgres on the existing Coolify instance, audio stored in the database

**Status:** Accepted
**Date:** 2026-11-05

## Context

Sound libraries, per-server settings and sessions (including their event log, for restart
recovery and the summary) must persist. Each sound is an Ogg Opus file of at most 15 s
(~120 KB); a server holds at most 25, so ~3 MB per server.

## Decision

A database and role of its own on the **existing Coolify-managed Postgres 16**, accessed through
Drizzle. Sound files are stored **in the database** (`bytea`), not on a volume.

## Options considered

|                    | Postgres (existing instance)              | SQLite on a volume                              |
| ------------------ | ----------------------------------------- | ----------------------------------------------- |
| Ops                | Nothing new to run                        | One more volume to back up yourself             |
| Backups            | Existing Postgres backups cover audio too | Needs `VACUUM INTO` or the backup API, not `cp` |
| Local dev          | Postgres container in `compose.dev.yaml`  | Just a file                                     |
| Coupling           | Depends on the shared instance            | Self-contained                                  |
| Native add-ons     | None                                      | `better-sqlite3` (unless `node:sqlite`)         |
| A future dashboard | Reads the same database over the network  | Can't easily share the file across containers   |

Audio on a volume instead of `bytea` was rejected: a second thing to back up and keep consistent
with the rows, for files that are tiny and bounded.

## Consequences

- One backup covers everything. Assumption: the Coolify Postgres is backed up.
- Queries that list sounds must never select the audio column; a session loads its chosen
  sounds into memory once.
- The bot is down while the shared Postgres is down.
- Tests use PGlite (in-process); the image smoke test runs migrations against a real Postgres 16.
