# syntax=docker/dockerfile:1.7
# Docker Hub's official image via AWS's mirror: GitHub runners share IPs, so
# anonymous Docker Hub pulls in CI hit 429 Too Many Requests.
#
# Pinned by digest: it fixes the Alpine release, and with it ffmpeg's minor version (pinned
# below too, so a build fails rather than silently moving to another one). Alpine's patch
# releases of that minor still come in at build time: exact versions vanish from its repos.
# Every stage (dev, test, runtime) shares this base. Bump the digest (Dependabot) — the test
# stage runs against it before anything ships. Alpine 3.24 → ffmpeg 8.1.x.
FROM public.ecr.aws/docker/library/node:24-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85 AS base
RUN apk add --no-cache ffmpeg~8.1 python3
# yt-dlp for URL import (docs/adr/0005), pinned with hashes in requirements.txt (Dependabot: pip).
# A venv of its own, without pip afterwards; only the yt-dlp entry point goes on PATH.
COPY docker/requirements.txt /opt/yt-dlp/requirements.txt
RUN python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir --require-hashes --only-binary :all: \
        -r /opt/yt-dlp/requirements.txt \
    && /opt/yt-dlp/bin/pip uninstall -q -y pip \
    && ln -s /opt/yt-dlp/bin/yt-dlp /usr/local/bin/yt-dlp
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
RUN chown node:node /app
# Everything from here runs as the (UID 1000) `node` user, matching a typical
# host dev user, so bind-mounted files don't come back root-owned.
USER node

FROM base AS deps
COPY --chown=node:node pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store,uid=1000,gid=1000 pnpm fetch
COPY --chown=node:node . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store,uid=1000,gid=1000 pnpm install --offline

FROM deps AS dev
# compose.dev.yaml bind-mounts the source over this.

FROM deps AS build
RUN pnpm build
# The bundle inlines everything except @snazzah/davey (tsdown.config.ts), a
# native addon. Copy it, with the platform binary pnpm installed for this
# image, into a node_modules of its own.
RUN davey=$(node -p 'path.dirname(require.resolve("@snazzah/davey/package.json", { paths: [path.dirname(require.resolve("@discordjs/voice"))] }))') \
    && mkdir -p /app/native/node_modules \
    && cp -rL "$(dirname "$davey")" /app/native/node_modules/
# Likewise @resvg/resvg-wasm (the timeline image, docs/adr/0007): plain files, its .wasm is
# loaded at runtime. Found via the .wasm: its exports don't include package.json.
RUN resvg=$(node -p 'path.dirname(require.resolve("@resvg/resvg-wasm/index_bg.wasm"))') \
    && mkdir -p /app/native/node_modules/@resvg \
    && cp -rL "$resvg" /app/native/node_modules/@resvg/

FROM build AS test
# All tests, including the integration ones that need this image's ffmpeg
# (pnpm test:integration; CI: docker build --target test).
RUN pnpm exec vitest run

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/native/node_modules ./node_modules
# For dist/migrate.js, which resolves drizzle/ against the working directory.
COPY --from=build --chown=node:node /app/drizzle ./drizzle
# The timeline image's fonts (src/timeline/png.ts resolves them against the working directory).
COPY --from=build --chown=node:node /app/assets ./assets
CMD ["node", "dist/index.js"]
