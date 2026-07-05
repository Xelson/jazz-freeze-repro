# Backend — jazz-sync + inspector + startup seeder

Self-contained docker-compose stack. Boots a stock `jazz-tools@2.0.0-alpha.51`
sync server and mirrors the standalone data-explorer for browsing state. The
startup seeder only **creates** a handful of user rows — it does not flood
them with writes. See the root [README](../README.md#why-the-author-freezes-not-a-passive-receiver)
for why: the history-chain buildup that triggers the freeze has to be
authored by the client itself (the `BURST` button in `../client`), not the
server — a device only pays the `local_batch_rows` cost for chains it wrote,
not for fates it merely received from someone else's writes.

## Run

```bash
cp .env.example .env             # generate secrets: openssl rand -hex 32
docker compose up -d
docker compose logs -f seeder    # exits almost instantly (~20 rows created)
```

Once the seeder logs `wrote sentinel … shutting down.` everything is ready.

- Inspector: http://localhost:${INSPECTOR_PORT:-9061} (point it at
  `http://localhost:${JAZZ_SYNC_PORT:-9060}` in the "Custom sync server" input).
- Sync WS endpoint: `ws://<host>:${JAZZ_SYNC_PORT:-9060}` (or `http://…` — the
  jazz-tools client handles the upgrade).

## Reset

From the repo root, `npm run wipe` resets this AND the client's local store
in one command. To wipe just this backend:

```bash
docker compose down -v           # wipes jazz-data + seeder-state volumes
docker compose up -d             # fresh seeder run against the empty store
```

## Tuning

See comments in [.env.example](./.env.example):

- `FLOOD_USERS` — rows to create (default 20). The client targets the first
  one (`00000000-0000-4000-8000-000000000000`).
- `FLOOD_WRITES` / `FLOOD_PARALLEL` — left tiny by default (one write per
  row, just to exercise the write path). Bump these if you also want to
  pre-dirty the SERVER's own RocksDB history independently of the client
  demo — that reproduces the same fallback from the server's side (see the
  "real numbers" section in the root README for what that looks like:
  20+ second stalls on unrelated HTTP endpoints, 100% CPU, ~5.8 GB block-IO
  against a 79 MB on-disk store).

## Ports

Defaults:

- `9060` → `jazz-sync` WebSocket + HTTP admin
- `9061` → `inspector` (nginx)

Volume mounts:

- `jazz-data` → the sync server's RocksDB. Grows unbounded under sustained
  heartbeats — inspect with `docker volume inspect jazz-freeze-repro_jazz-data`.
- `seeder-state` → a one-line sentinel that stops the seeder from re-running
  on top of already-seeded state.
