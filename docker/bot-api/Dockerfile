# Own Telegram Bot API server (M1-7): `telegram-bot-api --local`, files up to 2 GB. Plus a tiny file service (files.mjs) in the SAME container,
# because on Railway a volume attaches to one service only: the worker cannot see this disk, so it reads (and deletes) files over the internal network.
# Build: the upstream tdlib/telegram-bot-api (pin BOT_API_REF to a tag you tested).
FROM debian:bookworm-slim AS build
ARG BOT_API_REF=master
RUN apt-get update && apt-get install -y --no-install-recommends make git zlib1g-dev libssl-dev gperf cmake g++ ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --recursive https://github.com/tdlib/telegram-bot-api.git . && git checkout "$BOT_API_REF" && git submodule update --init --recursive
RUN mkdir build && cd build && cmake -DCMAKE_BUILD_TYPE=Release .. && cmake --build . --target install -j"$(nproc)"

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends libssl3 zlib1g ca-certificates tini && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/telegram-bot-api /usr/local/bin/telegram-bot-api
WORKDIR /srv
COPY files.mjs entrypoint.sh ./
RUN chmod +x entrypoint.sh && mkdir -p /var/lib/telegram-bot-api
ENV BOT_API_DIR=/var/lib/telegram-bot-api FILE_SERVICE_PORT=8082 BOT_API_PORT=8081
EXPOSE 8081 8082
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["./entrypoint.sh"]
