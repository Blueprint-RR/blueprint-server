// Who is in the game right now, and which room instance they are in. Kept in memory: a restart forgets
// it, and each client's next heartbeat or matchmake puts it back. An account counts as online while its
// client keeps making requests.
import { randomUUID } from 'node:crypto'

const ONLINE_FOR_MS = 120_000
const seen = new Map()       // accountId -> presence
const instances = new Map()  // roomInstanceId -> instance
let lastInstanceId = 1_000_000

export function touchPresence(accountId, patch = {}) {
	const entry = seen.get(accountId) ?? {
		roomInstance: null, statusVisibility: 0, deviceClass: 0, vrMovementMode: 1, platform: 0, appVersion: null, loginLock: undefined,
	}
	Object.assign(entry, patch, { at: Date.now() })
	seen.set(accountId, entry)
	return entry
}

export function clearPresence(accountId) {
	seen.delete(accountId)
}

/**
 * Shows the player as gone now (their game closed without logging out), without forgetting where they were:
 * if the game is in fact still running, its next heartbeat brings them back in the same room. Forgetting the
 * room would make that heartbeat read as out of sync, and the game would send them to their dorm.
 */
export function expirePresence(accountId) {
	const entry = seen.get(accountId)
	if (entry) entry.at = 0
}

export function presenceOf(accountId) {
	const entry = seen.get(accountId)
	if (!entry || Date.now() - entry.at > ONLINE_FOR_MS) return null
	return { ...entry, room: entry.roomInstance ? entry.roomInstance.name.replace(/^[\^@]/, '') : null }
}

export function onlineAccountIds() {
	const cutoff = Date.now() - ONLINE_FOR_MS
	return [...seen.entries()].filter(([, entry]) => entry.at >= cutoff).map(([id]) => id)
}

/** Who is in an instance right now. */
export function playersIn(roomInstanceId) {
	return onlineAccountIds().filter((id) => seen.get(id)?.roomInstance?.roomInstanceId === roomInstanceId)
}

// ---- room instances: one live copy of a room that players share ----

export function createInstance(fields) {
	const instance = {
		roomInstanceId: ++lastInstanceId,
		photonRoomId: randomUUID(),
		eventId: 0,
		clubId: 0,
		roomCode: '',
		isFull: false,
		isInProgress: false,
		EncryptVoiceChat: false,
		createdAt: new Date().toISOString(),
		...fields,
	}
	instances.set(instance.roomInstanceId, instance)
	return instance
}

export const getInstance = (id) => instances.get(Number(id)) ?? null

/** A public instance of this subroom with room left, other than the one the player is already in. */
export function joinableInstance(roomId, subRoomId, excludeId) {
	for (const instance of instances.values()) {
		if (instance.roomId !== roomId || instance.subRoomId !== subRoomId || instance.isPrivate) continue
		if (instance.roomInstanceId === excludeId) continue
		const count = playersIn(instance.roomInstanceId).length
		if (instance.maxCapacity > 0 && count >= instance.maxCapacity) continue
		return instance
	}
	return null
}

/** The private instance an owner uses for a room (their dorm), if there is one. */
export function ownedInstance(roomId, ownerId) {
	for (const instance of instances.values()) if (instance.roomId === roomId && instance.ownerAccountId === ownerId) return instance
	return null
}

export const allInstances = () => [...instances.values()].map((i) => ({ ...i, players: playersIn(i.roomInstanceId) }))

// Instances nobody has been in for a while are dropped.
setInterval(() => {
	const busy = new Set(onlineAccountIds().map((id) => seen.get(id)?.roomInstance?.roomInstanceId))
	const cutoff = Date.now() - 10 * 60_000
	for (const [id, instance] of instances) if (!busy.has(id) && Date.parse(instance.createdAt) < cutoff) instances.delete(id)
}, 60_000).unref()
