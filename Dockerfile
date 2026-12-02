FROM node:24-bookworm-slim
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/app/data
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates poppler-utils python3 python3-pip \
    && pip3 install --break-system-packages --no-cache-dir yt-dlp \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN mkdir data && chown node:node data
COPY --chown=node:node package.json ./
COPY --chown=node:node src src
COPY --chown=node:node public public
USER node
EXPOSE 3000
CMD ["npm","start"]
