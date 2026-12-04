# TASK-03 prospect site. Coolify builds this Dockerfile directly.
FROM node:22-alpine AS build
WORKDIR /app
COPY business.json build.mjs styles.css app.js ./
RUN node build.mjs business.json dist

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/health || exit 1
