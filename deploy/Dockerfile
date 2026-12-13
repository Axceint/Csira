FROM rust:1-slim AS wasm
RUN rustup target add wasm32-unknown-unknown
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo build --release --locked -p csira-wasm --target wasm32-unknown-unknown

FROM node:22-alpine AS web
WORKDIR /src
COPY web/package.json web/package-lock.json web/
RUN npm --prefix web ci
COPY web web
COPY shared shared
COPY --from=wasm /src/target/wasm32-unknown-unknown/release/csira_wasm.wasm web/public/csira.wasm
RUN cd web && npx tsc && npx vite build

# Static files and TLS.
FROM caddy:2-alpine AS site
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /src/web/dist /srv

FROM node:22-alpine AS server
ENV NODE_ENV=production
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN npm --prefix server ci --omit=dev
COPY server server
COPY shared shared
RUN test ! -e server/dev.ts && mkdir /data && chown node /data
USER node
WORKDIR /app/server
CMD ["node", "main.ts"]
