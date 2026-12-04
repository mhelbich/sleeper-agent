# Roadmap

What isn't built: ideas, what was dropped and why, and known limitations. Nothing here is
promised. Before building one of these, check [`design.md`](design.md) and
[`security.md`](security.md) for what it touches.

## Next

- **Bursts:** now and then a sound plays twice within a few seconds.
- **Settings changes on the timeline:** the log already records them; the image needs a way to
  show them (a legend or markers).

## Ideas

- **Ambush mode:** opt-in per server, with a block list of channels to stay out of.
- **Personal sound libraries** that follow a user across servers.
- **Leaderboards** and per-server statistics.
- **Merging concurrent edits:** today the second of two simultaneous session edits is refused
  (see design.md). "Apply mine / keep theirs / merge the sounds" would need the pending edit kept
  in memory between the save and the button, since it doesn't fit in a customId. Worth it only if
  refusals turn out to be annoying.
- **A web dashboard:** a second app with login and a public URL. Worth it once one of these is
  true: trimming needs a waveform editor, 25 sounds per server is too few, or personal libraries
  arrive.
- **A Discord Activity instead of a voice bot:** each participant's client plays the sounds, so
  no voice connection and several sessions per server. But someone has to launch it and keep it
  open, which works against the ambient idea, and it's a hosted web app. Not checked: whether an
  Activity keeps playing audio while minimised.

## Dropped

- **A fake "speaking" ring** without sound.
- **Status text** ("Dormant…"): a bot's presence is one status for every server at once, so it
  can't reflect a session.
- **A per-server volume setting:** sounds are loudness-normalised on import, and everyone can set
  the bot's volume for themselves in Discord.

## Known limitations

- **Removed while offline:** when the bot is removed from a server while it isn't running, it
  never sees the removal, so that server's data isn't deleted (S11). Its open session is closed
  on the next boot.
- **An import finishing after a removal** re-adds that sound for the server. Rare, and harmless.
- **Session logs grow** with every play, and every write stores the whole log. About 110 KB for a
  24 h session at the shortest gap: fine at today's scale.
- **Shutdown has 9 s** before the container is killed. A session whose suspend doesn't make it in
  time recovers through the crash path (listening time up to its last write).
- **YouTube** blocks some hosting providers' IP ranges; uploads always work (ADR-0005).
- **The YouTube allowlist** includes `*.googleapis.com`. Narrowing it to the hosts yt-dlp
  actually needs would need testing against live YouTube.
- **Attachment downloads** follow redirects without re-checking the host. The links come from
  Discord's own payload, so this is low risk.
