# Design

How sleeper-agent behaves and why. The code is the reference for details; this is the map.
Decisions with real alternatives are in [`adr/`](adr/), risks in [`security.md`](security.md),
what's not built (yet) in [`roadmap.md`](roadmap.md).

The idea: the YouTube "10 hours of silence occasionally broken by [meme sound]" videos, as a
Discord bot. It sits in a voice channel, stays silent, and now and then plays a sound from the
server's own library.

## Sound library

- **One library per server**, built by its members. Nothing ships with the bot: users supply the
  content.
- At most **25 sounds per server**, one Discord select menu's worth. Names are unique per server,
  ignoring case.
- Each sound is at most **10 s** by default; `/settings` allows 1–15 s per server. The limit
  applies to imports from then on: lowering it never re-cuts what's in the library.
- Each sound has a **rarity tier** (below).

### Adding sounds

`/sounds add file` (an upload) or `/sounds add link` (YouTube or myinstants.com), with a name, an
optional rarity and an optional start/end trim. Both go through the same import:

```
attachment (Discord CDN) ─┐
                          ├─► download ─► ffmpeg: trim leading/trailing silence,
link ─► yt-dlp / fetch ───┘               normalise loudness, cut to the max
                                          length, encode Ogg Opus ─► store
```

- **ffmpeg runs only on import.** Playback sends the stored Ogg Opus to Discord as-is.
- Imports run **one at a time** across the bot, with a waiting queue of five ("busy, try again
  shortly" when full) and a cooldown per user. The reply attaches the result, so it can be
  previewed inline.
- Audio is stored in Postgres (ADR-0001). Lists never load it; a session loads its sounds' audio
  once when it starts (at most 25 × ~120 KB).
- **Links** are reduced to a site and an ID before anything is fetched, and only reach the
  network through the egress guard (ADR-0005, S9). Some hosts' IP ranges are blocked by YouTube;
  the bot then says so and suggests uploading the file.

### Browsing

`/sounds list` posts an overview (every sound with its length, tier and uploader, and a line with
the tiers' shares of plays) with a select menu. The tier pickers in `/sounds add` and the Edit form
show the shares too ("Rare (12 %)"). The overview stays under Discord's 4000 characters even with
25 long, fully escaped names (`ui.test.ts`). Picking a sound turns the message into a detail view: ▶ Preview (a private audio reply),
✏ Edit (name and rarity, managers), 🗑 Delete (managers), ← Back. One select instead of buttons per
sound keeps the message under 10 components and never needs paging.

## Sessions

- **`/activate`** opens a form with the sounds (multi-select) and the gap range (min and max,
  each between 1 min and 6 h), prefilled from the server's last session. One sound gives the
  "authentic" video; several give a mix.
- **One session per server** (a bot can only be in one voice channel per server). `/activate` in
  another channel while one runs is refused with a private **Move here** button for the person
  who asked; in the same channel it opens the edit form.
- **Gaps** between sounds: at least `min`, plus a random extra that's usually short and rarely
  long, never past `max` (a truncated exponential, ADR-0003). It never says when the next sound
  comes.
- **Which sound:** weighted by rarity. Each tier above Common has a fixed share of plays
  (Uncommon 25 %, Rare 12 %, Epic 5 %, Legendary 2 %, Mythic 1 %); the lowest tier present in
  the session fills the rest (ADR-0006).
- **Presence:** with no humans left in the channel the session pauses right away (no plays, the
  clock stops). Someone joining within **5 minutes** resumes it with a new gap; otherwise the bot
  leaves and posts the summary.
- **Editing live:** the card's Edit button (or `/activate` in the session's channel) opens the
  same form with the current settings. New sounds affect the next pick, a new range draws a new
  gap. A save without changes is ignored. Two people editing at once: the form carries the
  settings version it was opened on, and a save based on an older one is refused with the current
  settings and an "Edit again" button, so nothing is overwritten silently.
- **Deleting a sound** removes it from a running session right away (a delete is often
  moderation). Deleting a session's last sound ends it.
- **`/deactivate`** or the card's button ends it.

### The session card

One message in the voice channel's text chat, edited in place (never reposted; if someone deletes
it, the next update posts a new one):

- the channel, "running since" as a Discord timestamp (it counts up without edits), the sounds and
  how often each played (lists capped at 5 names, so the card stays under Discord's 4000
  characters);
- **Edit** and **Deactivate** buttons;
- while paused: when the bot will leave unless someone joins;
- rarity icons once anything above Common is in the session, and the card's colour is the rarest
  tier played so far (grey while dormant).

