# Self-hosted Jazz v2 data-explorer (the standalone inspector from
# v2.inspector.jazz.tools) served over PLAIN HTTP, so it can reach the local
# HTTP sync (http://localhost:9031) without the HTTPS mixed-content block that
# the hosted (HTTPS) inspector hits. The sync's admin API already returns
# `access-control-allow-origin: *`, so http->http just works.
#
# The Vite build dynamically imports chunks (esm-*, worker-*, jazz_wasm-*,
# .wasm) referenced inside the bundles, so inspector-mirror.sh crawls the whole
# asset graph transitively (a one-file mirror would miss them and break with a
# text/html MIME error on lazy load).
FROM nginx:alpine

COPY mirror.sh /tmp/inspector-mirror.sh
RUN apk add --no-cache curl \
 && sh /tmp/inspector-mirror.sh \
 && apk del curl \
 && rm -f /tmp/inspector-mirror.sh

COPY nginx.conf /etc/nginx/conf.d/default.conf
