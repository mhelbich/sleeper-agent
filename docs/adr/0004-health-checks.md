# ADR-0004: One timer for the Docker health check and the GlitchTip heartbeat

**Status:** Accepted
**Date:** 2026-11-05

## Context

Two health signals are wanted: a Docker health check (for Coolify's status) and a GlitchTip
"Heartbeat" monitor (for alerting; GlitchTip can only ping public URLs, so the bot has to check
in). The usual building blocks, an HTTP `/health` route and a scheduled job, don't exist here:
the bot has neither an HTTP server nor a job queue.

## Decision

A single 60 s timer in the bot process, acting only while the gateway is ready:

1. POST to `BOT_HEARTBEAT_URL` (GlitchTip Heartbeat monitor).
2. Touch `/tmp/healthy`; the compose health check (`node -e`) passes if the file is newer
   than 90 s.

## Options considered

- **A small HTTP server for `/health`:** a port and a listener to secure, for one route.
- **Heartbeat file (chosen):** no port; works with the read-only root filesystem since `/tmp`
  is a tmpfs.

## Consequences

- A blocked event loop or a lost gateway stops both signals.
- Docker restart policies don't act on health status: the health check feeds Coolify's status
  display; GlitchTip is what alerts.
- A failed heartbeat POST is logged, not reported as an error (GlitchTip being unreachable
  isn't the bot's fault).
