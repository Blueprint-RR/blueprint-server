// Who is in the game right now, as far as the server can tell: an account counts as online while
// its client keeps making requests. Kept in memory; a restart forgets it and the next heartbeat
// brings it back. Matchmaking fills in the room.
const ONLINE_FOR_MS = 120_000
const seen = new Map()

export function touchPresence(accountId, patch = {}) {
	const entry = seen.get(accountId) ?? { room: null }
	Object.assign(entry, patch, { at: Date.now() })
	seen.set(accountId, entry)
}

export function clearPresence(accountId) {
	seen.delete(accountId)
}

export function presenceOf(accountId) {
	const entry = seen.get(accountId)
	if (!entry || Date.now() - entry.at > ONLINE_FOR_MS) return null
	return entry
}

export function onlineAccountIds() {
	const cutoff = Date.now() - ONLINE_FOR_MS
	return [...seen.entries()].filter(([, entry]) => entry.at >= cutoff).map(([id]) => id)
}
