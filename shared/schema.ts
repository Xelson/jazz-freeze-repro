import { defineApp, schema } from 'jazz-tools'

// Fixed app id — any valid UUID; deterministic here so backend + client agree
// out of the box. Change in both `backend/.env` (JAZZ_APP_ID) and here if you
// want a different id. Consumed by `createJazzContext` / `createJazzClient` at
// runtime; `defineApp` itself takes only the tables map.
export const APP_ID = '69e59a01-5bb0-5329-b726-95019898ac78'

// Schema mirrors the messenger's chat → members → user shape. The freeze the
// production profile captured runs through an `ArraySubqueryNode` — i.e. a
// nested `.include()` over a relation — where the *included* `users` row has a
// deep history chain (the `onlineTimeUpdatedAtMs` heartbeat). A flat query over
// `users` alone never enters that node and never scans, so a single table isn't
// enough to reproduce. We add a junction (`chat_members`) referencing both
// `chats` and `users` so the client can query
// `app.chats.include({ chat_membersViaChat: { user: true } })` and traverse
// into each deep-history user row exactly as the chat-list query does.
const tables = {
	users: schema.table({
		firstName: schema.string(),
		onlineTimeMs: schema.int(),
		onlineTimeUpdatedAtMs: schema.timestamp(),
	}),
	chats: schema.table({
		title: schema.string(),
	}),
	chat_members: schema.table({
		chatId: schema.ref('chats'),
		userId: schema.ref('users'),
	}),
}

export const app = defineApp(tables)
