# Build context is repo root (see backend/compose.yml: `context: ..`).
# The seeder needs a copy of shared/schema.ts + shared/permissions.ts alongside
# flood.mjs so the jazz-tools deploy CLI can pick them up from CWD.
FROM node:22-bookworm-slim
WORKDIR /work

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

COPY backend/seeder/package.json ./
RUN pnpm install --ignore-scripts --config.confirm-modules-purge=false

# CLI insists on schema.ts / permissions.ts in CWD; copy the shared ones here.
COPY shared/schema.ts shared/permissions.ts backend/seeder/flood.mjs ./

CMD ["node", "--experimental-strip-types", "flood.mjs"]
