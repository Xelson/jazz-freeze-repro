import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SafeAreaView, ScrollView, StatusBar, StyleSheet, Text, TouchableOpacity } from 'react-native'

import { app, getJazz, SYNC_URL } from './src/jazz'

// The RN client itself has to author the writes for the freeze to surface — a
// server-side flooder produces broadcast fates that a receiving client handles
// on an indexed fast path. The bug manifests in the AUTHOR whose local history
// chain on one row grows deep enough that each new append walks the whole tail.
//
// Original real-world trigger: mobile heartbeat writing `onlineTimeUpdatedAtMs`
// on the user's own row every ~15 s. Overnight (~8 h → ~2000 writes) is enough
// to push the app into multi-second UI stalls, and the worst stalls hit on the
// NEXT cold start / reconnect, when the runtime has to replay the whole backlog
// before the first read/write resolves. RECONNECT below reproduces that without
// needing to kill and relaunch the app from outside.
const TARGET_USER_ID = '00000000-0000-4000-8000-000000000000'
const HEARTBEAT_INTERVAL_MS = 3_000
const BURST_WRITES = 3_000
const BURST_CONCURRENCY = 20
const BURST_STATUS_EVERY = 250
const STALL_THRESHOLD_MS = 300

type Sample = {
	kind: 'read' | 'write' | 'burst' | 'reconnect'
	ms: number
	stall: boolean
	at: number
	label?: string
}

