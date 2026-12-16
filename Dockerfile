FROM node:24.17.0-bookworm-slim AS base
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund --fetch-retries=3

FROM node:24.17.0-bookworm-slim AS runtime
ARG DEBIAN_MIRROR=deb.debian.org
RUN sed -i "s|http://deb.debian.org|http://${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources && \
    apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-cjk ca-certificates && \
    rm -rf /var/lib/apt/lists/*
ENV CHROMIUM_PATH=/usr/bin/chromium NODE_ENV=production
WORKDIR /app

FROM base AS build
COPY tsconfig.json web.tsconfig.json ./
COPY src src
COPY web web
RUN npm run check && npm run build && npm prune --omit=dev --no-audit --no-fund

FROM runtime
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
USER node
EXPOSE 3100
CMD ["node", "dist/main.js"]
