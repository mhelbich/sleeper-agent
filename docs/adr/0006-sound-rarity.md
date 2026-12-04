# ADR-0006: Sound rarity as tiers with fixed shares of plays

**Status:** Accepted
**Date:** 2026-11-06

## Context

Each play picked uniformly from the session's sounds, so a sound and its "epic" variant played
50/50. Players wanted some sounds to be rare. Libraries are small (at most 25 sounds), and the
setting has to fit Discord's UI: a select menu or a slash command choice, not a number field.

## Decision

Each library sound has a **tier**: Common (default), Uncommon, Rare, Epic, Legendary, Mythic.
Every tier above Common gets a **fixed share of all plays**; Common gets the rest. A play picks
a tier by those shares, then a sound within it uniformly.

| Tier      | Share |
| --------- | ----- |
| Uncommon  | 25 %  |
| Rare      | 12 %  |
| Epic      | 5 %   |
| Legendary | 2 %   |
| Mythic    | 1 %   |
| Common    | rest  |

Only the tiers a session uses count, and the **lowest tier present fills the rest** (usually
Common): an unused tier's share goes to it. In a session of Epic and Mythic sounds, Epic plays
99 % and Mythic 1 %; Mythic means 1 % in every session where it isn't the lowest tier. The tier lives on the library sound and is
set by managers; each play records the tier it had (`LogEntry`), so the summary stays true
after a later change.

## Options considered

- **Relative weights per tier** (e.g. Rare = 0.2 × Common): "rare" would mean 17 % next to one
  common sound and 2 % next to ten. People couldn't predict it.
- **A number per sound (1–100):** most flexible, but needs a text field, and the same problem as
  relative weights.
- **Fixed shares, the lowest tier present takes the rest (chosen):** "Epic = 5 % of plays"
  holds whatever else the session plays; empty tiers cost nothing.
- **Fixed shares, Common takes the rest, scaled up when a session has no Common** (first
  version): kept the ratios between tiers but not their meaning. Uncommon + Mythic played
  96 / 4 instead of 99 / 1, so a "Mythic" played four times as often as its label said.
- **Per-server shares in `/settings`:** deferred until people have played with the defaults. It
  fits later: the five shares above Common are exactly a modal's 5 inputs.
- **Rarity per session** (in the activate form): the form has no room for a weight per sound,
  and "this one is the epic version" is a property of the sound, not of a session.

## Consequences

- At ~4 plays an hour, a 3-hour evening (~12 plays) sees an Epic about every other evening, a
  Legendary every 4–5 and a Mythic every 9 or so. The shares are constants in
  `src/core/rarity.ts`; tune them after playtesting.
- No "pity timer": a Mythic can stay away for a long time. That's the point of the tier.
- The `rarity` column has a check constraint; old play log entries without a tier read as Common.
- Tier icons are the Discord app's own emojis, looked up **by name** (`rarity_<tier>`) at boot
  rather than by IDs in config: dev and prod are separate apps with different emoji IDs, and a
  missing emoji just falls back to a coloured circle. Cost: a restart after uploading new art.
