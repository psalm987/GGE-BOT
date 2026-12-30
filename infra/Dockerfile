# syntax=docker/dockerfile:1
# One image definition, three targets: node (api, runner, migrate, tools) and web (Caddy with both apps, the docs and the website).
# The TypeScript services run from source with Node's type stripping, so there is no build step for them.

FROM node:24-bookworm-slim AS deps
RUN corepack enable 2>/dev/null || npm install -g pnpm@11.9.0
WORKDIR /app
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/bot-core/package.json packages/bot-core/
COPY packages/contracts/package.json packages/contracts/
COPY packages/crypto/package.json packages/crypto/
COPY packages/db/package.json packages/db/
COPY packages/i18n/package.json packages/i18n/
COPY packages/ui/package.json packages/ui/
COPY apps/api/package.json apps/api/
COPY apps/runner/package.json apps/runner/
COPY apps/client/package.json apps/client/
COPY apps/admin/package.json apps/admin/
COPY apps/docs/package.json apps/docs/
COPY apps/site/package.json apps/site/
COPY tools/dev/package.json tools/dev/
COPY tools/i18n/package.json tools/i18n/
COPY tools/import-sqlite/package.json tools/import-sqlite/
RUN pnpm install --frozen-lockfile

FROM deps AS web-build
COPY . .
ARG VITE_CLIENT_URL
ARG VITE_DOCS_URL
ARG VITE_SITE_URL
# The website's own address and the two it links to. The docs link to the website's legal pages.
ARG PUBLIC_SITE_URL
ARG PUBLIC_CLIENT_URL
ARG PUBLIC_DOCS_URL
ARG VITE_GRAFANA_URL
ARG VITE_SENTRY_DSN
ARG VITE_TURNSTILE_SITE_KEY
# The docs contact form shows the same Turnstile widget as signup.
ARG PUBLIC_TURNSTILE_SITE_KEY
ARG VITE_GGE_VERSION
# 1 marks every docs page noindex, for a docs site that is up but not launched yet.
ARG DOCS_NOINDEX
# The Sentry token is a build secret, so it never lands in an image layer.
RUN --mount=type=secret,id=sentry_auth_token,env=SENTRY_AUTH_TOKEN,required=false \
    pnpm --filter @gge/client build && pnpm --filter @gge/admin build && pnpm --filter @gge/docs build && pnpm --filter @gge/site build

FROM caddy:2.10-alpine AS web
# infra/Caddyfile terminates TLS itself; infra/Caddyfile.dokploy serves plain HTTP behind Dokploy's Traefik.
ARG CADDYFILE=infra/Caddyfile
COPY ${CADDYFILE} /etc/caddy/Caddyfile
COPY --from=web-build /app/apps/client/dist /srv/client
COPY --from=web-build /app/apps/admin/dist /srv/admin
COPY --from=web-build /app/apps/docs/dist /srv/docs
COPY --from=web-build /app/apps/site/dist /srv/site

FROM node:24-bookworm-slim AS node
# DejaVu is the font the Discord attack previews draw with (imageGen.js).
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core ca-certificates && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=deps /app /app
COPY . .
ENV NODE_ENV=production \
    GGE_DATA_DIR=/data \
    FONT_PATH=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
USER node

# Monitoring and backup images carry their config, so nothing is bind-mounted
# from the checkout (a platform that re-clones on deploy would pull it away).
FROM prom/prometheus:v3.5.0 AS prometheus
COPY infra/prometheus/prometheus.yml /etc/prometheus/prometheus.yml

# Keep this version in step with the release docs/development.md names for local use.
FROM centrifugo/centrifugo:v6.10.2 AS centrifugo
COPY infra/centrifugo/config.json /centrifugo/config.json

FROM grafana/grafana:12.1.0 AS grafana
# The entrypoint, running as grafana, adds the Discord files to alerting/.
COPY --chown=grafana:root infra/grafana/provisioning /etc/grafana/provisioning
COPY infra/grafana/dashboards /var/lib/grafana/dashboards
COPY infra/grafana/discord-alerting /usr/share/gge-grafana/discord-alerting
COPY --chmod=755 infra/grafana/entrypoint.sh /usr/share/gge-grafana/entrypoint.sh
ENTRYPOINT ["/usr/share/gge-grafana/entrypoint.sh"]

FROM postgres:17-bookworm AS backup
# rclone's image ships a static binary; it copies the dumps to Google Drive.
COPY --from=rclone/rclone:1.75.2 /usr/local/bin/rclone /usr/local/bin/rclone
COPY infra/backup/ /backup/
