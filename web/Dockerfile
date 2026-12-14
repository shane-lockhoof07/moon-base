# The board: static files, no build step. Three.js comes from npm (pinned and
# integrity-checked by package-lock.json) instead of a CDN.
ARG NODE_IMAGE=node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.29-alpine@sha256:0c79d56aee561a1d81c63f00eee5fb5fe29279560cdc55e91425133104c7fbe6

FROM ${NODE_IMAGE} AS vendor
WORKDIR /app
COPY package.json package-lock.json vendor.mjs ./
RUN npm ci --no-audit --no-fund && node vendor.mjs

# nginx as uid 101 on 8080: no root, no privileged port.
FROM ${NGINX_IMAGE}
COPY index.html favicon.svg apple-touch-icon.png *.js /usr/share/nginx/html/moon-base/
COPY --from=vendor /app/vendor /usr/share/nginx/html/moon-base/vendor
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf
ARG VERSION=dev
ENV APP_VERSION=${VERSION}
EXPOSE 8080
