#!/usr/bin/env bash
#
# wipe.sh — reset the whole repro to a clean slate in one command.
#
#   npm run wipe   (or: bash ./wipe.sh)
#
# Wipes BOTH halves of the bug's state:
#   1. The backend's jazz-sync RocksDB volume (`docker compose down -v` +
#      `up -d`, which re-runs the startup seeder against an empty store).
#   2. The iOS Simulator client's local Jazz sqlite store, if a booted
#      simulator has the app installed (best-effort — skipped on Linux/CI
#      or when no simulator is booted).
#
# The client's local store is where the interesting state actually lives
# (its history chain, built via the app's BURST button) — wiping only the
# backend leaves that chain intact and the freeze keeps reproducing.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

BUNDLE_ID="${BUNDLE_ID:-io.jazztools.freezerepro}"
COMPOSE=(docker compose -f backend/compose.yml)
[[ -f backend/.env ]] && COMPOSE+=(--env-file backend/.env)

echo "▸ Wiping backend (jazz-sync RocksDB + seeder sentinel)…"
"${COMPOSE[@]}" down -v
"${COMPOSE[@]}" up -d

echo "▸ Waiting for the startup seeder to finish…"
for _ in $(seq 1 60); do
	status="$(docker inspect -f '{{.State.Status}}' jazz-freeze-repro-seeder-1 2>/dev/null || echo missing)"
	[[ "$status" == "exited" ]] && break
	sleep 1
done
docker logs --tail 20 jazz-freeze-repro-seeder-1 2>&1 | sed 's/^/  /'

echo "▸ Wiping simulator's local Jazz store (best-effort)…"
if command -v xcrun >/dev/null 2>&1 \
	&& xcrun simctl list devices booted 2>/dev/null | grep -q '(Booted)'; then
	APP_DATA="$(xcrun simctl get_app_container booted "$BUNDLE_ID" data 2>/dev/null || true)"
	if [[ -n "$APP_DATA" && -d "$APP_DATA" ]]; then
		xcrun simctl terminate booted "$BUNDLE_ID" >/dev/null 2>&1 || true
		shopt -s nullglob
		stores=("$APP_DATA"/tmp/*.sqlite*)
		if (( ${#stores[@]} > 0 )); then
			rm -f "${stores[@]}"
			echo "  removed ${#stores[@]} file(s) from $APP_DATA/tmp"
		else
			echo "  no local store present — already clean"
		fi
		echo "  relaunch the app to start with an empty client too."
	else
		echo "  app not installed on the booted simulator — skipping"
	fi
else
	echo "  no booted iOS simulator found — skipping (Android/manual: delete the"
	echo "  app's storage yourself, or uninstall + reinstall)"
fi

echo "✔ Wipe complete."
