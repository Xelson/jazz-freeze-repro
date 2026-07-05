#!/bin/sh
# Recursively mirror the standalone Jazz data-explorer SPA (hosted over HTTPS)
# so it can be served locally over plain HTTP. The Vite build dynamically
# imports chunks (esm-*, worker-*, jazz_wasm-*, .wasm) referenced INSIDE the
# bundles — NOT in index.html — so a one-file mirror misses them and nginx then
# serves index.html (text/html) in their place ("'text/html' is not a valid
# JavaScript MIME type"). We crawl the asset graph transitively to closure:
# download index.html, then keep grepping every downloaded file for asset
# basenames and fetch any not yet present, until a full pass adds nothing.
set -eu
SRC="${SRC:-https://v2.inspector.jazz.tools}"
OUT=/usr/share/nginx/html
mkdir -p "$OUT/assets"
curl -fsSL "$SRC/" -o "$OUT/index.html"

changed=1
while [ "$changed" = "1" ]; do
    changed=0
    refs=$(grep -rhoE '[A-Za-z0-9_]+(-[A-Za-z0-9_]{8})?\.(js|wasm|css)' \
        "$OUT/index.html" "$OUT/assets" 2>/dev/null | sort -u || true)
    for f in $refs; do
        [ -f "$OUT/assets/$f" ] && continue
        if curl -fsSL "$SRC/assets/$f" -o "$OUT/assets/$f"; then
            # The hosted server SPA-falls-back with 200 + index.html for
            # non-existent assets, so a broad pattern match can save HTML under a
            # .js name. Reject those — keep only real assets.
            if head -c 512 "$OUT/assets/$f" | grep -qiE '<!doctype html|<html[ >]'; then
                rm -f "$OUT/assets/$f"
            else
                echo "  + assets/$f"
                changed=1
            fi
        else
            rm -f "$OUT/assets/$f"  # 4xx/5xx — not a real asset
        fi
    done
done
echo "mirror complete: $(ls "$OUT/assets" | wc -l) asset files"
