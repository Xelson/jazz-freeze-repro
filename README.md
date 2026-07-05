# jazz-freeze-repro

Standalone reproduction of a multi-second (observed up to **103 s**) freeze in
`jazz-tools@2.0.0-alpha.51`, caused by an unindexed fallback scan
(`local_batch_rows` → `scan_row_locators` → `scan_history_row_batches`) that
fires whenever the runtime's three indexed fast paths miss for an inbound
batch fate. Reproduces on the sync server AND on any `jazz-rn` client — same
Rust core, same code path, every storage backend (RocksDB, SQLite, IndexedDB,
in-memory).

## The bug

A row updated many times accumulates a deep history chain. Processing a
settled batch fate for that row (`apply_received_batch_fate` in
`runtime_core/ticks.rs`) tries three indexed lookups first:

1. Sealed submission — `load_row_locator` + `scan_history_row_batches` per
   member (hits for local writes the current device just authored).
2. `local_batch_record_cache` — in-memory, keyed by batch_id.
3. `load_local_batch_record` — on-disk record.

If **all three miss** — which happens on every reconnect once a batch's local
record has been retired (`retire_settled_batch`), or for any remote-authored
fate a device hasn't cached — the runtime falls through to the **unindexed
global fallback**: `scan_row_locators()` walks every row locator, and for
each one `scan_history_row_batches()` decodes the row's *entire* history
looking for the matching batch_id. Cost is `O(rows × history_versions)` **per
fate**, and it runs synchronously inside the tick that also drives sync
message dispatch — freezing the JS thread on RN, and the whole event loop
(including ambient HTTP handlers) on the sync server.

The `kv` table backing this (`WITHOUT ROWID`, PK on `key` only, zero secondary
indexes) makes "scan every row" completely literal — the scan is a plain
`SELECT key, value FROM kv WHERE key >= ?1 AND key < ?2 ORDER BY key`.

### Why the AUTHOR freezes, not a passive receiver

Only the device that keeps piling writes onto its own row pays this cost
repeatedly — each new local write eventually needs to reconcile a fate whose
local record already got retired, walking the ever-deepening chain. A device
that only *receives* someone else's writes over a shared chat/table doesn't
build up the same local history depth on rows it didn't author, so it doesn't
trip the fallback nearly as often. This matches what we saw in production: an
iOS Simulator left open overnight (writing a `beatOnlineTime` heartbeat every
15 s into its own row) froze — and, being connected to the same shared sync
server, also degraded it for everyone — while a second physical device in the
same chat, which only *read* that peer's presence updates, stayed fine.

### Real numbers from this repro

Burst: 8 000 client-authored writes to a single row (`tier: 'edge'`, 20-way
concurrency). Then **RECONNECT** (tear down + reopen the client — same
fate-replay path as an app cold start):

```
reconnect                    103171 ms   ← STALL
next tick (3s later)          88113 ms   ← STALL
next tick                     73111 ms   ← STALL
next tick                     58111 ms   ← STALL
next tick                       880 ms   ← STALL
… converges back to ~1-3 ms once the backlog drains
```

Same mechanism observed independently on the sync server itself, mid-flood:
`GET /schema/<hash>` (an unrelated, unauthenticated endpoint) — `latency=20710
ms`; container CPU pinned at 100%; `reaped stale disconnected clients` logged
right after (clients timed out while the event loop was blocked); ~5.8 GB
cumulative block-IO read against a 79 MB on-disk store.

## Upstream tracking

- **garden-co/jazz#880** (open draft) — gates `scan_row_locators` behind an
  indexed-ownership check, but **only on the startup/Rejected-fate replay
  path**. Does not touch `apply_received_batch_fate`'s confirmed-tier
  fallback, which is what this repro exercises — the freeze reproduces at
  full strength even with #880 conceptually applied.
- **garden-co/jazz#1003** (closed, unmerged) — same underlying issue via a
  different path (batched lookups in reconciliation).
- **garden-co/jazz#759** — "budget remote sync ticks"; adjacent (throttles
  `batched_tick` frequency) but doesn't address the fallback's cost model.

## Layout

```
jazz-freeze-repro/
├── wipe.sh, package.json   # `npm run wipe` — one-command full reset (backend + client)
├── backend/                # docker compose: jazz-sync + inspector + minimal startup seeder
│   ├── compose.yml
│   ├── .env.example
│   ├── seeder/             # creates N user rows on first boot (no flooding — see below)
│   └── inspector/          # mirrored v2.inspector.jazz.tools, served over plain HTTP
├── client/                 # Expo/RN bare app using jazz-rn — BURST + RECONNECT buttons
│   ├── App.tsx
│   └── src/jazz.ts
└── shared/                 # schema.ts + permissions.ts imported by both sides
```

The seeder only **creates** rows — it does not flood them. The history chain
that triggers the freeze has to be authored by the client itself (see "Why
the AUTHOR freezes" above), so building it is the client's `BURST` button, not
a server-side script.

## Quick start

```bash
# 1. Backend
cd backend
cp .env.example .env
$EDITOR .env    # set JAZZ_BACKEND_SECRET / JAZZ_ADMIN_SECRET: openssl rand -hex 32
docker compose up -d
docker compose logs -f seeder     # exits almost instantly — just creates rows

# 2. Client (iOS)
cd ../client
pnpm install
pnpm prebuild      # generates ios/ — see client/README.md for required config-plugin setup
pnpm ios
```

In the app:

1. **BURST 8000 writes** — the client hammers one row with concurrent local
   writes. Watch the writes/sec figure in the status line degrade as the
   chain deepens — that degradation IS the bug.
2. **RECONNECT (fast repro trigger)** — tears down and reopens the client
   connection. The live "⏱ Xs and counting…" counter shows the freeze
   happening in real time instead of a dead UI.
3. **START heartbeat** — resumes a 3 s write/read loop; stalls keep showing
   up in the log (`W`/`R` rows tagged `← STALL`) until the backlog drains.

## Reset between runs

```bash
npm run wipe
```

Wipes the backend's RocksDB volume AND the iOS Simulator client's local Jazz
store in one shot (best-effort on the client side — skipped if no simulator
is booted). See `wipe.sh` for what it does under the hood.

## Tuning

`backend/.env.example` — `FLOOD_USERS` (rows created, default 20).
`client/App.tsx` — `HEARTBEAT_INTERVAL_MS` (3 s), `BURST_WRITES` (8 000),
`BURST_CONCURRENCY` (20), `STALL_THRESHOLD_MS` (300 ms, controls what counts
as a "stall" in the log).
