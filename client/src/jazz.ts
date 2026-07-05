import type { AuthSecretStore } from 'jazz-tools'
import { createJazzClient } from 'jazz-tools/react-native'

import { app, APP_ID } from '../../shared/schema'
import { permissions } from '../../shared/permissions'

// Sync WS endpoint. Override via a launch-time constant if you deploy the
// backend anywhere other than an iOS-sim host. `10.0.2.2` is the Android-
// emulator loopback; iOS simulators can reach the host at `localhost`.
export const SYNC_URL =
	process.env.EXPO_PUBLIC_JAZZ_SYNC_URL ?? 'ws://localhost:9060'

// Minimal AuthSecretStore backed by expo-secure-store. jazz-rn needs SOME
// keystore even for anonymous local-first sessions — this is the cheapest.
const SECRET_KEY = 'jazz-freeze-repro.secret.v1'

class SecureAuthSecretStore implements AuthSecretStore {
	private store: Promise<typeof import('expo-secure-store')> | null = null
	private getStore() {
		this.store ??= import('expo-secure-store')
		return this.store
	}
	async loadSecret() {
		const s = await this.getStore()
		return await s.getItemAsync(SECRET_KEY)
	}
	async saveSecret(secret: string) {
		const s = await this.getStore()
		await s.setItemAsync(SECRET_KEY, secret, {
			keychainAccessible: s.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
		})
	}
	async clearSecret() {
		const s = await this.getStore()
		await s.deleteItemAsync(SECRET_KEY)
	}
	async getOrCreateSecret() {
		const existing = await this.loadSecret()
		if (existing) return existing
		// `crypto.randomUUID()` isn't part of the RN polyfill; use getRandomValues
		// (from `react-native-get-random-values`) directly.
		const bytes = new Uint8Array(32)
		crypto.getRandomValues(bytes)
		const fresh = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
		await this.saveSecret(fresh)
		return fresh
	}
}

let cached: ReturnType<typeof createJazzClient> | null = null

const openClient = () => createJazzClient({
	app,
	appId: APP_ID,
	serverUrl: SYNC_URL,
	permissions,
	authSecretStore: new SecureAuthSecretStore(),
	env: 'prod',
	userBranch: 'main',
	tier: 'edge',
	allowLocalFirstAuth: true,
})

/**
 * One-shot jazz-rn client. `createJazzClient` returns a Promise that resolves
 * once the WS is up and the local-first session is materialised — reuse the
 * same promise across every call so multiple consumers share one connection.
 */
export function getJazz(): ReturnType<typeof createJazzClient> {
	cached ??= openClient()
	return cached
}

/**
 * Tears down the current client and opens a fresh one — the same WS handshake
 * and fate-replay path a real app cold start takes. This is the fast repro
 * trigger once a row's history chain is already deep (built once via the
 * BURST button): a fresh connection has to reconcile the whole backlog before
 * the first `db.all`/`db.update` resolves, which is exactly where the
 * multi-second `local_batch_rows` stall shows up — no need to relaunch the
 * whole app from outside.
 */
export async function reconnectJazz(): Promise<ReturnType<typeof createJazzClient>> {
	const previous = cached
	cached = null
	if (previous !== null) {
		try {
			const client = await previous
			await client.shutdown()
		}
		catch {
			// Ignore shutdown errors on a connection we're discarding anyway.
		}
	}
	cached = openClient()
	return cached
}

export { app, APP_ID } from '../../shared/schema'
