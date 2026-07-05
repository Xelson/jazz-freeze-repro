import { defineApp, schema } from 'jazz-tools'

// Fixed app id — any valid UUID; deterministic here so backend + client agree
// out of the box. Change in both `backend/.env` (JAZZ_APP_ID) and here if you
// want a different id. Consumed by `createJazzContext` / `createJazzClient` at
// runtime; `defineApp` itself takes only the tables map.
export const APP_ID = '69e59a01-5bb0-5329-b726-95019898ac78'

// Minimal single-table schema. The bug is triggered by many updates to the SAME
// row's SAME column — a deep history chain on one cell.
// `users.onlineTimeUpdatedAtMs` mirrors the shape of the mobile heartbeat
// action (`beatOnlineTime`) that surfaces the freeze in production usage.
const tables = {
	users: schema.table({
		firstName: schema.string(),
		onlineTimeMs: schema.int(),
		onlineTimeUpdatedAtMs: schema.timestamp(),
	}),
}

export const app = defineApp(tables)
