# Security

The threat model and what the code does about it. Code comments refer to the risks by number
(S1–S11). Found something? See "Reporting" at the end.

## Ways in

- Slash commands, forms and buttons, used by people signed in to Discord. A modified client can
  send any value in them.
- Uploaded audio files.
- Links to YouTube and myinstants.com (URL import).

## What needs protecting

- The bot token and the database login.
- The host and its internal network.
- Each server's sound library.
- The people in the voice channel: from pings, and from their ears.

## Risks

| #   | Risk                                                                                                                                                                               | Severity   | What the code does                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | **ffmpeg reading files it shouldn't.** Some media formats are playlists (HLS, `concat`) that make ffmpeg fetch other files or URLs; ffmpeg's demuxers have also had security bugs. | High       | The container is sniffed from the file's bytes and only plain audio is accepted (Ogg/Opus, MP3, M4A/AAC, WAV, FLAC). ffmpeg gets it forced with `-f` and `-protocol_whitelist file`, decodes at most a 60 s window (resampled to 48 kHz stereo first, so memory stays bounded), and runs with a timeout, as a non-root user, in a container with memory limits. |
| S2  | **Sound names pinging everyone.** Names are user text and appear on the session card and the summary.                                                                              | Medium     | The client sets `allowedMentions: { parse: [] }` for every message; names are Markdown-escaped wherever they're rendered.                                                                                                                                                                                                                                       |
| S3  | **Acting on another server's data.** Button and form IDs carry sound IDs.                                                                                                          | Medium     | customId values and form input are untrusted: every query is scoped by the server ID of the interaction, never one from a customId, and sound IDs must be UUIDs.                                                                                                                                                                                                |
| S4  | **Imports overloading the bot.** Large files, endless queuing.                                                                                                                     | Medium     | Uploads: the size Discord reports is checked before downloading (5 MB cap), and a download that grows past it is stopped. Links have their own caps (ADR-0005). One import at a time across the bot, a queue of five, a cooldown per user. Storage is bounded by 25 sounds × 15 s per server.                                                                   |
| S5  | **Painfully loud sounds** and offensive content.                                                                                                                                   | Low–Medium | Loudness is normalised on import (EBU R128, true-peak limited). The library shows who uploaded each sound; managers can delete.                                                                                                                                                                                                                                 |
| S6  | **Secrets leaking** into error reports or helper processes.                                                                                                                        | Medium     | Every Sentry event and breadcrumb is scrubbed (`src/scrub.ts`): bot and interaction tokens, signed attachment links, database credentials, and the exact values of the secret variables. ffmpeg, ffprobe and yt-dlp run without the bot's environment. Secrets live only in the deployment's environment; `.env` is gitignored.                                 |
| S7  | **Container privileges.**                                                                                                                                                          | Low        | Non-root user, read-only root filesystem with a 64 MB `/tmp`, all capabilities dropped, `no-new-privileges`, memory and process limits, tini as init. The database role isn't a superuser on a shared Postgres; the self-hosting compose file gives the bot a Postgres instance of its own, with no published port.                                             |
| S8  | **Anyone pressing Deactivate** on the public session card.                                                                                                                         | Low        | Only people in the session's voice channel (or managers) can end or edit it.                                                                                                                                                                                                                                                                                    |
| S9  | **URL import reaching internal services.** yt-dlp's generic extractor fetches any URL, including `localhost`, other containers or a cloud metadata endpoint.                       | High       | ADR-0005: a link is reduced to a site and an ID and the bot builds the URL itself; an allowlist of hosts; no generic extractor; every connection's address is checked at connect time (private, loopback, link-local and IPv6-embedded IPv4 refused), redirects included; yt-dlp only reaches the network through a guarded CONNECT proxy.                      |
| S10 | **Third-party code** (yt-dlp, ffmpeg, npm packages, GitHub Actions).                                                                                                               | Low        | Lockfile; yt-dlp pinned with hashes; the base image pinned by digest; actions pinned by SHA. Dependabot proposes updates (npm after a 7-day cooldown, security fixes right away).                                                                                                                                                                               |
| S11 | **Personal data:** uploader IDs and session logs.                                                                                                                                  | Low        | Everything of a server is deleted when the bot is removed from it. No message content is read (no privileged intents). Known gap: a removal while the bot is offline isn't noticed (see the roadmap).                                                                                                                                                           |

**Not checked:** whether Discord refuses button IDs that weren't on the original message. S3
assumes it doesn't.

## Tests

- S1: unsupported and corrupt inputs are refused (`sniff.test.ts`, `import.int.test.ts`).
- S3: database queries never touch another server's sounds, whatever ID they get (`db.test.ts`);
  custom IDs decode garbage without throwing (`custom-id.test.ts`).
- S6: `scrub.test.ts`.
- S11: deleting a server's data removes all of it and nothing of other servers (`db.test.ts`).
- S9: `egress.test.ts`: private and loopback addresses, link-local, IPv6 including IPv4-mapped
  forms, names resolving inside, and the proxy refusing other hosts, ports, IP literals and plain
  HTTP. Link parsing: `input.test.ts`.

## Reporting

Please report security problems privately through GitHub's **Report a vulnerability** (the
repository's Security tab), not in a public issue.
