# R3-E deployable image. The runtime has zero npm dependencies, so the build stage exists only to
# produce the frontend bundle (Vite, devDependencies) and the deterministic SearXNG manifest —
# the same recipe pack always yields the same manifest, no secrets or timestamps involved.
# No secret enters either stage: settings.yml, .env and data are excluded from the build context.
FROM node:24-bookworm AS build
WORKDIR /app
# vite.config.ts lives at the repo root (its root option points at web/); index.html files are inside web/.
COPY package.json package-lock.json tsconfig.json tsconfig.web.json vite.config.ts ./
COPY web ./web
RUN npm ci --no-audit --no-fund
COPY sources ./sources
COPY src ./src
COPY scripts ./scripts
# sources:build writes docker/searxng/manifest.json; the directory itself is not part of the copy set.
RUN mkdir -p docker/searxng
RUN npm run build && node scripts/sources.ts build

FROM node:24-slim
WORKDIR /app
# The app binds 0.0.0.0 in a container and keeps its data under /app/data (SQLite, master key,
# bootstrap password). Compose publishes the port on the host loopback only; HTTPS stays with the
# reverse proxy (see docs/18-deployment.md).
ENV NODE_ENV=production APP_DATA_DIR=/app/data APP_HOST=0.0.0.0 APP_REPORTS_DIR=/app/data/reports
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/docker/searxng/manifest.json ./docker/searxng/manifest.json
# Template for the app-owned SearXNG settings.yml (the app substitutes its own secret when the
# mounted config file does not exist yet; see SEARXNG_CONFIG_FILE in compose.yaml).
COPY docker/searxng/settings.example.yml ./docker/searxng/settings.example.yml
COPY --from=build /app/package.json ./package.json
COPY sources ./sources
COPY src ./src
COPY scripts/admin-reset.ts ./scripts/admin-reset.ts
# sources.ts (list/import/export/build/check/probe) is documented in compose.yaml as the first-boot
# restore path; it runs on the shipped sources/ pack and the data volume, no build tooling needed.
COPY scripts/sources.ts ./scripts/sources.ts
# The stock image ships a "node" user; the app never runs as root and only /app/data is writable.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
VOLUME /app/data
EXPOSE 8798
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.SEARCH_AGENT_PORT ?? 8798) + '/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "src/server.ts"]
