# sleeper-agent

A Discord voice bot that sits silently in a voice channel and, every now and then, plays a meme
sound from your server's own library. Like those _"10 hours of silence occasionally broken by
Vine Boom"_ videos, but live, in your channel, with your friends never knowing when it comes.

- **Your server's sound library:** up to 25 sounds, added from audio files or YouTube and
  myinstants.com links. Silence is trimmed and loudness normalised on import.
- **Unpredictable gaps:** you set the range (say 2–45 minutes); short gaps are common, long
  silences rare.
- **Rarity tiers** from Common to Mythic: rarer sounds play less often, and the session card
  takes the colour of the rarest drop so far.
- **It pauses when nobody's listening**, leaves after five minutes alone, and survives restarts.
- **A summary when it ends:** _"3h 12m of silence occasionally broken by Vine Boom"_, with play
  counts and a timeline of when each sound played.

Nothing ships with the bot: the sounds are whatever your server's members add.

## Commands

| Command                     | Who                             | What                                                        |
| --------------------------- | ------------------------------- | ----------------------------------------------------------- |
| `/activate`                 | Anyone in a voice channel       | Start a session: pick sounds and the gap range              |
| `/deactivate`               | Anyone in the session's channel | End it (the card's button does the same)                    |
| `/sounds add file` / `link` | Managers                        | Add a sound from a file or a link, with optional trimming   |
| `/sounds list`              | Anyone                          | Browse and preview; managers edit and delete from here      |
| `/settings`                 | Manage Server                   | Manager role and the longest sound an import keeps (1–15 s) |

Managers are members with Manage Server, or with the manager role set in `/settings`. More in
[`docs/design.md`](docs/design.md).

## Self-hosting

You need a machine with Docker and Compose v2 (amd64 or arm64; the bot takes up to 512 MB of
memory) and a Discord application of your own.

**1. Create the Discord app.** In the [Developer Portal](https://discord.com/developers/applications):
create an application; under **Bot**, reset and copy the token. No privileged intents are
needed. Invite it to your server with the scopes `bot` and `applications.commands` and the
permissions **View Channels, Send Messages, Attach Files, Connect** and **Speak**.

**2. Configure and start.** You need `compose.yaml` and `.env.example` from this repository:

```bash
cp .env.example .env    # set DISCORD_TOKEN and POSTGRES_PASSWORD
docker compose up -d
```

This starts Postgres, runs the database migrations and starts the bot.

**3. Register the slash commands**, once and after updates that change them:

```bash
docker compose run --rm bot node dist/register.js
```

New commands can take a while to show up in Discord.

**4. Optional: rarity icons.** Upload the six PNGs from [`assets/emojis/`](assets/emojis/) in the
Developer Portal under **Emojis**, keeping their names (`rarity_common` … `rarity_mythic`), then
restart the bot (`docker compose restart bot`). Without them it uses coloured circles.

### Configuration

| Variable            | Required | What                                                                       |
| ------------------- | -------- | -------------------------------------------------------------------------- |
| `DISCORD_TOKEN`     | yes      | The bot token                                                              |
| `POSTGRES_PASSWORD` | yes      | Password of the bundled Postgres; letters and digits only                  |
| `IMAGE_TAG`         | no       | Image version: a release such as `v0.4.0`, or `latest` (default)           |
| `SENTRY_DSN`        | no       | Error reporting to any Sentry-compatible service (Sentry, GlitchTip)       |
| `BOT_HEARTBEAT_URL` | no       | Gets a POST every minute while the bot is connected, for an uptime monitor |

### Updating and backups

```bash
docker compose pull && docker compose up -d     # migrations run before the bot starts
```

The sounds live in the database, so back up the `db-data` volume, for example with
`docker compose exec postgres pg_dump -U sleeper_agent sleeper_agent > backup.sql`.

**One bot per token:** never run two copies on the same Discord app. Both would answer every
command and fight over voice.

**YouTube links** may fail from some hosting providers, whose IP ranges YouTube blocks. Uploading
the file always works.

## Development

Prerequisites: Node.js ≥ 24.15, pnpm 12 (pinned in `package.json`), Docker, and a **separate**
Discord app for development with a test server.

```bash
pnpm install
cp .env.example .env   # set DISCORD_TOKEN (the dev app's) and DISCORD_DEV_GUILD_ID (your test server)
pnpm register          # register the commands to the test server
pnpm dev               # Postgres, migrations, then the bot with tsx watch
```

| Command                       | Purpose                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| `pnpm dev` / `pnpm dev:down`  | Start / stop the dev stack in Docker                                    |
| `pnpm dev:build`              | Rebuild the dev image (after adding a dependency, run `dev:down` first) |
| `pnpm typecheck`, `pnpm lint` | Type check, ESLint                                                      |
| `pnpm format`                 | Prettier                                                                |
| `pnpm test`                   | Unit tests (core logic, the session shell against fakes, PGlite)        |
| `pnpm test:integration`       | All tests inside the Docker `test` stage, including ffmpeg              |
| `pnpm build`                  | Bundle to `dist/` (the image's entry points)                            |
| `pnpm db:generate`            | A migration from `src/db/schema.ts` changes                             |
| `pnpm emojis`                 | Render `assets/emojis/*.svg` to the PNGs                                |

The architecture in short: almost all behaviour is pure code in `src/core/` (the session state
machine, the scheduler, the views), and `src/session/manager.ts` carries out its effects with
discord.js, voice and Postgres. [`CLAUDE.md`](CLAUDE.md) has the project's rules and gotchas
(written for AI coding agents, useful for humans too).

## Docs

- [`docs/design.md`](docs/design.md): how the bot behaves and why
- [`docs/security.md`](docs/security.md): threat model and mitigations (S1–S11), reporting
- [`docs/roadmap.md`](docs/roadmap.md): ideas, dropped ideas, known limitations
- [`docs/adr/`](docs/adr/): architecture decisions
- [`docs/deployment.md`](docs/deployment.md): the maintainer's production setup and releases

## License

[AGPL-3.0-or-later](LICENSE). If you run a modified version for others, you have to offer them
its source. The fonts in `assets/fonts/` are under the SIL Open Font License (their own license
files are next to them).
