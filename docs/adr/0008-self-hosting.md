# ADR-0008: Self-hosting with a public multi-arch image and a bundled-Postgres compose file

**Status:** Accepted
**Date:** 2026-12-04

## Context

The repository goes public, so others can run their own bot. Until now the image was private and
arm64 only (the maintainer's Coolify server is ARM), and the compose files were layered for the
maintainer's two setups: `compose.yaml` + `compose.dev.yaml` for development, `compose.yaml` +
`compose.prod.yaml` generated into a single `compose.coolify.yaml` for Coolify, with the database
on a shared Postgres (ADR-0001). Nothing of that works for someone with a plain Docker host.

## Decision

**A public multi-arch image, and a root `compose.yaml` that runs everything it needs.**

- **Image:** CI builds the runtime image on native amd64 and arm64 runners in parallel, smoke-tests
  each under the production hardening, pushes them by digest and merges both into one tag
  (`:sha-<short>`, `:main`; releases add `:vX.Y.Z` and `:latest` as before, without a rebuild).
  Self-hosters pull release tags.
- **Compose files**, each standalone instead of layered:
  - `compose.yaml`: self-hosting. Postgres 16 of its own (no published port), the migrate job,
    the bot. Needs only `DISCORD_TOKEN` and `POSTGRES_PASSWORD`.
  - `compose.dev.yaml`: development from the source tree (`pnpm dev`).
  - `deploy/coolify/compose.yaml`: the maintainer's production on the shared Postgres.
- **No drift:** the bot's hardening (S7) and health check exist in both deployable files; CI
  compares them.
- **Slash commands:** `src/register.ts` is bundled as `dist/register.js`, so self-hosters run
  `docker compose run --rm bot node dist/register.js` (manual, never on boot: rule 9). The app ID
  comes from the token, which removes `DISCORD_CLIENT_ID` from the configuration.

## Alternatives

- **Build from source only** (`build:` in the self-hosting compose, image stays private): no
  extra CI job and no public artefact to keep working. But every self-hoster waits for a build of
  ffmpeg, yt-dlp and the bundle. GitHub Actions is free for public repositories, native arm64
  runners included, so the extra job costs nothing but a few minutes per push to `main`.
- **Public, arm64 only:** no CI change, but useless on most x86 servers.
- **Keep the layered files** (`compose.yaml` as the shared base, profiles to drop the bundled
  Postgres on Coolify): one definition of the bot service, but depends_on on a profile-disabled
  service needs `required: false`, and the generated single file for Coolify comes back. Three
  readable standalone files plus a CI comparison are simpler.

## Consequences

- A public image is a promise: `:latest` and release tags must keep working for others, and
  breaking changes (environment variables, migrations) need a note in the release.
- Moving the Coolify compose file means changing the resource's compose path once
  (`/deploy/coolify/compose.yaml`).
- The dev stack has its own project name (`sleeper-agent-dev`); its Postgres volume keeps the old
  name, so existing dev data stays.
