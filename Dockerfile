FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm_config_onnxruntime_node_install=skip npm ci

FROM deps AS build
WORKDIR /app
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=6144
# the stale-tab guard (GET /api/version) compares this id with the one inlined in the browser bundle
ARG BUILD_ID=
ENV BUILD_ID=$BUILD_ID
RUN npm run build

# whisper.cpp: speech → timed words on our own server (the montage needs no paid speech API)
FROM debian:bookworm-slim AS whisper
# OpenBLAS (12.12, measured on 2 cores): the 30 s encoder pass — ~90 % of the time — 39 s → 21 s per window with the same text
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git curl ca-certificates pkg-config libopenblas-dev && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch v1.7.6 https://github.com/ggml-org/whisper.cpp /w \
 && cmake -S /w -B /w/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON -DGGML_BLAS=ON -DGGML_BLAS_VENDOR=OpenBLAS -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON \
 && cmake --build /w/build -j 4 --target whisper-cli \
 && mkdir -p /opt/whisper && curl -fsSL -o /opt/whisper/ggml-large-v3-turbo-q5_0.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin \
 && curl -fsSL -o /opt/whisper/ggml-base-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin \
 && curl -fsSL -o /opt/whisper/ggml-small-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin
# self-check: word times by DTW must come out (the montage relies on them for caption sync)
RUN /w/build/bin/whisper-cli -m /opt/whisper/ggml-large-v3-turbo-q5_0.bin -f /w/samples/jfk.wav -bs 1 -bo 1 -dtw large.v3.turbo -ojf -of /tmp/jfk -np \
 && head -c 1500 /tmp/jfk.json && grep -q '"t_dtw"' /tmp/jfk.json
# the caption aligner (src/lib/video-editor/acoustic-align.ts): a small multilingual model, only for DTW word times after Gemini's text (+57 MB)
RUN /w/build/bin/whisper-cli -m /opt/whisper/ggml-base-q5_1.bin -f /w/samples/jfk.wav -l en -bs 1 -bo 1 -dtw base -ojf -of /tmp/jfk-base -np \
 && head -c 600 /tmp/jfk-base.json && grep -q '"t_dtw"' /tmp/jfk-base.json

# the fast model of long clips (whisper-plan.ts: ≈ 5× faster than turbo on 2 cores, +190 MB; the AI text fix corrects its wording)
RUN /w/build/bin/whisper-cli -m /opt/whisper/ggml-small-q5_1.bin -f /w/samples/jfk.wav -l en -bs 1 -bo 1 -dtw small -ojf -of /tmp/jfk-small -np \
 && head -c 600 /tmp/jfk-small.json && grep -q '"t_dtw"' /tmp/jfk-small.json

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libheif-examples poppler-utils ca-certificates tini libgomp1 libopenblas0-pthread && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 TZ=UTC
COPY --from=whisper /w/build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=whisper /opt/whisper /opt/whisper
# whisper-cli links OpenBLAS: fail the image build, not the first montage, if the library is missing
RUN ! ldd /usr/local/bin/whisper-cli | grep -q "not found"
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