Icons are the app's own emojis `rarity_<tier>` (`assets/emojis/`), looked up by name at boot;
without them the bot uses coloured circles.

### The summary

When the session ends, the card turns into the summary:

- a title like the videos: _"3h 12m of silence occasionally broken by Vine Boom"_. The duration
  counts only time someone was listening; pauses and restart downtime are left out.
- how often each sound played, and a "Rarest drop" line if something above Common played;
- a **timeline image** (ADR-0007): one lane per sound, a dot per play in the tier colour it had,
  hatched bands where nobody listened. No image when nothing played, when rendering fails, or
  when the bot may not attach files.

## Permissions

- **Anyone:** `/activate`, `/sounds list`, previews.
- **Anyone in the session's voice channel** (or a manager): ending and editing the session.
- **Managers:** adding, editing and deleting sounds; ending any session.
- **Manage Server only:** `/settings` (hidden from everyone else), including the manager role,
  since anyone holding that role could otherwise point it at a broader one.
- A **manager** has Manage Server, or the server's manager role if one is set (`/settings`).
  Manager commands aren't hidden from others: a member with the role but without Manage Server
  would never see them. Non-managers get a short private "Only managers can do that".
- The bot needs **View Channel, Connect and Speak** in the voice channel and **Send Messages** in
  its text chat (`/activate` names what's missing), plus **Attach Files** for the timeline image.
  Stage channels and the AFK channel are refused.

## Restart behaviour

Each session is persisted: server, channel, card message, settings, start and listening time,
and a log of plays, pauses, moves and changes (the same log the summary and timeline use).

- **Clean shutdown** (a deploy): sessions are suspended (the card says "Restarting…") and
  rejoined on boot with a fresh gap; the stats carry on and the downtime doesn't count.
- **Crash:** listening time counts only up to the session's last write.
- On boot, a session whose channel is empty or gone is closed with its summary. A server that's
  unavailable (Discord outage) is restored once it's back.

## Voice connection handling

- **Network drop:** wait up to 5 s for the connection to recover by itself, then try to rejoin
  a few times with backoff; if that fails the session ends ("connection lost").
- **Moved by a moderator:** the session follows the bot; the move is logged and presence rules
  apply in the new channel.
- **Disconnected by a moderator:** the session ends with its summary, without reconnecting.
  Someone wanted it gone.

## Operations

- One bot process per Discord app (two copies on one token answer every command twice and fight
  over voice); deploys stop the old one first, and SIGTERM suspends the sessions.
- Slash commands are registered by a separate script, never on boot. Migrations run in a one-shot
  `migrate` service before the bot starts.
- Health (ADR-0004): one 60 s timer touches `/tmp/healthy` (Docker health check) and POSTs to an
  optional heartbeat URL, only while connected to Discord. Errors go to any Sentry-compatible
  service (optional), scrubbed of secrets (S6).
- Logs: one JSON line per notable event (session start/end, play, import).

## Code shape

**Functional core, imperative shell.** Almost all rules live in `src/core/` as pure code: the
session state machine takes events (with the time) and returns the next state plus effects
(play, timers, card update, persist, join/leave); randomness is injected. `src/session/manager.ts`
carries the effects out with discord.js, `@discordjs/voice` and the database. Buttons and forms
are routed by customId and keep no state in memory, so they survive restarts. `CLAUDE.md` has
the project rules and gotchas.

## Testing

| What                                | How                                                                              |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| Core (session, scheduler, views, …) | Unit tests with a seeded random source; the scheduler also by property           |
| Session shell (`manager.ts`)        | Against a fake client and fake `@discordjs/voice`, with PGlite                   |
| Database and migrations             | PGlite (Postgres in WebAssembly), in-process                                     |
| Import pipeline                     | Real ffmpeg with generated fixtures, only in the Docker `test` stage             |
| The image                           | CI smoke test per architecture: migrations on Postgres 16, ffmpeg, davey, render |
| Voice and Discord itself            | Manual checklist below                                                           |

ffmpeg's version comes from the base image (`docker/Dockerfile`), the same in dev, tests and
production, so loudness assertions can be tight.

### Manual checklist (dev server, before a release)

- Activate, deactivate, and the form prefilled from the last session.
- Pause when the bot is alone; leave when the channel stays empty.
- A second channel is refused with "Move here"; Stage and AFK channels are refused; a missing
  permission is named.
- Upload: a good file, a bad file, one over the length limit, and a 26th sound.
- Link: a YouTube video (with and without `t=`), a myinstants sound, a video over 10 min, an
  unavailable video, a link to another site.
- Kick the bot, then `/activate` again; move it away and straight back.
- Restart in the middle of a session: it rejoins and the stats continue.
