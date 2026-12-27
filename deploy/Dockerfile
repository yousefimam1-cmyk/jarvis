# syntax=docker/dockerfile:1
# Build context is the bot/ folder. Works on linux/amd64 and linux/arm64.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.jso[n] ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi
COPY . /tmp/src
RUN node /tmp/src/deploy/docker/module-deps.mjs /tmp/src /app

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules

# Full profile: adds Python for the optional speech workers.
FROM base AS full
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv libgomp1 \
 && rm -rf /var/lib/apt/lists/*
# Looks into the build context without copying it, so it also works while workers/ does not exist.
RUN --mount=type=bind,source=.,target=/ctx \
    if [ -f /ctx/workers/speech/requirements.txt ]; then python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r /ctx/workers/speech/requirements.txt; fi
ENV PATH=/opt/venv/bin:$PATH
COPY . .
RUN mkdir -p data
USER node
CMD ["node", "--import", "/app/deploy/docker/heartbeat.mjs", "src/index.js"]

# The wake word model ("Jarvis" out loud on the lite profile): sherpa-onnx keyword spotting, Apache 2.0. Four files, checked by SHA-256.
FROM node:22-bookworm-slim AS wake
ARG KWS=sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01
RUN apt-get update && apt-get install -y --no-install-recommends curl bzip2 ca-certificates \
 && curl -fsSL --retry 3 -o /tmp/kws.tar.bz2 "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/$KWS.tar.bz2" \
 && mkdir /models-wake && tar -xjf /tmp/kws.tar.bz2 -C /models-wake --strip-components=1 --no-same-owner \
      "$KWS/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx" "$KWS/decoder-epoch-12-avg-2-chunk-16-left-64.onnx" \
      "$KWS/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx" "$KWS/tokens.txt" \
 && cd /models-wake && printf '%s  %s\n' \
      1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678 encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx \
      f61ebd3eed3773a44d088d53dfae92dbb6aec4839f4dcaee2d402414741663a3 decoder-epoch-12-avg-2-chunk-16-left-64.onnx \
      eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx \
      fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53 tokens.txt | sha256sum -c -
# Backup voice for the lite profile: Piper "alan" (British English), read by the same sherpa-onnx.
ARG VOICE=vits-piper-en_GB-alan-medium
RUN curl -fsSL --retry 3 -o /tmp/voice.tar.bz2 "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$VOICE.tar.bz2" \
 && echo "a48d4017da0f77668b27bed63fe6e04dd64c6397e1fadad4f460efb0ef7c9012 /tmp/voice.tar.bz2" | sed 's/ / */' | sha256sum -c - \
 && mkdir /models-voice && tar -xjf /tmp/voice.tar.bz2 -C /models-voice --strip-components=1 --no-same-owner "$VOICE/en_GB-alan-medium.onnx" "$VOICE/tokens.txt" "$VOICE/MODEL_CARD"

# Lite profile (1 GB server): no Python; the wake word runs in Node, speech to text is in the cloud.
FROM base AS lite
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng && rm -rf /var/lib/apt/lists/*
COPY --from=wake /models-wake ./models-wake
COPY --from=wake /models-voice ./models-voice
COPY . .
RUN rm -rf workers && mkdir -p data
USER node
CMD ["node", "--import", "/app/deploy/docker/heartbeat.mjs", "src/index.js"]
