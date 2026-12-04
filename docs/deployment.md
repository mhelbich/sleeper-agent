# Deployment

The maintainer's production runs on **Coolify** from prebuilt images, with
`deploy/coolify/compose.yaml`. Nothing is built on the server. (Self-hosting with the bundled
Postgres is `compose.yaml` at the repo root.)

|          |                                                                                         |
| -------- | --------------------------------------------------------------------------------------- |
| Image    | `ghcr.io/mhelbich/sleeper-agent`, multi-arch (amd64, arm64; the server is ARM)          |
| Postgres | The existing standalone Coolify Postgres 16, database + role `sleeper_agent` (ADR-0001) |
| Errors   | GlitchTip project via `SENTRY_DSN`; heartbeat monitor via `BOT_HEARTBEAT_URL`           |
| Services | `migrate` (one-shot), then `bot` (single replica, never more)                           |

## First-time setup

In this order; each step's details are in the sections below.

1. **Postgres:** create the role and database (Server-side one-time setup).
2. **GHCR:** check that the server can pull the image (same section).
3. **Coolify resource:** source the GitHub repo, build pack Docker Compose, compose file
   `/deploy/coolify/compose.yaml`.
4. **Before the first deploy**, in the resource's settings: Auto Deploy off, Predefined Network
   **on**, Consistent Container Names **on**. A new resource starts with the last two off, and
   without the network the stack can't reach Postgres.
5. **Environment variables** (table below), with `IMAGE_TAG=main` for the first deploy.
6. **Deploy** by hand and wait for the bot to turn healthy.
7. **GitHub:** the variable `COOLIFY_APP_UUID` (the part after `/application/` in the
   resource's URL), and the secrets `COOLIFY_URL` and `COOLIFY_TOKEN`, the latter a token of its own for
   this repo, with `deploy` + `write`.
8. **Slash commands:** register them globally once.
9. **First release:** `git tag v1.0.0 && git push origin v1.0.0`.

## Flow

Push to `main` → CI (`.github/workflows/ci.yml`):

1. `check` (amd64): typecheck, lint, format, unit tests, the compose files (valid, and the same
   hardening for self-hosting and Coolify), and the Docker `test` stage (all tests, including
   ffmpeg integration, against the image's ffmpeg).
2. `images` (amd64 and arm64, each on a native runner): builds the runtime image, smoke-tests it
   under prod's hardening (migrations against Postgres 16, ffmpeg, the davey addon, the timeline
   image), then pushes it by digest.
3. `merge`: one multi-arch `:sha-<short>` and `:main` over both.

Pushes to `main` never deploy (Coolify's Auto Deploy is **off**).

## Shipping a release

```bash
pnpm release-notes   # what the release notes will say: feat, fix and build(deps) commits since the last tag
git tag v1.0.1 && git push origin v1.0.1
```

Versions follow semver: the environment variables, `compose.yaml`, the slash commands and stored
data are the public interface, so breaking one of them is a major release. Commit messages are
conventional (`feat:`, `fix:`, …) because they become the release notes (`cliff.toml`).

1. `promote` tags the commit's `:sha-…` image as `:v1.0.0` and `:latest` (registry-side copy, no
   rebuild). Only commits that passed `main`'s CI can be released; if the tag is pushed together
   with `main`, it waits up to 20 minutes for the image.
2. `release` creates the GitHub release with notes generated from the commits since the last
   tag, unless a release for the tag already exists.
3. `deploy` runs `mhelbich/coolify-deploy-action` (v2, pinned by SHA): sets `IMAGE_TAG=v1.0.0` on the Coolify
   resource, triggers the deploy and waits for Coolify's result.

**Rollback:** re-run the `deploy` job of an older tag, or set `IMAGE_TAG` to an older tag in
Coolify and Redeploy. Migrations are not rolled back; old code runs against the new schema.

**Deploy `main` by hand:** set `IMAGE_TAG=main` in Coolify → Redeploy.

### GitHub settings the deploy job needs

- Repo **variable** `COOLIFY_APP_UUID` (the job is skipped until it exists).
- Repo **secrets** `COOLIFY_URL` (a secret so public logs don't show the admin URL: Actions
  print an action's inputs, masking only secrets) and `COOLIFY_TOKEN` (Coolify → Keys & Tokens →
  API Tokens; `deploy` + `write`).
- Environment `production`, limited to `v*` tags (Settings → Environments → Deployment branches
  and tags).
  The job first writes `IMAGE_TAG` on the resource, so a deploy-only token fails with
  `403 Missing required permissions: write`. The variable must already exist on the resource.
- Settings → Code security: Dependabot alerts and security updates on. `.github/dependabot.yml`
  adds weekly version updates, including the Dockerfile's base image digest (that's how ffmpeg
  gets updated).

## Coolify resource settings

**General**

- Build pack: Docker Compose, base dir `/`, compose file `/deploy/coolify/compose.yaml`.
- No domain: the bot serves nothing over HTTP.

**Advanced**

- Auto Deploy: **off** (deploys come from tags via CI).
- Connect To Predefined Network: **on**, otherwise the stack can't reach the standalone Postgres
  by hostname.
- Consistent Container Names: **on**. It also forces stop-then-start, which the bot needs: two
  instances on one token answer every command twice and fight over voice.

