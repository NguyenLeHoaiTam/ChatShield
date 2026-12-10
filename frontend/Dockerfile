# Frontend: build SPA bằng Vite rồi phục vụ bằng nginx. nginx đồng thời là reverse proxy cho API
# (cấu hình mount từ infra/nginx/nginx.conf trong docker-compose.yml).
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
