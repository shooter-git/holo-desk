# HO[LO] Desk: the server and the built studio in one small image.
# Built by `pnpm up` (deploy/compose.yml). The data folder (projects, sample packs) is a volume.

FROM node:24-alpine@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.13.1 --activate
WORKDIR /app

# ---- the studio, built ----
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/session/package.json packages/session/
COPY packages/score/package.json packages/score/
COPY packages/engine/package.json packages/engine/
COPY packages/music/package.json packages/music/
COPY packages/cli/package.json packages/cli/
COPY packages/agent/package.json packages/agent/
COPY packages/host/package.json packages/host/
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json tsconfig.node.json ./
COPY packages ./packages
COPY apps/web ./apps/web
RUN pnpm --filter @holo/web build

# ---- only what the server needs to run ----
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/session/package.json packages/session/
COPY packages/score/package.json packages/score/
COPY packages/engine/package.json packages/engine/
COPY packages/music/package.json packages/music/
COPY packages/cli/package.json packages/cli/
COPY packages/agent/package.json packages/agent/
COPY packages/host/package.json packages/host/
RUN pnpm install --frozen-lockfile --prod --filter @holo/server... --filter @holo/cli...

FROM base
# git fetches the sample libraries (pnpm packs install)
RUN apk add --no-cache git
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=deps /app/packages/engine/node_modules ./packages/engine/node_modules
COPY --from=deps /app/packages/music/node_modules ./packages/music/node_modules
COPY --from=deps /app/packages/cli/node_modules ./packages/cli/node_modules
COPY --from=deps /app/packages/score/node_modules ./packages/score/node_modules
COPY --from=deps /app/packages/agent/node_modules ./packages/agent/node_modules
COPY package.json pnpm-workspace.yaml ./
COPY apps/server ./apps/server
# (with the engine's stamp and the engine pinned for experiences, which holo init copies, when CI or
# pnpm run up made them: tools/engine-stamp.mjs, tools/engine-ship.mjs)
COPY packages ./packages
COPY packs.lock.json ./
COPY --from=build /app/apps/web/dist ./apps/web/dist
ENV NODE_ENV=production \
    HOLO_HOST=0.0.0.0 \
    HOLO_PORT=47800 \
    HOLO_DATA_DIR=/data \
    HOLO_CREATIONS_DIR=/creations \
    HOLO_WEB_DIR=/app/apps/web/dist
EXPOSE 47800
USER node
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:47800/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/server/src/main.ts"]
