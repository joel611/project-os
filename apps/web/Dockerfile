# Built from the repo root: docker build -f apps/web/Dockerfile .
# A static SPA: the browser calls the Coordinator directly at COORDINATOR_URL (baked in at build
# time, and it must be reachable from the browser, so localhost:8080 by default). The Coordinator
# must list this origin in WEB_ORIGIN for CORS and sign-in.
FROM oven/bun:1.4.4 AS build
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
ARG COORDINATOR_URL=http://localhost:8080
ENV VITE_COORDINATOR_URL=$COORDINATOR_URL
RUN bun run --cwd apps/web build

FROM nginx:alpine
COPY --from=build /repo/apps/web/dist/client /usr/share/nginx/html
# Every path is the one index.html shell (client-side routing).
RUN printf 'server {\n  listen 80;\n  root /usr/share/nginx/html;\n  location / { try_files $uri /index.html; }\n}\n' > /etc/nginx/conf.d/default.conf
