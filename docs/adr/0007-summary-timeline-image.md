# ADR-0007: The summary's timeline image, rendered from SVG with resvg-wasm

**Status:** Accepted
**Date:** 2026-11-06

## Context

The summary says how often each sound played; the timeline image shows _when_: one lane per
sound, a dot per play, and bands where nobody was listening. It's a static PNG attached to the
summary message (Components V2 media gallery), rendered once per session. The bot is one
bundled file on an arm64 Alpine image with a read-only root filesystem, and already carries one
native add-on (`@snazzah/davey`).

## Decision

**Hand-written SVG → PNG with `@resvg/resvg-wasm`**, with two bundled fonts.

- `src/core/timeline.ts` turns the session log into a model: lanes (sounds that played, ordered
  like the summary), plays with the tier recorded at play time, and gaps. Gaps are the holes
  between listening stretches (start/resume/restore → pause/suspend/end); after a crash the
  `restore` log entry's `downSince` (the row's last write) marks where the downtime began. A
  trailing gap (the grace period before "Everyone left", downtime before a boot-time close) is
  trimmed off the axis. No plays: no image.
- `src/timeline/svg.ts` draws it; `src/timeline/png.ts` rasterises it. 1000 px wide with large
  text: in a narrow chat Discord shrinks the image to a fraction of that (a first 1200 px
  version with 26 px labels was unreadable there). Fixed dark background, dots in the tier
  colours of the card (halo above Common), **elapsed time** on the axis in the title's format
  (`0m … 2h 30m`; `0:00 … 2:30` read as minutes and seconds): a PNG can't localise clock times
  the way `<t:…>` does.
- **Fonts:** Inter for text and **Noto Emoji (monochrome)** as the fallback for emoji in sound
  names. resvg 2.6.2 is built on an old font stack without colour glyph support (COLR/CBDT):
  Twemoji rendered as blank space in the spike. Noto Emoji draws emoji as outlines in the text
  colour, which suits the dark card. Both OFL, in `assets/fonts/` with their licences.
- Long names are clipped to the label column and faded out instead of truncated by character
  count (wide glyphs overflowed in the spike); no text measuring needed.
- **Shipping:** `@resvg/resvg-wasm` stays out of the bundle and is copied into the image's
  `node_modules` like davey, so `require.resolve("@resvg/resvg-wasm/index_bg.wasm")` works the
  same in dev, tests and prod. Fonts are resolved against the working directory (like
  `dist/migrate.js` finds `drizzle/`). The renderer loads at boot (non-fatal) so a broken image
  shows up in error tracking right after a deploy; a failed render sends the summary without the
  image. CI's smoke test renders text with both fonts inside the hardened arm64 image.

## Options considered

| Option                                 | Verdict                                                                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **SVG → `@resvg/resvg-wasm`** (chosen) | No native add-on; the same binary everywhere. ~85–106 ms per render on an x86 dev machine.                                             |
| SVG → `@resvg/resvg-js` (native)       | ~5× faster (20 ms), prebuilt `linux-arm64-musl` exists, but a second native add-on to copy and keep loadable. Switch if speed matters. |
| Takumi / Satori + resvg                | JSX layout engines; far more than dots on an axis needs.                                                                               |
| `@napi-rs/canvas` (Skia)               | Colour emoji and full control, but a native add-on and imperative drawing code.                                                        |
| resvg-js 2.7.0 alpha                   | Newer resvg with colour emoji, but an alpha release.                                                                                   |

## Consequences

- Rendering is synchronous and blocks the event loop for one render (~0.1 s on x86, maybe 2–3×
  on the ARM server), which can make another guild's playing sound stutter. Each render logs
  `summary.timeline` with its duration; if it's a problem, move it to a worker thread or switch
  to the native build.
- Emoji in names are monochrome. Colour needs a newer resvg (or another renderer).
- The image grows by ~5.5 MB (wasm 2.5 MB, fonts 2.9 MB). Static-weight or subset fonts would
  shrink it.
- A crash that kept the bot down for hours (with people still there on boot) draws a wide
  offline band; gaps aren't compressed.
- Settings changes and moves aren't marked on the timeline (they'd need a legend).