export default function App() {
	const [running, setRunning] = useState(false)
	const [status, setStatus] = useState('idle')
	const [samples, setSamples] = useState<Sample[]>([])
	const [maxStall, setMaxStall] = useState(0)
	const [bursting, setBursting] = useState(false)
	const [liveElapsedMs, setLiveElapsedMs] = useState<number | null>(null)
	const [uptimeMs, setUptimeMs] = useState(0)
	const [maxFreezeMs, setMaxFreezeMs] = useState(0)
	const dbRef = useRef<Awaited<ReturnType<typeof getJazz>>['db'] | null>(null)

	const addSample = useCallback((s: Sample) => {
		setSamples((prev) => [s, ...prev].slice(0, 200))
		if (s.stall) setMaxStall((m) => Math.max(m, s.ms))
	}, [])

	// Ticks `liveElapsedMs` every 100 ms while `active` is true, so a hung await
	// shows up as a climbing counter in the UI instead of a frozen status line —
	// the whole point of this app is to make a multi-second freeze VISIBLE while
	// it's happening, not just report it after the fact.
	const withLiveTimer = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
		const start = Date.now()
		setLiveElapsedMs(0)
		const id = setInterval(() => setLiveElapsedMs(Date.now() - start), 100)
		try {
			return await fn()
		}
		finally {
			clearInterval(id)
			setLiveElapsedMs(null)
		}
	}, [])

	const ensureDb = useCallback(async () => {
		if (dbRef.current !== null) return dbRef.current
		const { db } = await getJazz()
		await db.all(app.users.limit(1000), { tier: 'edge' })
		dbRef.current = db
		return db
	}, [])

	// Free-running wall-clock timer, independent of any jazz operation. Ticks
	// every 100 ms from mount. When the JS thread is blocked — e.g. QueryManager
	// settling a deep-history row on load — the interval physically cannot fire,
	// so the gap between two ticks balloons; `maxFreezeMs` records the worst gap.
	// This makes a load-time freeze VISIBLE and quantified with no button press,
	// exactly like the real app: open against an already-deep store and the UI
	// timer stalls for seconds while the first query settles.
	useEffect(() => {
		const start = Date.now()
		let last = start
		const id = setInterval(() => {
			const now = Date.now()
			const gap = now - last
			if (gap > 250) setMaxFreezeMs((m) => Math.max(m, gap))
			last = now
			setUptimeMs(now - start)
		}, 100)
		return () => clearInterval(id)
	}, [])

	// Auto-SUBSCRIBE on mount — NOT a one-shot read. `db.subscribeAll` opens a
	// LIVE query that settles reactively. Unlike `db.all().wait()` (async, and on
	// alpha.53 handled off the JS thread), a subscription's settle runs the
	// QueryManager → settle_with_context → scan_history_row_batches path
	// synchronously on the JS thread — exactly what the real app hit via its
	// reatom cached queries. Over a deep-history row that scan blocks the thread,
	// so the free-running timer above stalls on the initial settle (and again on
	// every re-settle the heartbeat triggers).
	useEffect(() => {
		let unsub: (() => void) | null = null
		void (async () => {
			setStatus('subscribing (live query, settling deep rows)…')
			try {
				const { db } = await getJazz()
				dbRef.current = db
				// Query mirrors the messenger's chat-list: chats → members → the deep
				// `users` row, via a nested `.include()`. This is the path that enters
				// ArraySubqueryNode and scans scan_history_row_batches over the deep
				// included row — unlike a flat `users` query, which never scans.
				unsub = db.subscribeAll(
					app.chats.include({ chat_membersViaChat: { user: true } }),
					(delta) => setStatus(`subscription live • ${delta.all.length} chats (deep users included)`),
					{ tier: 'edge' },
				)
			}
			catch (e) {
				setStatus(`SUBSCRIBE ERROR ${(e as Error)?.message ?? String(e)}`)
			}
		})()
		return () => { if (unsub !== null) unsub() }
	}, [])

	// Heartbeat loop — same shape as the mobile app's `beatOnlineTime` action,
	// just at a 3 s cadence instead of 15 s so degradation shows up faster.
	useEffect(() => {
		if (!running) return
		let cancelled = false
		let intervalId: ReturnType<typeof setInterval> | null = null

		setStatus('connecting…')
		void (async () => {
			try {
				const db = await withLiveTimer(ensureDb)
				if (cancelled) return
				setStatus('connected • idle')

				const tick = async () => {
					if (cancelled) return
					try {
						const w0 = Date.now()
						await withLiveTimer(() => db
							.update(app.users, TARGET_USER_ID, {
								onlineTimeMs: w0 % 1_000_000,
								onlineTimeUpdatedAtMs: new Date(),
							})
							.wait({ tier: 'edge' }))
						const wms = Date.now() - w0
						addSample({ kind: 'write', ms: wms, stall: wms > STALL_THRESHOLD_MS, at: w0 })

						const r0 = Date.now()
						await withLiveTimer(() => db.all(app.users.limit(1000), { tier: 'edge' }))
						const rms = Date.now() - r0
						addSample({ kind: 'read', ms: rms, stall: rms > STALL_THRESHOLD_MS, at: r0 })

						setStatus(`running • write ${wms} ms • read ${rms} ms`)
					}
					catch (e) {
						setStatus(`TICK ERROR ${(e as Error)?.message ?? String(e)}`)
					}
				}

				tick()
				intervalId = setInterval(tick, HEARTBEAT_INTERVAL_MS)
			}
			catch (e) {
				setStatus(`INIT ERROR ${(e as Error)?.message ?? String(e)}`)
			}
		})()

		return () => {
			cancelled = true
			if (intervalId !== null) clearInterval(intervalId)
		}
	}, [running, addSample, ensureDb, withLiveTimer])

	// BURST: hammer the same row with a pool of concurrent writers at
	// `tier: 'edge'` (local-only confirmation, no network round trip) so the
	// wall-clock cost is dominated by the LOCAL history-chain scan itself — the
	// actual bug — rather than network latency. Each write still appends to the
	// local `history:users:<id>` chain; the growing per-write cost as that chain
	// deepens is what eventually pushes rows into the broken state.
	const runBurst = useCallback(async () => {
		if (bursting) return
		setBursting(true)
		setStatus(`bursting 0/${BURST_WRITES}…`)
		try {
			const db = await ensureDb()
			const start = Date.now()
			let completed = 0
			let cursor = 0

			const worker = async () => {
				while (cursor < BURST_WRITES) {
					const i = cursor++
					const w0 = Date.now()
					await db
						.update(app.users, TARGET_USER_ID, {
							onlineTimeMs: i,
							onlineTimeUpdatedAtMs: new Date(),
						})
						.wait({ tier: 'edge' })
					const wms = Date.now() - w0
					if (wms > STALL_THRESHOLD_MS) {
						addSample({ kind: 'burst', ms: wms, stall: true, at: w0, label: `#${i}` })
					}
					completed++
					if (completed % BURST_STATUS_EVERY === 0 || completed === BURST_WRITES) {
						const rate = (completed / ((Date.now() - start) / 1000)).toFixed(0)
						setStatus(`bursting ${completed}/${BURST_WRITES} • ${rate}/s • last ${wms} ms`)
					}
				}
			}

			await Promise.all(Array.from({ length: BURST_CONCURRENCY }, worker))

			const secs = ((Date.now() - start) / 1000).toFixed(1)
			setStatus(`burst done: ${BURST_WRITES} writes in ${secs}s`)
		}
		catch (e) {
			setStatus(`BURST ERROR ${(e as Error)?.message ?? String(e)}`)
		}
		finally {
			setBursting(false)
		}
	}, [bursting, ensureDb, addSample])

	return (
		<SafeAreaView style={styles.root}>
			<StatusBar barStyle="light-content" />
			<Text style={styles.h1}>jazz-freeze repro</Text>
			<Text style={styles.hint}>Sync: {SYNC_URL}</Text>
			<Text style={styles.hint}>Target row: {TARGET_USER_ID.slice(0, 8)}…</Text>
			<Text style={styles.hint}>Heartbeat interval: {HEARTBEAT_INTERVAL_MS / 1000} s</Text>

			<Text style={styles.uptime}>⏱ uptime {(uptimeMs / 1000).toFixed(1)}s</Text>
			<Text style={styles.freeze}>max freeze on timer: {maxFreezeMs} ms</Text>

			<TouchableOpacity
				onPress={() => setRunning((r) => !r)}
				style={[styles.button, running ? styles.buttonStop : styles.buttonStart]}
			>
				<Text style={styles.buttonText}>{running ? 'STOP heartbeat' : 'START heartbeat'}</Text>
			</TouchableOpacity>

			<TouchableOpacity
				onPress={runBurst}
				disabled={bursting}
				style={[styles.button, bursting ? styles.buttonDisabled : styles.buttonBurst]}
			>
				<Text style={styles.buttonText}>
					{bursting ? 'BURSTING…' : `BURST ${BURST_WRITES} writes`}
				</Text>
			</TouchableOpacity>

			<Text style={styles.status}>{status}</Text>
			{liveElapsedMs !== null && (
				<Text style={styles.liveTimer}>
					⏱ {(liveElapsedMs / 1000).toFixed(1)}s and counting…
				</Text>
			)}
			<Text style={styles.maxStall}>max stall so far: {maxStall} ms</Text>

			<ScrollView style={styles.log} contentContainerStyle={{ paddingBottom: 40 }}>
				{samples.map((s) => (
					<Text
						key={`${s.at}-${s.kind}-${s.label ?? ''}`}
						style={[styles.sample, s.stall ? styles.stall : null]}
					>
						{formatTime(s.at)} {kindGlyph(s.kind)} {s.ms.toString().padStart(6, ' ')} ms{s.stall ? ' ← STALL' : ''}{s.label ? ` (${s.label})` : ''}
					</Text>
				))}
			</ScrollView>
		</SafeAreaView>
	)
}

