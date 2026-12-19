FROM node:20-bookworm-slim AS builder

WORKDIR /app

# Build tools in case better-sqlite3 needs to compile from source
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tailwind.config.js ./
COPY src ./src
COPY web ./web
COPY assets ./assets

# Note: upstream package.json "build" uses a single '&'; run sequentially here.
RUN npx tsc && npm run css && npm prune --omit=dev

FROM node:20-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    CDN_DIR=.cdn \
    LISTEN_HOST=0.0.0.0 \
    LISTEN_PORT=8000

COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/out ./out
COPY --from=builder --chown=node:node /app/web ./web
COPY --from=builder --chown=node:node /app/assets ./assets

RUN mkdir -p /app/.database /app/.cdn && chown -R node:node /app/.database /app/.cdn

USER node

EXPOSE 8000

CMD ["node", "out/server.js"]
