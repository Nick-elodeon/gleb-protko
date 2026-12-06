FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm_config_onnxruntime_node_install=skip npm ci

FROM deps AS build
WORKDIR /app
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=3072
RUN npm run build

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libheif-examples ca-certificates tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 TZ=UTC
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY package.json next.config.ts tsconfig.json tsconfig.worker.json drizzle.config.ts ./
COPY assets ./assets
COPY drizzle ./drizzle
COPY scripts ./scripts
COPY src ./src
RUN useradd -r -u 1001 app && mkdir -p /app/storage && chown -R app /app/storage /app/.next
USER app
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
# web: npm start  ·  worker: npm run worker  ·  migrations: npm run db:migrate
CMD ["npm", "start"]
