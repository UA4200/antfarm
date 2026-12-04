# TASK-04 restaurant app. Zero npm dependencies, so no install step.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs restaurant.example.json stripe-test-run.sh ./
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8094 DATA_FILE=/data/store.json
EXPOSE 8094
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8094/health || exit 1
CMD ["node", "server.mjs"]
