# ADR-0002: Stack and repo shape

**Status:** Accepted
**Date:** 2026-11-05

## Context

A single Discord bot with voice, no web UI in v0, deployed to an existing Coolify server.

## Decision

- **One package**, not a monorepo: without a web app there is nothing to share. Converting
  later is cheap.
- Node 24, pnpm, TypeScript, discord.js 14, `@discordjs/voice` with `@snazzah/davey` (DAVE),
  tsdown bundling to a single file, vitest, Drizzle (ADR-0001), the Sentry SDK pointed at
  GlitchTip.
- **No Redis or job queue, no web framework, no auth library.** Session timers are short and
  random; after a restart a new delay is drawn, so nothing needs a durable queue.
- **Docker image on `node:24-alpine`, pinned by digest**, with Alpine's ffmpeg. Alpine rather
  than Debian because davey's musl build is already proven there in production, and Alpine 3.24
  ships a newer ffmpeg (8.1.x) than Debian. The digest fixes the Alpine release and so ffmpeg's
  minor version (also pinned as `ffmpeg~8.1`); Alpine's patch releases come in at build time.
  Dev, test and runtime stages share that base.
- Playback sends stored Ogg Opus as-is (`StreamType.OggOpus`): ffmpeg only runs on import.
- Prebuilt images from GitHub Actions to GHCR (multi-arch since ADR-0008); Coolify pulls them. One bot replica,
  stop-then-start deploys. Slash commands registered by a separate script, never on boot.
- **Two Discord applications**, dev and prod, so a local run never shares prod's token
  (originally one, with "stop prod before a local run"; see `docs/design.md`, "Operations").

## Consequences

- One process to run and reason about; in-memory state is lost on restart, so sessions are
  persisted and restored explicitly (see `docs/design.md`, "Restart behaviour").
- davey is the only dependency outside the bundle (native add-on, copied into the image).
- A dashboard later means revisiting this (Nuxt, auth, a second deployable).
