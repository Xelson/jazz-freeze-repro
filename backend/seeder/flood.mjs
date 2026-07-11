/**
 * Startup seeder. Deploys the schema + permissions to jazz-sync via the
 * jazz-tools CLI, ensures FLOOD_USERS synthetic rows exist, then updates each
 * row's `onlineTimeUpdatedAtMs` column a total of FLOOD_WRITES times.
 *
 * Every update lands as a new row-history batch on jazz-sync and gets
 * broadcast to every connected client. The result is a deep history chain on
 * a small number of rows — enough to force the `local_batch_rows`
 * `scan_history_row_batches` fallback path to burn seconds per inbound fate.
 *
 * The seeder marks completion with `${SENTINEL_DIR}/seeded` so `docker compose
 * up` after a restart doesn't re-seed on top of already-bloated state. Wipe
 * the volume (`docker compose down -v`) to force a fresh seed.
 */
import { createJazzContext } from 'jazz-tools/backend'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

import { permissions } from './permissions.ts'
import { app } from './schema.ts'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const {
	JAZZ_APP_ID,
	JAZZ_SERVER_URL,
	JAZZ_BACKEND_SECRET,
	JAZZ_ADMIN_SECRET,
	FLOOD_WRITES = '10000',
	FLOOD_PARALLEL = '25',
	FLOOD_USERS = '20',
	SENTINEL_DIR = '/state',
} = process.env

for (const [k, v] of Object.entries({ JAZZ_APP_ID, JAZZ_SERVER_URL, JAZZ_BACKEND_SECRET, JAZZ_ADMIN_SECRET })) {
	if (!v) throw new Error(`Missing env: ${k}`)
}

const totalWrites = parseInt(FLOOD_WRITES, 10)
const parallel = parseInt(FLOOD_PARALLEL, 10)
const userCount = parseInt(FLOOD_USERS, 10)

const sentinel = `${SENTINEL_DIR}/seeded`
mkdirSync(SENTINEL_DIR, { recursive: true })
if (existsSync(sentinel)) {
	console.log(`▸ sentinel present at ${sentinel} — already seeded, skipping.`)
	console.log(`  To re-seed: docker compose down -v`)
	process.exit(0)
}

// Wait for jazz-sync to answer on the unauthenticated /health endpoint.
// Compose only waits for the container to START, not for the process to serve
// requests — and on first boot jazz-sync spends ~2 minutes downloading via
// `pnpm dlx` before its own HTTP listener comes up.
console.log(`▸ waiting for jazz-sync at ${JAZZ_SERVER_URL}…`)
{
	let ok = false
	for (let i = 0; i < 180; i++) {
		try {
			const r = await fetch(`${JAZZ_SERVER_URL}/health`)
			if (r.ok) { ok = true; break }
		}
		catch {}
		await sleep(1000)
	}
	if (!ok) { console.error('jazz-sync never came up'); process.exit(1) }
}

// Deploy schema + permissions via the jazz-tools CLI. The CLI reads
// `schema.ts` / `permissions.ts` from CWD (or ./src/). We COPY both into
// /work at build time, so run the deploy from there.
console.log(`▸ deploying schema + permissions…`)
const deploy = spawnSync(
	'node',
	['/work/node_modules/jazz-tools/bin/jazz-tools.js', 'deploy'],
	{ cwd: '/work', stdio: 'inherit', env: process.env },
)
if (deploy.status !== 0) { console.error('deploy failed'); process.exit(1) }

// Open backend context and seed synthetic users. Deterministic ids so the
// seeder is idempotent — safe to re-run.
mkdirSync('/tmp/seeder-jazz', { recursive: true })

console.log(`▸ opening backend context…`)
const context = createJazzContext({
	app,
	appId: JAZZ_APP_ID,
	serverUrl: JAZZ_SERVER_URL,
	backendSecret: JAZZ_BACKEND_SECRET,
	permissions,
	driver: { type: 'persistent', dataPath: '/tmp/seeder-jazz/runtime.db' },
	env: 'prod',
	userBranch: 'main',
	tier: 'edge',
	allowLocalFirstAuth: true,
})

const db = context.asBackend()
const now = new Date()

console.log(`▸ ensuring ${userCount} synthetic user rows…`)
const userIds = []
for (let i = 0; i < userCount; i++) {
	const suffix = i.toString(16).padStart(2, '0')
	const userId = `00000000-0000-4000-8000-0000000000${suffix}`
	userIds.push(userId)
	try {
		await db.insert(app.users, {
			firstName: `Bot${i}`,
			onlineTimeMs: 0,
			onlineTimeUpdatedAtMs: now,
		}, { id: userId }).wait({ tier: 'edge' })
	}
	catch (e) {
		if (!String(e?.message ?? e).includes('already exists')) throw e
	}
}

const perUser = Math.max(1, Math.floor(totalWrites / userIds.length))
const target = perUser * userIds.length
console.log(`▸ flooding: ${perUser} writes/user × ${userIds.length} users = ${target} (parallel=${parallel})`)

const work = []
for (let k = 0; k < perUser; k++) {
	for (const uid of userIds) work.push([uid, k])
}

let done = 0
let failed = 0
const start = Date.now()

let cursor = 0
const worker = async () => {
	while (cursor < work.length) {
		const idx = cursor++
		const [uid, k] = work[idx]
		try {
			await db.update(app.users, uid, {
				onlineTimeMs: k,
				onlineTimeUpdatedAtMs: new Date(),
			}).wait({ tier: 'edge' })
		}
		catch (e) {
			failed++
			if (failed < 5) console.log(`  ⚠ ${e?.message ?? e}`)
		}
		if (++done % 500 === 0) {
			const secs = (Date.now() - start) / 1000
			console.log(`  ${done}/${target}  ${Math.round(done / secs)}/s  (${failed} failed)`)
		}
	}
}
await Promise.all(Array.from({ length: parallel }, worker))

const secs = (Date.now() - start) / 1000
console.log(`\n✔ flood done: ${done}/${target} in ${secs.toFixed(1)}s (${failed} failed)`)

// Wire chat → member → user relations so the client can query
// `app.chats.include({ chat_membersViaChat: { user: true } })` and traverse
// into each deep-history user row via an ArraySubqueryNode — the node the
// production profile showed driving scan_history_row_batches. One chat + one
// member per deep user.
console.log(`▸ creating ${userIds.length} chats + members → deep users…`)
for (let i = 0; i < userIds.length; i++) {
	const suffix = i.toString(16).padStart(2, '0')
	const chatId = `00000000-0000-4000-8001-0000000000${suffix}`
	const memberId = `00000000-0000-4000-8002-0000000000${suffix}`
	try {
		await db.insert(app.chats, { title: `Chat ${i}` }, { id: chatId }).wait({ tier: 'edge' })
		await db.insert(app.chat_members, { chatId, userId: userIds[i] }, { id: memberId }).wait({ tier: 'edge' })
	}
	catch (e) {
		if (!String(e?.message ?? e).includes('already exists')) throw e
	}
}
console.log(`✔ relations created.`)

console.log(`▸ letting fate broadcasts settle…`)
await sleep(8000)
await context.shutdown()

writeFileSync(sentinel, `${new Date().toISOString()}\nwrites=${done} failed=${failed} elapsed_s=${secs.toFixed(1)}\n`)
console.log(`▸ wrote sentinel to ${sentinel}. shutting down.`)
process.exit(0)
