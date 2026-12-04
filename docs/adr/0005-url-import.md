# ADR-0005: URL import from YouTube and myinstants, behind an egress guard

**Status:** Accepted
**Date:** 2026-11-05

## Context

Besides uploading a file, people want to paste a link: a YouTube video or a myinstants.com
sound. Fetching a URL a user chose is the S9 risk in `docs/security.md`: without guards it reaches
other containers on the Coolify network, the host, or a metadata endpoint. Spike 1 (yt-dlp
inside the base image, on the Coolify server) showed both sites work from the server's IP:
YouTube metadata and audio downloaded, and myinstants served its page and the MP3.

## Decision

- **Two sites, by name.** `parseSoundUrl` (core) reduces a link to the site plus a YouTube video
  ID or a myinstants slug, checked against strict patterns. The bot builds the URL it fetches
  from that ID; nothing else from the pasted link reaches a request.
- **myinstants without yt-dlp.** Fetch the sound page, take its `og:audio` meta tag (the page's
  own sound; other `/media/sounds/` links on it are related sounds), require it to be
  `https://www.myinstants.com/media/sounds/…`, and download that MP3 with the upload cap.
- **YouTube through yt-dlp**, pinned with hashes in `docker/requirements.txt` (with
  `yt-dlp-ejs`; Node from the image solves YouTube's JS challenges). Only the `youtube`
  extractor, no config/plugins/cache, no playlists, no live streams, videos up to 10 min, the
  plain-HTTPS M4A audio format (one request, a container the sniffer knows), a file-size cap and
  a 90 s timeout. The form's start/end (or the link's `t=`) are applied by our ffmpeg import as
  for uploads.
- **One egress guard for both** (`src/audio/egress.ts`): HTTPS only, an allowlist of domains
  per site, and every address the name resolves to must be public (private, loopback,
  link-local, CGNAT, multicast, reserved, and IPv6 forms that embed IPv4 are refused). The check
  runs at connect time on the address actually used, so DNS rebinding doesn't get past it.
  - Node's requests (myinstants) use it as their DNS `lookup`.
  - yt-dlp gets `--proxy` to a one-use CONNECT proxy on 127.0.0.1 inside the bot, which applies
    the same checks per tunnel, allows only port 443, refuses plain-HTTP proxying, and cuts off
    after a byte budget. Refused targets are logged (`import.egress.refused`).
- URL imports go through the same import queue, cooldown and ffmpeg pipeline as uploads; the
  input cap is 12 MB instead of 5 MB (10 min of M4A audio).

## Options considered

- **yt-dlp for everything, generic extractor included:** one code path, but the generic
  extractor fetches whatever it's given, which is exactly S9.
- **yt-dlp for myinstants too:** it has no myinstants extractor, so this means the generic one.
- **Network-level isolation** (a separate container or network for downloads, egress firewall
  rules): stronger, but needs Coolify/Docker networking changes for one feature, and the bot
  must still reach Postgres on the same network. The in-process guard keeps it in code and
  testable.
- **Checking the URL's host only, without the connect-time address check:** misses DNS
  rebinding and names that point inside.
- **`--download-sections` to fetch only the needed part of a video:** less data, but yt-dlp
  hands those downloads to ffmpeg, which would fetch from the network outside our proxy and our
  S1 rule (ffmpeg reads local files only).

## Consequences

- The image gains Python and yt-dlp (about 70 MB). yt-dlp breaks whenever YouTube changes:
  Dependabot (pip) proposes updates without a cooldown, and the Docker test stage checks the
  flags we rely on still exist. Real downloads are on the manual checklist, not in CI.
- YouTube may start blocking the server's datacenter IP at any time ("Sign in to confirm
  you're not a bot"). The bot then says so and suggests uploading the file; the remedies
  (logged-in cookies, a residential proxy) are a separate decision.
- A new site means a new parser branch, an allowlist entry and a downloader: adding one is
  deliberate, never a side effect of yt-dlp's extractor list.
