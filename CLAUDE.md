# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**sleeper-agent** is a Discord voice bot: it sits silently in a voice channel and occasionally plays
a meme sound from the server's own library, like the YouTube "10 hours of silence occasionally
broken by …" videos. One discord.js process plus Postgres; no web UI.

- `docs/design.md`: how the bot behaves and why. `docs/security.md`: the risks **S1–S11**
  (referenced in code comments). `docs/roadmap.md`: ideas, dropped ideas, known limitations.
  Decisions: `docs/adr/`. The maintainer's production and releases: `docs/deployment.md`.
- Before building something from the roadmap, read what design.md and security.md say about the
  parts it touches: some come with requirements (the S1–S11 table).
- Repo `github.com/mhelbich/sleeper-agent`, image `ghcr.io/mhelbich/sleeper-agent` (multi-arch:
  amd64, arm64). Compose files: `compose.yaml` self-hosting (bundled Postgres), `compose.dev.yaml`
  development, `deploy/coolify/compose.yaml` the maintainer's production (shared Postgres).

## Commands

Node ≥ 24.15, pnpm 12 (pinned via `packageManager`). First run: `cp .env.example .env` and set
`DISCORD_TOKEN` (of the **dev** Discord app, see rule 8) and `DISCORD_DEV_GUILD_ID` (everything
else is optional in dev).

```bash
pnpm dev                 # dev stack in Docker: postgres, migrate (one-shot), bot (tsx watch)
POSTGRES_PORT=5433 pnpm dev   # when 5432 is taken on the host
pnpm dev:down && pnpm dev:build   # after adding a dependency (see Gotchas), then pnpm dev
pnpm register            # dev app's slash commands (to DISCORD_DEV_GUILD_ID if set, else global)
PROD_DISCORD_TOKEN=… pnpm register:prod   # prod app, globally (token from the shell, never .env)

pnpm typecheck
pnpm lint
pnpm exec prettier --check .   # pnpm format writes
pnpm build               # tsdown bundle → dist/index.js + dist/migrate.js (the image's entry points)
pnpm test                # unit tests: pure logic + PGlite database tests, runs on the host
pnpm exec vitest run --project unit src/core/session.test.ts -t "pauses when"   # one test
pnpm test:integration    # ALL tests inside the Docker `test` stage, incl. ffmpeg (*.int.test.ts)

pnpm db:generate         # drizzle-kit: migration from src/db/schema.ts changes → drizzle/
pnpm db:migrate          # apply in the dev stack
```

Commit messages are conventional (`feat:`, `fix:`, `docs:`, …): `feat`, `fix` and `build(deps)`
become the release notes (`cliff.toml`, `pnpm release-notes` previews them), so write their
subjects for people running the bot.

CI (`.github/workflows/ci.yml`) runs all checks plus the Docker test stage, then builds and
smoke-tests the image on native amd64 and arm64 runners and merges both into one multi-arch tag.
A `v*` tag promotes, creates the GitHub release and deploys; pushes to `main` never deploy. `compose.yaml` and
`deploy/coolify/compose.yaml` must keep the same hardening and health check (CI compares them).

## Architecture

**Functional core, imperative shell.** Almost all behaviour lives in `src/core/` as pure code:

