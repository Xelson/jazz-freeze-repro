# Client — Expo/RN burst + reconnect repro

Bare Expo app using `jazz-rn` (alpha.51) against the seeded backend. Three
buttons:

- **BURST 8000 writes** — hammers one row (`00000000-…-000000000000`, created
  by the backend seeder) with 20 concurrent local writes at
  `tier: 'edge'` (no network round trip — isolates the LOCAL history-chain
  scan cost, which is the actual bug). Watch the writes/sec figure in the
  status line degrade as the chain deepens.
- **RECONNECT (fast repro trigger)** — tears down and reopens the jazz-rn
  client. Same fate-replay path a real cold start takes; once the burst has
  built a deep enough chain this is the fastest way to see the freeze (we
  observed **103 s** on the first reconnect after an 8 000-write burst). A
  live "⏱ Xs and counting…" timer ticks during any in-flight operation so the
  freeze is visible in real time, not just after the fact.
- **START heartbeat** — a 3 s write+read loop, same shape as the mobile app's
  `beatOnlineTime` presence action that surfaces this in production (there it
  was a 15 s interval; 3 s here just makes degradation visible faster).

## Prerequisites

- Xcode ≥ 16 with iOS simulator installed (Android untested — the RN bridge
  quirks below were only verified on iOS).
- Node ≥ 22, `pnpm`.
- **The backend running** — see [`../backend/README.md`](../backend/README.md).

## Setup notes (read before `expo prebuild`)

Getting `jazz-rn` to boot on a fresh Expo/RN 0.85 + React 19 project required
three non-default settings, all already wired into `app.json` /
`package.json` in this repo — listed here because omitting any one of them
reproduces a **different**, unrelated crash that has nothing to do with the
bug this repo is about:

1. **`react` must exactly match `react-native`'s bundled `react-native-renderer`
   version** (currently pinned to `19.2.3`). A mismatch throws `Incompatible
   React versions` at runtime, not at install/build time.
2. **Bridgeless mode (New Architecture) must be disabled**, even though
   `newArchEnabled: true` stays on for Fabric/TurboModules elsewhere. See
   `plugins/with-bridgeless-disabled.js` — a config plugin that overrides
   `bridgelessEnabled()` in `AppDelegate.swift` to return `false`. Without it,
   the app throws `new NativeEventEmitter() requires a non-null argument` on
   first launch, before any of our code runs.
3. **Hermes v1 + build-React-Native-from-source**, via `expo-build-properties`
   (`useHermesV1: true`, `buildReactNativeFromSource: true` for both
   platforms). Skipping this reproduces the same `NativeEventEmitter` crash as
   above even with bridgeless disabled — both are needed together.

These three came directly from diffing against a known-working RN/jazz-rn app
(the mobile app this bug was originally found in); if you're integrating
jazz-rn into your own project and hit either crash, check these first.

## Point at the backend

Default sync URL is `ws://localhost:9060`. On an iOS simulator that reaches
your Mac's host directly — no change needed if the backend is on the same
machine. Otherwise:

```bash
export EXPO_PUBLIC_JAZZ_SYNC_URL=ws://<host>:9060
```

## Run (iOS)

```bash
pnpm install
pnpm prebuild            # expo prebuild --clean — regenerates ios/ every time
pnpm ios                 # builds + boots on the currently-booted simulator
```

First build compiles React Native from source (per the Hermes v1 setting
above) — expect 15-25 minutes. Subsequent `pnpm ios` runs are incremental.

## What to expect

1. Tap **BURST 8000 writes**. Status line shows `bursting N/8000 • Rate/s •
   last Xms` — watch the rate drop as the row's history chain deepens. This
   alone can take a few minutes; it's building the "dirty" state, not
   demonstrating the freeze yet.
2. Tap **RECONNECT (fast repro trigger)**. The live timer starts ticking —
   this is the freeze happening. It resolved at 103 s in our run; yours may
   differ based on burst size and host machine speed.
3. Tap **START heartbeat** to keep generating fresh fates every 3 s and watch
   further stalls cascade in the log (tagged `← STALL`) as the backlog drains.

## Reset

From the repo root: `npm run wipe` — resets the backend AND this client's
local Jazz sqlite store together. Relaunch the app afterward.

## Notes

- `src/jazz.ts` uses `expo-secure-store` for the jazz-rn local-first auth
  secret. `npm run wipe` (or `xcrun simctl erase booted`) clears identity too.
- `shared/schema.ts` + `shared/permissions.ts` live one level up from this
  package — Metro is configured to watch the workspace root
  (`metro.config.js`).
