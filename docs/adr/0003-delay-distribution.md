# ADR-0003: Gaps between sounds use a shifted, truncated exponential

**Status:** Accepted
**Date:** 2026-11-05

## Context

The joke depends on not being able to predict the next sound. A session has a `min` and `max`
gap. Uniform gaps in `[min, max]` feel regular: after a long silence, everyone knows one is due.

## Decision

`delay = min + X`, where `X` is exponential with scale `s`, truncated to `[0, R)` with
`R = max − min`, sampled by inverse CDF:

```
s = R / 3
delay = min − s · ln(1 − u · (1 − e^(−R/s))),   u uniform in [0, 1)
```

## Options considered

- **Uniform:** predictable as described above.
- **Exponential, clamped to `max`:** every draw past `max` lands exactly on `max` — a visible
  spike of identical gaps.
- **Truncated exponential (chosen):** no point mass; short gaps common, long silences rare,
  never beyond `max`.

## Consequences

- 2–45 min gives a mean of ~14 min; half the gaps are under ~11 min.
- `s = R/3` is a tunable constant (about 95 % of an untruncated exponential would fall
  inside `R` anyway).
- Near `max` the cut-off makes gaps slightly predictable; acceptable.
- The random source is injected so tests are deterministic.
