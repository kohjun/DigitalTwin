FROM python:3.13-slim-trixie AS catalog
WORKDIR /catalog
ADD var/release/prop-catalog.tar ./
COPY apps/web/public/assets/props/catalog.json /tmp/source-catalog.json
RUN cmp catalog.json /tmp/source-catalog.json

FROM python:3.13-slim-trixie AS backend
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1 \
    PATH="/srv/app/.venv/bin:$PATH" UV_LINK_MODE=copy
WORKDIR /srv/app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 postgresql-client \
    && rm -rf /var/lib/apt/lists/* && pip install --no-cache-dir uv==0.11.16
COPY pyproject.toml uv.lock ./
COPY apps/api/pyproject.toml apps/api/
COPY apps/worker/pyproject.toml apps/worker/
COPY packages/domain/pyproject.toml packages/domain/
COPY packages/sim/pyproject.toml packages/sim/
COPY packages/agent/pyproject.toml packages/agent/
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-install-workspace
COPY packages/domain/src packages/domain/src
COPY packages/sim/src packages/sim/src
COPY packages/agent/src packages/agent/src
COPY apps/api/src apps/api/src
COPY apps/worker/src apps/worker/src
COPY apps/api/alembic.ini apps/api/
COPY apps/api/migrations apps/api/migrations
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-editable \
    && useradd --uid 10001 --create-home studio && install -d -o studio -g studio /srv/files
COPY --from=catalog /catalog /srv/catalog
USER studio
CMD ["uvicorn", "edt_api.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "4320"]

FROM node:24-bookworm-slim AS web-build
ENV NEXT_TELEMETRY_DISABLED=1 EDT_STANDALONE_BUILD=1 EDT_API_URL=http://api:4320
WORKDIR /srv/app
RUN npm install -g pnpm@9.0.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/api-types/package.json packages/api-types/
RUN --mount=type=cache,target=/pnpm/store pnpm install --frozen-lockfile --store-dir /pnpm/store
COPY packages/api-types/index.d.ts packages/api-types/
COPY apps/web apps/web
COPY --from=catalog /catalog apps/web/public/assets/props
RUN pnpm --filter web build

FROM node:24-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=4310 HOSTNAME=0.0.0.0
WORKDIR /srv/app
COPY --from=web-build --chown=node:node /srv/app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /srv/app/apps/web/.next/static apps/web/.next/static
COPY --from=web-build /srv/app/apps/web/public apps/web/public
USER node
CMD ["node", "apps/web/server.js"]
