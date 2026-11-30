# Build from the repo root: docker build -f apps/web/Dockerfile .
FROM node:22-slim AS build
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /repo
# The download layer needs only what resolving reads, so it stays cached (images.yml's build cache) until the
# lockfile, the workspace settings or the pnpm version changes. Not a cache mount: the store must be in the layer
# for CI's cache to keep it, and the offline install below reads it from there.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
# Manifests before sources, so the install stays cached until a dependency changes. Both apps' manifests: frozen
# install checks every importer the lockfile lists.
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
# fetch checked this lockfile against the supply-chain policies; offline, that check finds no registry metadata
RUN pnpm install --offline --frozen-lockfile --trust-lockfile --filter @travelbliss/web...
# Only what the build reads, so a change elsewhere in the repo doesn't rebuild it: codegen reads the committed
# apps/api/schema.graphql (so the API need not be built here) and its prettier hook the root config.
COPY .prettierrc.mjs ./
COPY apps/api/schema.graphql apps/api/
COPY apps/web apps/web
# Same origin as the API (ADR 0006): Caddy below proxies /graphql to it.
RUN pnpm --filter @travelbliss/web codegen && VITE_GRAPHQL_URI=/graphql pnpm --filter @travelbliss/web build

FROM caddy:2.11.9-alpine
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
