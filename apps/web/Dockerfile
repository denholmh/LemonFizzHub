# syntax=docker/dockerfile:1.7
#
# Lemon Fizz Hub web app: a static Vite build served by unprivileged nginx on port 8080.
# The same image works in every environment; runtime settings come from environment variables:
#   API_URL                    required, e.g. https://api.hub.example.com
#   APPLE_APP_ID               optional, TEAMID.bundle.id, publishes the iOS universal-link file
#   ANDROID_PACKAGE            optional, e.g. au.com.lemonfizz.hub
#   ANDROID_CERT_SHA256        optional, comma-separated signing-certificate fingerprints
#
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t lemonfizz-web .

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @lemonfizz/web...
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/client packages/client
COPY apps/web apps/web
RUN pnpm --filter @lemonfizz/web build \
 && rm -f apps/web/dist/config.js

FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
USER root
# Generated at start-up by the entrypoint script (config.js and the app-link files).
RUN mkdir -p /usr/share/nginx/runtime/.well-known && chown -R nginx:nginx /usr/share/nginx/runtime
COPY apps/web/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY apps/web/nginx/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --chmod=755 apps/web/nginx/40-lemonfizz-runtime.sh /docker-entrypoint.d/40-lemonfizz-runtime.sh
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
