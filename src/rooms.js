// Rooms: the official ones (seeded from static/ImportRooms.json, RecFlare's capture of the 2023 set)
// and every player's own dorm. Each room is kept whole as the PascalCase record the game reads, with
// its subrooms inside it. Subroom ids come from one global sequence, never per room.
import { db, now, transaction } from './db.js'
import { staticJson } from './config.js'

export const ACCESSIBILITY = { Private: 0, Public: 1, Unlisted: 2 }
export const ROLE = { None: 0, Host: 10, Moderator: 20, CoOwner: 30, Creator: 255 }
const DORM_TEMPLATE_ID = 1
const FIRST_PLAYER_ROOM_ID = 1000 // player rooms never collide with an official room added later

// ---- seeding ----

{
	const have = db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n
	if (have === 0) {
		const seed = staticJson('ImportRooms.json')
		transaction(() => {
			const insert = db.prepare('INSERT INTO rooms (id, name, creator_id, is_dorm, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
			for (const room of seed) {
				room.CreatorAccountId ??= 1
				insert.run(room.RoomId, room.Name, room.CreatorAccountId, room.IsDorm ? 1 : 0, JSON.stringify(room), room.CreatedAt ?? now())
			}
		})
	}
}

// ---- reading ----

const ZERO_STATS = { CheerCount: 0, FavoriteCount: 0, VisitorCount: 0, VisitCount: 0 }

/** The record as the game reads it: stats filled in, every subroom carrying a CurrentSave key. */
function hydrate(row) {
	if (!row) return null
	const room = JSON.parse(row.data)
	const counts = db
		.prepare('SELECT COALESCE(SUM(cheered), 0) AS cheers, COALESCE(SUM(favorited), 0) AS favorites FROM room_interactions WHERE room_id = ?')
		.get(row.id)
	room.Stats = { ...ZERO_STATS, ...(room.Stats ?? {}), CheerCount: counts.cheers, FavoriteCount: counts.favorites, VisitCount: row.visits }
	room.SubRooms = (room.SubRooms ?? []).map((sub) => ({ CurrentSave: null, ...sub }))
	room.BoostCount ??= 0
	room.CurrentSnapshotId ??= null
	room.CCU ??= null
	room.Tags ??= []
	room.Roles ??= []
	room.RankingContext ??= ''
	return room
}

export const getRoomById = (id) => hydrate(db.prepare('SELECT * FROM rooms WHERE id = ?').get(id))
export const getRoomByName = (name) => hydrate(db.prepare('SELECT * FROM rooms WHERE name = ?').get(String(name).replace(/^[\^@]/, '')))

/** By id when the key is a number, otherwise by name. */
export function findRoom(key) {
	const id = Number(key)
	return Number.isSafeInteger(id) && String(key).trim() !== '' ? getRoomById(id) : getRoomByName(key)
}

export function getRoomsByIds(ids) {
	return ids.map(getRoomById).filter(Boolean)
}

/** Rooms that show in browse lists: published, not dorms, not flagged out of lists. */
export function listableRooms() {
	return db
		.prepare('SELECT * FROM rooms WHERE is_dorm = 0 ORDER BY visits DESC, id')
		.all()
		.map(hydrate)
		.filter((r) => r.Accessibility === ACCESSIBILITY.Public && !r.ExcludeFromLists)
}

export function searchRooms(query) {
	const q = String(query ?? '').trim().replace(/^#/, '').toLowerCase()
	if (!q) return []
	return listableRooms().filter((r) => !r.ExcludeFromSearch && (r.Name.toLowerCase().includes(q) || (r.Tags ?? []).some((t) => String(t.Tag ?? t).toLowerCase().includes(q))))
}

export const roomsCreatedBy = (accountId) => db.prepare('SELECT * FROM rooms WHERE creator_id = ? ORDER BY id').all(accountId).map(hydrate)

export function recordVisit(roomId, accountId) {
	db.prepare('UPDATE rooms SET visits = visits + 1 WHERE id = ?').run(roomId)
	if (accountId) {
		db.prepare(
			'INSERT INTO room_interactions (account_id, room_id, last_visited_at) VALUES (?, ?, ?) ' +
				'ON CONFLICT(account_id, room_id) DO UPDATE SET last_visited_at = excluded.last_visited_at'
		).run(accountId, roomId, now())
	}
}

export function visitedRooms(accountId, skip = 0, take = 100) {
	return db
		.prepare('SELECT room_id FROM room_interactions WHERE account_id = ? AND last_visited_at IS NOT NULL ORDER BY last_visited_at DESC LIMIT ? OFFSET ?')
		.all(accountId, take, skip)
		.map((r) => getRoomById(r.room_id))
		.filter((r) => r && !r.IsDorm)
}

export function favoritedRooms(accountId, skip = 0, take = 100) {
	return db
		.prepare('SELECT room_id FROM room_interactions WHERE account_id = ? AND favorited = 1 ORDER BY room_id LIMIT ? OFFSET ?')
		.all(accountId, take, skip)
		.map((r) => getRoomById(r.room_id))
		.filter(Boolean)
}

// ---- writing ----

function writeRoom(room) {
	const stored = { ...room }
	delete stored.Stats
	stored.SubRooms = (room.SubRooms ?? []).map((sub) => ({ ...sub }))
	db.prepare('UPDATE rooms SET name = ?, data = ? WHERE id = ?').run(room.Name, JSON.stringify(stored), room.RoomId)
}

function nextId(settingKey, floor, maxSql) {
	const highest = db.prepare(maxSql).get().id ?? 0
	const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(settingKey)
	const id = Math.max(highest, floor - 1, row ? Number(JSON.parse(row.value)) : 0) + 1
	db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(settingKey, JSON.stringify(id))
	return id
}

function nextSubRoomId() {
	let highest = 0
	for (const row of db.prepare('SELECT data FROM rooms').all()) {
		for (const sub of JSON.parse(row.data).SubRooms ?? []) highest = Math.max(highest, Number(sub.SubRoomId) || 0)
	}
	const row = db.prepare("SELECT value FROM settings WHERE key = 'lastSubRoomId'").get()
	const id = Math.max(highest, row ? Number(JSON.parse(row.value)) : 0) + 1
	db.prepare("INSERT INTO settings (key, value) VALUES ('lastSubRoomId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(id))
	return id
}

/** The player's own dorm, made from the DormRoom template the first time it is asked for. */
export function getOrCreateDorm(accountId, username) {
	const existing = db.prepare('SELECT * FROM rooms WHERE creator_id = ? AND is_dorm = 1 ORDER BY id LIMIT 1').get(accountId)
	if (existing) return hydrate(existing)
	return transaction(() => {
		const template = JSON.parse(db.prepare('SELECT data FROM rooms WHERE id = ?').get(DORM_TEMPLATE_ID)?.data ?? '{}')
		const templateSub = template.SubRooms?.[0] ?? { UnitySceneId: '76d98498-60a1-430c-ab76-b54a29b7a163', MaxPlayers: 4 }
		const roomId = nextId('lastRoomId', FIRST_PLAYER_ROOM_ID, 'SELECT MAX(id) AS id FROM rooms')
		let name = '@' + (username || 'Player' + accountId) + "'s Dorm"
		if (db.prepare('SELECT 1 FROM rooms WHERE name = ?').get(name)) name += ' ' + roomId
		const subRoomId = nextSubRoomId()
		const room = {
			...template,
			RoomId: roomId,
			Name: name,
			CreatorAccountId: accountId,
			IsDorm: true,
			Accessibility: ACCESSIBILITY.Unlisted,
			Roles: [{ AccountId: accountId, Role: ROLE.Creator, LastChangedByAccountId: null, InvitedRole: ROLE.None }],
			Stats: { ...ZERO_STATS },
			CreatedAt: now(),
			SubRooms: [{ ...templateSub, SubRoomId: subRoomId, RoomId: roomId, CreatorAccountId: accountId, CurrentSave: null, StagedSubRoomDataSaveId: null }],
		}
		db.prepare('INSERT INTO rooms (id, name, creator_id, is_dorm, data, created_at) VALUES (?, ?, ?, 1, ?, ?)')
			.run(roomId, name, accountId, JSON.stringify(room), room.CreatedAt)
		return getRoomById(roomId)
	})
}

/** Every room, newest first, without the heavy subroom detail: for the admin panel's list. */
export function allRoomSummaries() {
	return db.prepare('SELECT id, name, creator_id, is_dorm, visits, data FROM rooms ORDER BY is_dorm, id').all().map((row) => {
		const room = JSON.parse(row.data)
		return {
			id: row.id, name: row.name, creatorId: row.creator_id, isDorm: !!row.is_dorm, visits: row.visits,
			accessibility: room.Accessibility ?? 0, official: row.creator_id === 1, description: room.Description ?? '',
			subRooms: (room.SubRooms ?? []).map((s) => ({ id: s.SubRoomId, name: s.Name ?? '', saved: !!s.CurrentSave?.DataBlob })),
		}
	})
}

/** Takes a subroom back to no saved scene: the room loads empty, as when it was made. */
export function clearSubRoomSave(roomId, subRoomId) {
	const raw = db.prepare('SELECT data FROM rooms WHERE id = ?').get(roomId)
	if (!raw) return null
	const room = JSON.parse(raw.data)
	const sub = (room.SubRooms ?? []).find((s) => s.SubRoomId === subRoomId)
	if (!sub) return null
	sub.CurrentSave = null
	sub.StagedSubRoomDataSaveId = null
	writeRoom(room)
	return getRoomById(roomId)
}

export function canManageRoom(room, accountId) {
	if (!room) return false
	if (room.CreatorAccountId === accountId) return true
	return (room.Roles ?? []).some((r) => r.AccountId === accountId && r.Role >= ROLE.CoOwner)
}

// ---- saves ----

/**
 * Saves a new version of a subroom's scene. Dorms always publish; other rooms publish only when the
 * game says AutoPublish, otherwise the save is staged and players keep loading the published one.
 */
export function saveSubRoom(roomId, subRoomId, accountId, body) {
	return transaction(() => {
		const raw = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId)
		if (!raw) return null
		const room = JSON.parse(raw.data)
		const sub = (room.SubRooms ?? []).find((s) => s.SubRoomId === subRoomId)
		if (!sub) return null
		const createdAt = now()
		const save = {
			UnitySubAssets: [],
			ReferencedUnityAssets: [],
			SubRoomId: subRoomId,
			DataBlob: String(body.SubRoomData?.Filename ?? ''),
			DataBlobHash: typeof body.SubRoomData?.Hash === 'string' ? body.SubRoomData.Hash : null,
			ReferencedUnityAssetIds: [],
			PersistenceVersion: typeof body.PersistenceVersion === 'number' ? body.PersistenceVersion : 0,
			OMVersion: 0,
			UgcSubVersion: 0,
			SavedByAccountId: accountId,
			SavedOnPlatform: 0,
			SavedOnDeviceClass: 0,
			Description: typeof body.Description === 'string' ? body.Description : '',
			Tags: [],
			ModerationState: 0,
			CreatedAt: createdAt,
		}
		if (typeof body.UnityAssetId === 'string') save.UnityAssetId = body.UnityAssetId
		const id = Number(
			db.prepare('INSERT INTO subroom_saves (room_id, sub_room_id, data, created_at) VALUES (?, ?, ?, ?)')
				.run(roomId, subRoomId, '{}', createdAt).lastInsertRowid
		)
		save.SubRoomDataSaveId = id
		db.prepare('UPDATE subroom_saves SET data = ? WHERE id = ?').run(JSON.stringify(save), id)
		if (typeof body.InventionUsage === 'string') sub.InventionUsage = body.InventionUsage
		if (room.IsDorm || body.AutoPublish === true) {
			sub.CurrentSave = save
			sub.StagedSubRoomDataSaveId = null
		} else {
			sub.StagedSubRoomDataSaveId = id
		}
		if (body.RoomData?.Filename) room.DataBlob = String(body.RoomData.Filename)
		writeRoom(room)
		return { room: getRoomById(roomId), save }
	})
}

export function publishSave(roomId, subRoomId, saveId) {
	return transaction(() => {
		const row = db.prepare('SELECT data FROM subroom_saves WHERE id = ? AND sub_room_id = ?').get(saveId, subRoomId)
		const raw = db.prepare('SELECT data FROM rooms WHERE id = ?').get(roomId)
		if (!row || !raw) return null
		const room = JSON.parse(raw.data)
		const sub = (room.SubRooms ?? []).find((s) => s.SubRoomId === subRoomId)
		if (!sub) return null
		sub.CurrentSave = JSON.parse(row.data)
		if (sub.StagedSubRoomDataSaveId === saveId) sub.StagedSubRoomDataSaveId = null
		writeRoom(room)
		return getRoomById(roomId)
	})
}

export function subRoomSaves(subRoomId) {
	return db.prepare('SELECT data FROM subroom_saves WHERE sub_room_id = ? ORDER BY id DESC').all(subRoomId).map((r) => JSON.parse(r.data))
}

/** Changes a few top-level fields of a room the owner edits from the game (name, description...). */
export function updateRoom(roomId, patch) {
	const raw = db.prepare('SELECT data FROM rooms WHERE id = ?').get(roomId)
	if (!raw) return null
	const room = { ...JSON.parse(raw.data), ...patch }
	writeRoom(room)
	return getRoomById(roomId)
}

// ---- interactions and per-player data ----

export function getInteraction(accountId, roomId) {
	const row = db.prepare('SELECT * FROM room_interactions WHERE account_id = ? AND room_id = ?').get(accountId, roomId)
	return { RoomId: roomId, Cheered: !!row?.cheered, Favorited: !!row?.favorited, LastVisitedAt: row?.last_visited_at ?? now() }
}

export function setInteraction(accountId, roomId, column, value) {
	if (column !== 'cheered' && column !== 'favorited') throw new Error('bad column')
	db.prepare(
		'INSERT INTO room_interactions (account_id, room_id, ' + column + ') VALUES (?, ?, ?) ' +
			'ON CONFLICT(account_id, room_id) DO UPDATE SET ' + column + ' = excluded.' + column
	).run(accountId, roomId, value ? 1 : 0)
	return getInteraction(accountId, roomId)
}

export const getPlayerData = (accountId, roomId) =>
	db.prepare('SELECT data FROM room_player_data WHERE account_id = ? AND room_id = ?').get(accountId, roomId)?.data ?? ''

export function setPlayerData(accountId, roomId, data) {
	db.prepare('INSERT INTO room_player_data (account_id, room_id, data) VALUES (?, ?, ?) ON CONFLICT(account_id, room_id) DO UPDATE SET data = excluded.data')
		.run(accountId, roomId, data)
	return data
}
