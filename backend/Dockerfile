# Một image cho mọi vai trò (API, các worker, script). Compose chọn vai trò bằng `command`
# và WORKER_QUEUES (DESIGN 3).
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY scripts ./scripts

USER node
CMD ["node", "src/api/server.js"]