- `session.ts`: the session state machine. `reduce(state, event)` returns the next state plus a
  list of **effects** (`play`, `schedulePlay`, `scheduleGrace`, `join`, `leave`, `updateMessage`,
  `persist`, …). Events carry `now`; randomness is injected (`Deps.random`). Covers presence
  (pause when empty, leave after a grace period), moves, kicks, connection loss, settings changes,
  suspend on shutdown and restore on boot (crash recovery counts listening time only up to the
  row's last write, `lastSeenAt`).
- `scheduler.ts`: gaps between sounds, a shifted truncated exponential (ADR-0003).
- `view.ts` / `summary.ts`: what the session message says, as plain data.
- `timeline.ts`: the summary's timeline image as data (lanes, plays, gaps), from the log.
- `input.ts`: parsing what people type into forms.

`src/session/manager.ts` is the shell: one `LiveSession` per guild, events serialized per guild
through a promise chain, effects executed in order (timers, `@discordjs/voice` playback, editing
the session message, `saveSession`). It also turns Discord happenings (voiceStateUpdate,
channelDelete, guildDelete, ClientReady, SIGTERM) into core events. Rules belong in the core,
not here.
Effect order is meaningful: the core emits `updateMessage` before `persist`, because posting the
message is what sets `messageId`, which the following `persist` stores. Keep that order.
`manager.test.ts` runs the shell against fakes (a mocked `@discordjs/voice`, a stub client) and
PGlite: cleanup, restore and Discord-error handling get a test there, rules get theirs in the core.

Other parts:

- `src/db/`: Drizzle schema + repositories. Functions take `Db` (any Drizzle Postgres
  database), so the bot uses postgres-js and tests use PGlite (`test-db.ts`). Sound audio is
  stored in Postgres as `bytea` (ADR-0001).
- `src/audio/`: upload → Ogg Opus import pipeline (`import.ts`), the format sniffer, the global
  import queue, the Discord-CDN-only downloader, URL import (`url-import.ts`: YouTube via yt-dlp,
  myinstants) and its egress guard (`egress.ts`). Playback sends stored Ogg Opus as-is
  (`StreamType.OggOpus`); ffmpeg runs only on import.
- `src/commands/`, `src/components/`: slash commands and component handlers, in **static**
  registries (`index.ts`): the runtime image is one bundled file, nothing is discovered from disk.
  Buttons, selects and modals are routed by customId `prefix:arg:…` (`discord/custom-id.ts`) and
  are stateless, so they survive restarts. Never use component collectors.
- `src/timeline/`: draws the summary's timeline (`svg.ts`) and rasterises it with resvg-wasm
  (`png.ts`, ADR-0007). Only the ended summary gets it; a failed render costs only the image.
- `src/app.ts`: the long-lived services (db, import queue, session manager), wired in `index.ts`.
- `src/health.ts`: one 60 s timer → `/tmp/healthy` (Docker health check) + GlitchTip heartbeat
  (ADR-0004). `src/scrub.ts`: secrets stripped from every Sentry event (S6).

## Rules

These encode decisions that were argued through (see `docs/design.md` and the ADRs). If one seems
wrong, raise it rather than working around it.
When a change deviates from `docs/design.md`, `docs/security.md` or an ADR, update that doc in the
same change (a known limitation goes into `docs/roadmap.md`); a new
decision with real alternatives gets a new ADR (`docs/adr/NNNN-*.md`, same format).

1. **Keep `src/core/` pure**: no discord.js, no `Date.now()`, no `Math.random()`. New behaviour
   is a new event/effect plus tests in the core; the manager only executes.
2. **customId args and form values are untrusted (S3).** Every query is scoped by
   `interaction.guildId`, never by an ID from a customId; sound IDs go through `isUuid`.
3. **Nothing pings (S2).** The client sets `allowedMentions: { parse: [] }`; sound names are
   user text and are `escapeMarkdown`-ed wherever they're rendered.
4. **ffmpeg never auto-detects (S1).** The container is sniffed from the file's bytes and forced
   with `-f`, with `-protocol_whitelist file`; only bounded input windows are decoded.
5. **Lists never select the `audio` column**; a session loads its sounds' audio once on start.
6. **Persisted shapes are data.** `SessionSettings`, `plays` and `LogEntry` are stored as JSON in
   open sessions that are restored after a deploy: only add optional fields, keep old entry types
   readable.
7. **Discord's 4000-character limit** for a Components V2 message's text: the live card caps its
   lists at 5 names; `view.test.ts` has a worst-case size test that must keep passing.
8. **The bot is a singleton per Discord app.** Dev and prod are separate apps: `.env` holds the dev
   app's token. Never run the dev stack on the prod token (every command would be answered twice,
   both fight over voice).
9. **Never register slash commands on boot** (`pnpm register` is manual). **Migrations run only**
   from the `migrate` compose service, never from the bot's entrypoint.
10. **ffmpeg's minor version is the base image digest** (Alpine release, plus `ffmpeg~8.1` in
    `docker/Dockerfile`, shared by dev, test and runtime stages; Alpine's patch releases come in
    at build time). ffmpeg-dependent tests are `*.int.test.ts` and run only in the Docker test
    stage, never against a host ffmpeg.
11. **URL import fetches only through `src/audio/egress.ts` (S9, ADR-0005).** A pasted link is
    reduced to a site plus an ID (`parseSoundUrl`); the bot builds the URL itself. Node requests
    use `fetchGuarded`, yt-dlp runs with `--proxy` to `startEgressProxy`. A new site is a new
    parser branch plus an allowlist entry, never yt-dlp's generic extractor.

## Gotchas

- `devOnly: true` on a command registers it only to `DISCORD_DEV_GUILD_ID` and refuses it
  elsewhere (`/trigger`). Global registration (`DISCORD_DEV_GUILD_ID=` empty) skips them.
- Gateway intents are only `Guilds` and `GuildVoiceStates`, neither privileged. A feature that
  needs a privileged intent (members, message content) means enabling it on the Discord app first.
- **Adding a dependency doesn't reach the running dev container**: the anonymous `node_modules`
  volume outlives a rebuild, hence `dev:down` before `dev:build` (see Commands).
- The dev bot runs `tsx watch`: editing any file it imports restarts it (sessions suspend and
  restore, voice rejoins). Files nothing imports yet don't trigger a restart.
- Dev uses its own Postgres from `compose.dev.yaml`; `DATABASE_URL` in `.env` is prod-only.
- PGlite runs Postgres 18 while prod runs 16; CI's smoke test runs the migrations against a real
  Postgres 16.
- `@snazzah/davey` (DAVE voice encryption) is a native addon: excluded from the bundle
  (`tsdown.config.ts`) and copied into the image separately. `@resvg/resvg-wasm` likewise (its
  `.wasm` is resolved as a module file). The timeline's fonts live in `assets/fonts/` and are
  resolved against the working directory; the runtime image copies `assets/`.
- Prod containers have a **read-only root filesystem**; only `/tmp` (tmpfs, 64 MB) is writable.
- `VOICE_DEBUG` logs voice session secrets: dev only, never in prod.
- Use `Events.ClientReady`, not the deprecated `"ready"` string.
- Rarity icons are the app's own emojis (`rarity_<tier>`), fetched by name once at boot: restart
  the bot after uploading them. Dev and prod apps each need their own upload. The images are
  `assets/emojis/*.png`, rendered from the SVGs there with `pnpm emojis` (committed, not built).
- Prettier can move an `eslint-disable-next-line` comment away from the line it targets when it
  reflows a chained call; re-check lint after formatting.