**Environment variables**

| Variable            | Value                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `IMAGE_TAG`         | Set by CI on each release (`v1.0.0`: with the `v`, like the git tag). `main` to deploy main by hand                                         |
| `DATABASE_URL`      | `postgres://sleeper_agent:<pw>@<postgres-uuid>:5432/sleeper_agent` (host: the Postgres resource's UUID, from its "Postgres URL (internal)") |
| `DISCORD_TOKEN`     | The prod app's bot token (dev has its own app; this token lives only here)                                                                  |
| `SENTRY_DSN`        | DSN of the sleeper-agent project on GlitchTip. Empty turns error tracking off                                                               |
| `BOT_HEARTBEAT_URL` | Check-in URL of the GlitchTip heartbeat monitor. Empty: no check-ins                                                                        |

The compose file passes only these; `DISCORD_DEV_GUILD_ID` and `VOICE_DEBUG` (prints voice
session secrets) never reach prod.

## Server-side one-time setup

**GHCR login.** Coolify pulls as the **`ubuntu`** user, with ubuntu's `~/.docker/config.json`. A
classic PAT with `read:packages` covers every package of the account, so an existing login for
another of the account's private images already works:

```bash
# as ubuntu, not root
docker manifest inspect ghcr.io/mhelbich/sleeper-agent:main > /dev/null && echo OK
```

**Postgres.** Once, as the `postgres` superuser (`deploy/coolify/create-database.sql` is the psql
version):

```sql
CREATE ROLE sleeper_agent LOGIN PASSWORD '…'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
  CONNECTION LIMIT 10;
CREATE DATABASE sleeper_agent OWNER sleeper_agent;
REVOKE ALL ON DATABASE sleeper_agent FROM PUBLIC;
```

Owning the database is enough for the migrations. Make sure scheduled backups are on for the
Postgres resource: it holds the sound files too.

**Rarity emojis.** In the Developer Portal, for **each** Discord app (dev and prod), Emojis tab:
upload the six PNGs from `assets/emojis/` under their file names (`rarity_common`,
`rarity_uncommon`, `rarity_rare`, `rarity_epic`, `rarity_legendary`, `rarity_mythic`). The SVGs
next to them are the source: `pnpm emojis` renders the PNGs again after a change. The bot looks them up by name once at boot, so restart it
after uploading. Missing ones fall back to coloured circles (log line `rarity.emojis` says how
many were found).

**GlitchTip.** A project for the DSN, and an Uptime Monitor of type **Heartbeat** (interval 60 s
plus some grace) linked to that project, so its alert rules fire. Its check-in URL goes into
`BOT_HEARTBEAT_URL`.

**Slash commands.** Not registered by the image. From a dev checkout, after the first deploy and
whenever a release adds or changes a command (global commands take up to an hour to appear):

```bash
read -rs PROD_DISCORD_TOKEN && export PROD_DISCORD_TOKEN   # paste the prod bot token
pnpm register:prod
```

The token comes only from the shell, never from `.env` (which holds the dev app), and the app is
whichever the token belongs to. It refuses a token of the app in `.env`, so it can't register the
dev app globally by mistake. It also removes any guild-scoped commands of the prod app in the
servers the bot is in: prod is only registered globally, so those are leftovers (an early
registration to the test server showed every command twice, the old copy with old options).

If the prod bot is also in the test server, its commands show up there next to the dev app's.

## Container hardening (S7)

`deploy/coolify/compose.yaml` and the self-hosting `compose.yaml` alike: read-only root
filesystem, `/tmp` as a 64 MB tmpfs (imports and the health file), all capabilities dropped,
`no-new-privileges`, 512 MB memory, 256 processes, tini as init. CI checks that both files agree,
and its smoke test runs the image under the same flags.

## Troubleshooting

Coolify's deploy log shows only Compose's side ("service migrate didn't complete
successfully"), not the container's own output. The actual error is in `docker logs <service>-<uuid>`
on the server, as ubuntu; with Consistent Container Names the container names are fixed.

| Symptom                                          | Cause                                                                     | Fix                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Deploy log: `Error response from daemon: denied` | `ubuntu` isn't logged in to GHCR, or the PAT lacks `read:packages`        | `docker login ghcr.io` as ubuntu                               |
| `no matching manifest for linux/arm64`           | Image built for amd64                                                     | Images must come from the `images` job (arm64 runner)          |
| `migrate` exits non-zero, nothing starts         | DB unreachable (Predefined Network off, wrong host) or a failed migration | `docker logs migrate-<uuid>`                                   |
| Bot unhealthy in Coolify, no heartbeat alerts    | Gateway not ready (bad token, Discord outage)                             | `docker logs bot-<uuid>`; GlitchTip alerts when check-ins stop |
| Links: "YouTube refused the download"            | YouTube blocks the server's IP ("confirm you're not a bot")               | Upload files instead; see ADR-0005 for the options             |
| Links: `import.egress.refused` in the bot log    | yt-dlp tried a host not on the allowlist (YouTube moved something)        | Check the targets; extend `YOUTUBE_HOSTS` if it's Google's     |
| Every command answered twice                     | A local dev bot runs on the prod token                                    | Stop the dev stack; put the dev app's token in `.env`          |
