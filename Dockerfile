# syntax=docker/dockerfile:1

# ---------------------------------------------------------------- build
# Runs on the platform of the builder also for images of other platforms: the result is plain JavaScript,
# and Node.js under emulation (QEMU) crashes now and then and leaves the build hanging.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json vitest.config.ts ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/mocks/package.json packages/mocks/
RUN npm ci --no-audit --no-fund
COPY packages packages
RUN npm run build

# ---------------------------------------------------------------- test (used by dev-compose.yml)
FROM build AS test
# Fixtures of the feature file tests.
COPY dev/gherkin-samples dev/gherkin-samples
CMD ["npm", "test"]

# ---------------------------------------------------------------- fake TestRail and Allure TestOps (used by dev-compose.yml)
FROM node:22-alpine AS mocks
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/mocks/package.json packages/mocks/
RUN npm ci --omit=dev --workspace @atm/mocks --no-audit --no-fund
COPY --from=build /src/packages/mocks/dist packages/mocks/dist
USER node
EXPOSE 4001 4002 4003 4004 4005 4006 4007
CMD ["node", "packages/mocks/dist/main.js"]

# ---------------------------------------------------------------- packages the application needs at run time
# On the platform of the builder for the same reason. Fine while no package has native code.
FROM --platform=$BUILDPLATFORM node:22-alpine AS packages
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
RUN npm ci --omit=dev --workspace @atm/server --no-audit --no-fund \
    && if find node_modules -name '*.node' | grep .; then echo "Native packages must be installed on the target platform"; exit 1; fi

# ---------------------------------------------------------------- application
FROM node:22-alpine AS app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    WEB_DIR=/app/packages/web/dist
WORKDIR /app
COPY --from=packages /app ./
COPY --from=build /src/packages/shared/dist packages/shared/dist
COPY --from=build /src/packages/server/dist packages/server/dist
COPY --from=build /src/packages/web/dist packages/web/dist
# Security updates of the base image, and no package managers: nothing is installed at run time.
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "packages/server/dist/index.js"]
