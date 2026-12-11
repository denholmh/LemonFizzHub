# syntax=docker/dockerfile:1.7
#
# Lemon Fizz Hub API image. One image runs all three back-end processes:
#   API + realtime gateway  node dist/server.js   (default)
#   Background worker       node dist/worker.js
#   Database migrations     node dist/migrate.js
#
# Build from the repository root:
#   docker build -f apps/api/Dockerfile -t lemonfizz-api .

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
# Manifests first so the dependency layer is cached until a lockfile or package.json changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @lemonfizz/api...
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/client packages/client
COPY apps/api apps/api
# tsup bundles the workspace packages into dist/, so the runtime only needs npm dependencies.
RUN pnpm --filter @lemonfizz/api build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @lemonfizz/api deploy --prod --legacy /out \
 && find /out -mindepth 1 -maxdepth 1 ! -name node_modules ! -name package.json -exec rm -rf {} + \
 && cp -r apps/api/dist /out/dist

FROM node:${NODE_VERSION}-alpine AS runtime
# The release, shown on System status: the commit the image was built from.
ARG APP_VERSION=dev
ENV NODE_ENV=production PORT=4000 APP_VERSION=${APP_VERSION}
WORKDIR /app
# Files stay root-owned (read-only to the app); the process runs as the unprivileged node user.
COPY --from=build /out ./
# Shared files live here (a volume in production). A new volume copies this folder's owner.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
CMD ["node", "--enable-source-maps", "dist/server.js"]
