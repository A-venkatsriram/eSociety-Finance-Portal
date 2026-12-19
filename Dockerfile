# syntax=docker/dockerfile:1
# ─── Stage 1: build server (TypeScript → JS) and client (Vite + PWA) ───────
FROM node:24-bookworm-slim AS build
WORKDIR /app

# better-sqlite3 may need to compile its native addon on platforms without a
# matching prebuilt binary; keep the toolchain in the build stage only.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.server.json tsconfig.web.json vite.config.ts index.html ./
COPY server ./server
COPY src ./src
COPY public ./public
COPY scripts ./scripts

RUN npm run build \
  && npm prune --omit=dev \
  && npm cache clean --force

# ─── Stage 2: minimal runtime ──────────────────────────────────────────────
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    DATABASE_PATH=/app/data/esociety.db \
    LOG_DIR=/app/logs

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system esociety \
  && useradd --system --gid esociety --home-dir /app --shell /usr/sbin/nologin esociety

COPY package.json package-lock.json ./

# Production dependencies only (pruned in the build stage), including the
# native better-sqlite3 addon built for this exact base image and architecture.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server

RUN mkdir -p /app/data /app/logs && chown -R esociety:esociety /app
USER esociety

EXPOSE 4000
VOLUME ["/app/data", "/app/logs"]

# Liveness probe for Docker / orchestrators. No shell or curl required.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist-server/index.js"]