function kindGlyph(k: Sample['kind']) {
	if (k === 'write') return 'W'
	if (k === 'read') return 'R'
	if (k === 'reconnect') return 'C'
	return 'B'
}

function formatTime(ts: number) {
	const d = new Date(ts)
	return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}`
}

const styles = StyleSheet.create({
	root: {
		flex: 1,
		backgroundColor: '#0b0b10',
		paddingHorizontal: 16,
		paddingTop: 20,
	},
	h1: {
		color: '#fff',
		fontSize: 22,
		fontWeight: '700',
		marginBottom: 4,
	},
	hint: {
		color: '#7c7f88',
		fontSize: 12,
		marginBottom: 2,
	},
	button: {
		marginTop: 12,
		paddingVertical: 14,
		paddingHorizontal: 20,
		borderRadius: 10,
		alignItems: 'center',
	},
	buttonStart: { backgroundColor: '#3f7dff' },
	buttonStop: { backgroundColor: '#ff4d4f' },
	buttonBurst: { backgroundColor: '#ffb020' },
	buttonReconnect: { backgroundColor: '#8a5cf6' },
	buttonDisabled: { backgroundColor: '#3a3d47' },
	buttonText: {
		color: '#fff',
		fontSize: 16,
		fontWeight: '600',
	},
	status: {
		color: '#c8ccd4',
		marginTop: 14,
		fontSize: 13,
	},
	liveTimer: {
		color: '#ff8a3d',
		marginTop: 6,
		fontSize: 15,
		fontWeight: '700',
	},
	uptime: {
		color: '#4ade80',
		marginTop: 10,
		fontSize: 26,
		fontWeight: '800',
		fontVariant: ['tabular-nums'],
	},
	freeze: {
		color: '#ff4d4f',
		marginTop: 2,
		fontSize: 15,
		fontWeight: '700',
	},
	maxStall: {
		color: '#ffb020',
		marginTop: 6,
		fontSize: 13,
		fontWeight: '600',
	},
	log: {
		flex: 1,
		marginTop: 12,
		backgroundColor: '#141621',
		borderRadius: 8,
		padding: 10,
	},
	sample: {
		color: '#a1a5b0',
		fontFamily: 'Menlo',
		fontSize: 12,
	},
	stall: {
		color: '#ff4d4f',
		fontWeight: '700',
	},
})
