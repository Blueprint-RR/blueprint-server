// Rooms: the official ones (seeded from static/ImportRooms.json, RecFlare's capture of the 2023 set)
// and every player's own dorm. Each room is kept whole as the PascalCase record the game reads, with
// its subrooms inside it. Subroom ids come from one global sequence, never per room.
import { db, now, transaction } from './db.js'
import { staticJson } from './config.js'
import { stressAccounts } from './stressids.js'
import { hasSlur } from './slurs.js'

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
				// The seed (RecFlare's) also makes account 2 a co-owner of every room. Account 2 is whoever
				// played first, so that let one player save over the Rec Center and the rest. Only the creator.
				room.Roles = (room.Roles ?? []).filter((r) => r.AccountId === room.CreatorAccountId)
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
	// A room with no load screen of its own loads behind the loading tips, whose photos change with each
	// tip (src/tips.js). Rooms saved while every room was given its own picture as its load screen lose it.
	const only = room.LoadScreens?.length === 1 ? room.LoadScreens[0] : null
	if (only && only.ImageName === room.ImageName && !only.Title && !only.Subtitle) room.LoadScreens = []
	room.LoadScreens ??= []
	return room
}

export const getRoomById = (id) => hydrate(db.prepare('SELECT * FROM rooms WHERE id = ?').get(id))
// Names match whatever their case: the Rec Center's dorm door asks for "dormroom", the room is "DormRoom".
export const getRoomByName = (name) => hydrate(db.prepare('SELECT * FROM rooms WHERE name = ? COLLATE NOCASE ORDER BY id LIMIT 1').get(String(name).replace(/^[\^@]/, '')))

/** By id when the key is a number, otherwise by name. */
export function findRoom(key) {
	const id = Number(key)
	return Number.isSafeInteger(id) && String(key).trim() !== '' ? getRoomById(id) : getRoomByName(key)
}

export function getRoomsByIds(ids) {
	return ids.map(getRoomById).filter(Boolean)
}

/** Rooms that show in browse lists: published, not dorms, not flagged out of lists. */
/** The template rooms "create room" offers: the ones tagged base, in id order. */
export function baseRooms() {
	return db.prepare('SELECT * FROM rooms WHERE is_dorm = 0 ORDER BY id').all().map(hydrate)
		.filter((room) => room.Tags.some((t) => String(t.Tag).toLowerCase() === 'base'))
}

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
	// a stress test's made-up players don't count towards a room's visits
	if (!stressAccounts.has(accountId)) db.prepare('UPDATE rooms SET visits = visits + 1 WHERE id = ?').run(roomId)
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

/** The rooms a player has cheered. */
export function cheeredRooms(accountId, skip = 0, take = 100) {
	return db
		.prepare('SELECT room_id FROM room_interactions WHERE account_id = ? AND cheered = 1 ORDER BY room_id LIMIT ? OFFSET ?')
		.all(accountId, take, skip)
		.map((r) => getRoomById(r.room_id))
		.filter(Boolean)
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
	// Never the template every dorm is copied from (room 1, which Coach "made"): Coach gets a dorm of its own.
	const existing = db.prepare('SELECT * FROM rooms WHERE creator_id = ? AND is_dorm = 1 AND id != ? ORDER BY id LIMIT 1').get(accountId, DORM_TEMPLATE_ID)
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
			accessibility: room.Accessibility ?? 0, official: row.creator_id === 1, description: room.Description ?? '', imageName: room.ImageName ?? '',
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

// ---- making, cloning and deleting rooms (from RecFlare's rooms-db, MIT, djdevin) ----

export const MAX_ROOM_NAME_LENGTH = 32
export const MAX_ROOMS_PER_ACCOUNT = 10
const TAG_TYPE = { user: 0, auto: 1 }
const DEFAULT_SUBROOM_SCENE = '76d98498-60a1-430c-ab76-b54a29b7a163'

/** Why a room or subroom name can't be used, or null. */
export function roomNameRejection(value, label) {
	if (value.length > MAX_ROOM_NAME_LENGTH) return `Your ${label} can be at most ${MAX_ROOM_NAME_LENGTH} characters.`
	if (!/^[A-Za-z0-9_]+$/.test(value)) return `Your ${label} can only contain letters, numbers and underscores.`
	if (hasSlur(value) || hasSlur(value.replace(/_/g, ' '))) return `That ${label} isn't allowed.`
	return null
}

export const countRoomsByCreator = (accountId) =>
	db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE creator_id = ? AND is_dorm = 0').get(accountId).n

/** A copy of a subroom for a room, with its own id and a copy of its published save. */
function copySubRoom(roomId, sub, accountId) {
	const subRoomId = nextSubRoomId()
	const copy = { ...sub, SubRoomId: subRoomId, RoomId: roomId, CreatorAccountId: accountId, CurrentSave: null, StagedSubRoomDataSaveId: null }
	if (sub.CurrentSave && typeof sub.CurrentSave === 'object') {
		const createdAt = now()
		const id = Number(db.prepare('INSERT INTO subroom_saves (room_id, sub_room_id, data, created_at) VALUES (?, ?, ?, ?)')
			.run(roomId, subRoomId, '{}', createdAt).lastInsertRowid)
		const save = { ...sub.CurrentSave, SubRoomDataSaveId: id, SubRoomId: subRoomId }
		db.prepare('UPDATE subroom_saves SET data = ? WHERE id = ?').run(JSON.stringify(save), id)
		copy.CurrentSave = save
	}
	return copy
}

/**
 * A new private room, owned by accountId, copied from another (the game's "create room" clones one of
 * the base rooms). Null when the source doesn't exist or doesn't allow cloning.
 */
export function cloneRoom(sourceRoomId, name, accountId) {
	const source = getRoomById(sourceRoomId)
	if (!source || source.CloningAllowed === false) return null
	return transaction(() => {
		const roomId = nextId('lastRoomId', FIRST_PLAYER_ROOM_ID, 'SELECT MAX(id) AS id FROM rooms')
		const room = {
			...source,
			RoomId: roomId,
			Name: name,
			Description: source.Description ?? '',
			CreatorAccountId: accountId,
			IsDorm: false,
			Tags: (source.Tags ?? []).filter((t) => t.Type === TAG_TYPE.auto).map((t) => ({ Tag: t.Tag, Type: TAG_TYPE.auto })),
			IsRRO: false,
			IsDeveloperOwned: false,
			CloningAllowed: false,
			Accessibility: ACCESSIBILITY.Private,
			Roles: [{ AccountId: accountId, Role: ROLE.Creator, LastChangedByAccountId: null, InvitedRole: ROLE.None }],
			Stats: { ...ZERO_STATS },
			CreatedAt: now(),
		}
		room.SubRooms = (source.SubRooms ?? []).map((sub) => copySubRoom(roomId, sub, accountId))
		db.prepare('INSERT INTO rooms (id, name, creator_id, is_dorm, data, created_at) VALUES (?, ?, ?, 0, ?, ?)')
			.run(roomId, name, accountId, JSON.stringify({ ...room, Stats: undefined }), room.CreatedAt)
		return getRoomById(roomId)
	})
}

/** Removes a room and everything kept for it. */
export function deleteRoom(roomId) {
	transaction(() => {
		for (const table of ['subroom_saves', 'room_interactions', 'room_player_data']) db.prepare(`DELETE FROM ${table} WHERE room_id = ?`).run(roomId)
		db.prepare('DELETE FROM rooms WHERE id = ?').run(roomId)
	})
}

/** Saves the room after fn changes its stored record. Returns the room as the game reads it, or null. */
export function editRoom(roomId, fn) {
	return transaction(() => {
		const raw = db.prepare('SELECT data FROM rooms WHERE id = ?').get(roomId)
		if (!raw) return null
		const room = JSON.parse(raw.data)
		if (fn(room) === false) return null
		if (room.CreatorAccountId !== undefined) db.prepare('UPDATE rooms SET creator_id = ? WHERE id = ?').run(room.CreatorAccountId, roomId)
		writeRoom(room)
		return getRoomById(roomId)
	})
}

export function createSubRoom(roomId, accountId, name) {
	return editRoom(roomId, (room) => {
		const scene = room.SubRooms?.[0]?.UnitySceneId ?? DEFAULT_SUBROOM_SCENE
		room.SubRooms = [...(room.SubRooms ?? []), {
			SubRoomId: nextSubRoomId(), RoomId: roomId, Name: name, CreatorAccountId: accountId, UnitySceneId: scene, MaxPlayers: 4,
			Accessibility: ACCESSIBILITY.Unlisted, IsSandbox: true, LastModeratedSaveModerationState: 0, ShouldAutoStageSaves: true,
			CurrentSave: null, StagedSubRoomDataSaveId: null,
		}]
	})
}

export function cloneSubRoom(roomId, subRoomId, accountId) {
	return editRoom(roomId, (room) => {
		const sub = (room.SubRooms ?? []).find((s) => s.SubRoomId === subRoomId)
		if (!sub) return false
		room.SubRooms.push(copySubRoom(roomId, sub, accountId))
	})
}

/** 'not_found' or 'last_subroom' when it can't, otherwise the room. */
export function deleteSubRoom(roomId, subRoomId) {
	const room = getRoomById(roomId)
	if (!room?.SubRooms.some((s) => s.SubRoomId === subRoomId)) return 'not_found'
	if (room.SubRooms.length <= 1) return 'last_subroom'
	db.prepare('DELETE FROM subroom_saves WHERE sub_room_id = ?').run(subRoomId)
	return editRoom(roomId, (r) => { r.SubRooms = r.SubRooms.filter((s) => s.SubRoomId !== subRoomId) })
}

export function modifySubRoom(roomId, subRoomId, { name, accessibility, maxPlayers }) {
	return editRoom(roomId, (room) => {
		const sub = (room.SubRooms ?? []).find((s) => s.SubRoomId === subRoomId)
		if (!sub) return false
		if (name !== undefined) sub.Name = name
		if (accessibility !== undefined) sub.Accessibility = accessibility
		if (maxPlayers !== undefined) sub.MaxPlayers = maxPlayers
	})
}

export const subRoomSave = (subRoomId, saveId) => {
	const row = db.prepare('SELECT data FROM subroom_saves WHERE id = ? AND sub_room_id = ?').get(saveId, subRoomId)
	return row ? JSON.parse(row.data) : null
}

// ---- roles ----

export const roomRoles = (room) => (room.Roles ?? []).map((r) => ({
	AccountId: Number(r.AccountId ?? 0), Role: Number(r.Role ?? ROLE.None), LastChangedByAccountId: r.LastChangedByAccountId ?? null, InvitedRole: Number(r.InvitedRole ?? ROLE.None),
}))

function upsertRole(roles, accountId, patch) {
	const existing = roles.find((r) => r.AccountId === accountId)
	if (existing) Object.assign(existing, patch)
	else roles.push({ AccountId: accountId, Role: ROLE.None, LastChangedByAccountId: null, InvitedRole: ROLE.None, ...patch })
}

/** Grants a helper role (host, moderator). Co-ownership must be invited instead: null. */
export function setRoomRole(roomId, targetId, role, byId) {
	if (role >= ROLE.CoOwner) return null
	return editRoom(roomId, (room) => {
		const roles = roomRoles(room)
		upsertRole(roles, targetId, { Role: role, LastChangedByAccountId: byId })
		room.Roles = roles
	})
}

/** Takes someone's role away. Never the creator's, and only the creator removes a co-owner. */
export function removeRoomRole(roomId, targetId, byId) {
	const room = getRoomById(roomId)
	if (!room || room.CreatorAccountId === targetId) return null
	const entry = roomRoles(room).find((r) => r.AccountId === targetId)
	if (entry?.Role === ROLE.Creator) return null
	if (entry?.Role === ROLE.CoOwner && room.CreatorAccountId !== byId) return null
	return editRoom(roomId, (r) => { r.Roles = roomRoles(r).filter((x) => x.AccountId !== targetId) })
}

export function inviteRoomRole(roomId, targetId, role, byId) {
	return editRoom(roomId, (room) => {
		const roles = roomRoles(room)
		upsertRole(roles, targetId, { InvitedRole: role, LastChangedByAccountId: byId })
		room.Roles = roles
	})
}

/** The invited player accepts (role = what they were invited to) or declines (role = None). */
export function answerRoomRoleInvite(roomId, accountId, role) {
	const room = getRoomById(roomId)
	const entry = room && roomRoles(room).find((r) => r.AccountId === accountId)
	if (!entry || entry.InvitedRole === ROLE.None) return null
	if (role !== ROLE.None && entry.InvitedRole !== role) return null
	return editRoom(roomId, (r) => {
		const roles = roomRoles(r)
		if (role === ROLE.None) r.Roles = roles.filter((x) => x.AccountId !== accountId)
		else {
			upsertRole(roles, accountId, { Role: role, InvitedRole: ROLE.None })
			r.Roles = roles
		}
	})
}

/** Hands the room to someone else; the old owner stays on as co-owner. Never a dorm. */
export function transferRoomOwnership(roomId, fromId, toId) {
	return editRoom(roomId, (room) => {
		if (room.IsDorm) return false
		const roles = roomRoles(room)
		upsertRole(roles, toId, { Role: ROLE.Creator, LastChangedByAccountId: fromId })
		upsertRole(roles, fromId, { Role: ROLE.CoOwner, LastChangedByAccountId: fromId })
		room.Roles = roles
		room.CreatorAccountId = toId
	})
}

// ---- tags ----

const MAIN_TAGS = new Set(['pvp', 'quest', 'game', 'hangout', 'art'])
const tagKey = (t) => String(t.Tag).toLowerCase()

/** One tag toggled on or off (one main genre at a time), auto tags added, and the primary genre moved. */
export function editRoomTags(roomId, { toggle, autoTags = [], primaryGenre }) {
	return editRoom(roomId, (room) => {
		let next = (room.Tags ?? []).map((t) => ({ ...t }))
		if (toggle !== undefined) {
			const lower = toggle.toLowerCase()
			const at = next.findIndex((t) => tagKey(t) === lower)
			if (at !== -1) next.splice(at, 1)
			else next = [...(MAIN_TAGS.has(lower) ? next.filter((t) => !MAIN_TAGS.has(tagKey(t))) : next), { Tag: lower, Type: TAG_TYPE.user }]
		}
		for (const auto of autoTags) {
			const existing = next.find((t) => tagKey(t) === auto.toLowerCase())
			if (existing) existing.Type = TAG_TYPE.auto
			else next.push({ Tag: auto.toLowerCase(), Type: TAG_TYPE.auto })
		}
		if (primaryGenre !== undefined) {
			for (const t of next) delete t.IsPrimaryGenre
			const chosen = next.find((t) => tagKey(t) === primaryGenre.toLowerCase())
			if (chosen) chosen.IsPrimaryGenre = true
			else next.push({ Tag: primaryGenre.toLowerCase(), Type: TAG_TYPE.user, IsPrimaryGenre: true })
		}
		room.Tags = next
	})
}

// ---- room bans ----
// Ported from RecFlare's rooms-db (MIT, djdevin): one ban in force per room and player; when a ban ends
// (lifted, or replaced after it ran out) it moves to the history.

const banRow = (roomId, playerId) => db.prepare('SELECT * FROM room_bans WHERE room_id = ? AND player_id = ?').get(roomId, playerId)
const inForce = (row) => !!row && (!row.expires_at || Date.parse(row.expires_at) > Date.now())

export const toRoomBan = (r) => ({
	RoomId: r.room_id, BannedPlayerId: r.player_id, BanMask: r.ban_mask, BannedByAccountId: r.banned_by,
	CreatedAt: r.created_at, Reason: r.reason ?? null, ExpiresAt: r.expires_at ?? null,
})

export const isBannedFromRoom = (roomId, playerId) => inForce(banRow(roomId, playerId))

function fileBanHistory(row, status, endedAt, unbannedBy = null) {
	db.prepare(`INSERT INTO room_ban_history (room_id, player_id, ban_mask, banned_by, created_at, reason, expires_at, status, ended_at, unbanned_by)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.room_id, row.player_id, row.ban_mask, row.banned_by, row.created_at, row.reason, row.expires_at, status, endedAt, unbannedBy)
}

/** Bans a player from a room (for durationMinutes, or for good at 0). Re-banning amends the ban in force. */
export function banFromRoom(roomId, playerId, byId, { reason = '', durationMinutes = 0, banMask = 0 } = {}) {
	return transaction(() => {
		const old = banRow(roomId, playerId)
		if (old && !inForce(old)) fileBanHistory(old, 1, old.expires_at)
		const at = now()
		const expires = durationMinutes > 0 ? new Date(Date.now() + durationMinutes * 60_000).toISOString() : null
		db.prepare(`INSERT INTO room_bans (room_id, player_id, ban_mask, banned_by, created_at, reason, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(room_id, player_id) DO UPDATE SET ban_mask = excluded.ban_mask, banned_by = excluded.banned_by, reason = excluded.reason,
				expires_at = excluded.expires_at, created_at = CASE WHEN ? THEN room_bans.created_at ELSE excluded.created_at END`)
			.run(roomId, playerId, banMask, byId, at, String(reason).trim().slice(0, 300) || null, expires, old && inForce(old) ? 1 : 0)
		return toRoomBan(banRow(roomId, playerId))
	})
}

/** Lifts a ban; the removed ban, or null when there was none. */
export function unbanFromRoom(roomId, playerId, byId) {
	return transaction(() => {
		const row = banRow(roomId, playerId)
		if (!row) return null
		if (inForce(row)) fileBanHistory(row, 2, now(), byId)
		else fileBanHistory(row, 1, row.expires_at)
		db.prepare('DELETE FROM room_bans WHERE room_id = ? AND player_id = ?').run(roomId, playerId)
		return inForce(row) ? toRoomBan(row) : null
	})
}

/** The bans in force on a room, newest first. */
export const roomBans = (roomId) =>
	db.prepare('SELECT * FROM room_bans WHERE room_id = ? ORDER BY created_at DESC').all(roomId).filter(inForce).map(toRoomBan)

/** A player's ban in force on a room (if any) and the ones that ended, newest first. */
export function roomBanHistory(roomId, playerId) {
	const row = banRow(roomId, playerId)
	const record = (r, status, endedAt, unbannedBy) => ({
		Status: status, UnbannedByAccountId: unbannedBy ?? null, EndedAt: endedAt ?? null, Reason: r.reason ?? null,
		AccountId: r.player_id, BannedByAccountId: r.banned_by, StartedAt: r.created_at,
	})
	const previous = db.prepare('SELECT * FROM room_ban_history WHERE room_id = ? AND player_id = ? ORDER BY id DESC').all(roomId, playerId)
		.map((r) => record(r, r.status, r.ended_at, r.unbanned_by))
	if (row && !inForce(row)) previous.unshift(record(row, 1, row.expires_at))
	return { active: inForce(row) ? record(row, 0, row.expires_at) : null, previous }
}

// ---- subroom permissions ----

export const subRoomPermissions = (subRoomId) =>
	db.prepare('SELECT permission, role, type, value FROM subroom_permissions WHERE sub_room_id = ? ORDER BY rowid').all(subRoomId)
		.map((r) => ({ Permission: r.permission, Role: r.role, Type: r.type, Value: r.value, Override: true }))

/** Stores the entries sent with Override true; an entry sent with Override false goes back to the default. */
export function setSubRoomPermissions(subRoomId, permissions) {
	transaction(() => {
		for (const p of permissions) {
			if (p.Override) {
				db.prepare(`INSERT INTO subroom_permissions (sub_room_id, permission, role, type, value) VALUES (?, ?, ?, ?, ?)
					ON CONFLICT(sub_room_id, permission, role) DO UPDATE SET type = excluded.type, value = excluded.value`).run(subRoomId, p.Permission, p.Role, p.Type, p.Value)
			} else db.prepare('DELETE FROM subroom_permissions WHERE sub_room_id = ? AND permission = ? AND role = ?').run(subRoomId, p.Permission, p.Role)
		}
	})
}

/** A player's role in a room: Creator for its creator, else the highest role they hold, else None. */
export function roleIn(room, accountId) {
	if (!room) return ROLE.None
	if (room.CreatorAccountId === accountId) return ROLE.Creator
	return (room.Roles ?? []).filter((r) => r.AccountId === accountId).reduce((best, r) => Math.max(best, r.Role ?? 0), ROLE.None)
}

/** Moves a subroom (with its saves and permissions, which go by its id) to another room. Never a room's only one. */
export function moveSubRoom(roomId, subRoomId, newRoomId) {
	return transaction(() => {
		const from = getRoomById(roomId)
		const sub = from?.SubRooms.find((s) => s.SubRoomId === subRoomId)
		if (!sub) return 'not_found'
		if (from.SubRooms.length <= 1) return 'last_subroom'
		if (!getRoomById(newRoomId)) return 'no_target'
		let stored
		editRoom(roomId, (r) => {
			stored = r.SubRooms.find((s) => s.SubRoomId === subRoomId)
			r.SubRooms = r.SubRooms.filter((s) => s.SubRoomId !== subRoomId)
		})
		editRoom(newRoomId, (r) => { r.SubRooms = [...(r.SubRooms ?? []), { ...stored, RoomId: newRoomId }] })
		db.prepare('UPDATE subroom_saves SET room_id = ? WHERE sub_room_id = ?').run(newRoomId, subRoomId)
		return getRoomById(roomId)
	})
}

/**
 * A room brought in from outside (src/roomimport.js): a new private room owned by accountId, shaped like `like` (a
 * room of the game's whose scene the first subroom uses), with one subroom per entry of subRooms:
 * { name, unitySceneId, maxPlayers, dataBlob (a file already in the CDN's room folder), persistenceVersion }.
 */
export function importRoom({ name, description = '', accountId, like, subRooms, credit = '' }) {
	return transaction(() => {
		const roomId = nextId('lastRoomId', FIRST_PLAYER_ROOM_ID, 'SELECT MAX(id) AS id FROM rooms')
		const createdAt = now()
		const template = (like.SubRooms ?? [])[0] ?? {}
		const room = {
			...like,
			RoomId: roomId,
			Name: name,
			Description: description,
			CreatorAccountId: accountId,
			IsDorm: false,
			Tags: (like.Tags ?? []).filter((t) => t.Type === TAG_TYPE.auto && String(t.Tag).toLowerCase() !== 'base').map((t) => ({ Tag: t.Tag, Type: TAG_TYPE.auto })),
			IsRRO: false,
			IsDeveloperOwned: false,
			CloningAllowed: false,
			Accessibility: ACCESSIBILITY.Private,
			Roles: [{ AccountId: accountId, Role: ROLE.Creator, LastChangedByAccountId: null, InvitedRole: ROLE.None }],
			Stats: { ...ZERO_STATS },
			CreatedAt: createdAt,
			ImportedFrom: credit,
		}
		room.SubRooms = subRooms.map((sub, index) => {
			const subRoomId = nextSubRoomId()
			const entry = { ...template, SubRoomId: subRoomId, RoomId: roomId, Name: sub.name || (index === 0 ? 'Home' : 'Subroom ' + (index + 1)), UnitySceneId: sub.unitySceneId || template.UnitySceneId,
				CreatorAccountId: accountId, CurrentSave: null, StagedSubRoomDataSaveId: null }
			if (Number.isInteger(sub.maxPlayers) && sub.maxPlayers > 0) entry.MaxPlayers = Math.min(sub.maxPlayers, 40)
			if (sub.dataBlob) {
				const id = Number(db.prepare('INSERT INTO subroom_saves (room_id, sub_room_id, data, created_at) VALUES (?, ?, ?, ?)').run(roomId, subRoomId, '{}', createdAt).lastInsertRowid)
				const save = { UnitySubAssets: [], ReferencedUnityAssets: [], SubRoomId: subRoomId, DataBlob: sub.dataBlob, DataBlobHash: null, ReferencedUnityAssetIds: [],
					PersistenceVersion: sub.persistenceVersion ?? 0, OMVersion: 0, UgcSubVersion: 0, SavedByAccountId: accountId, SavedOnPlatform: 0, SavedOnDeviceClass: 0,
					Description: 'Imported', Tags: [], ModerationState: 0, CreatedAt: createdAt, SubRoomDataSaveId: id }
				db.prepare('UPDATE subroom_saves SET data = ? WHERE id = ?').run(JSON.stringify(save), id)
				entry.CurrentSave = save
			}
			return entry
		})
		db.prepare('INSERT INTO rooms (id, name, creator_id, is_dorm, data, created_at) VALUES (?, ?, ?, 0, ?, ?)')
			.run(roomId, name, accountId, JSON.stringify({ ...room, Stats: undefined }), createdAt)
		return getRoomById(roomId)
	})
}

/** The game's own rooms (everything below the first player room id), dorm template included: what scenes exist. */
export const officialRooms = () => db.prepare('SELECT * FROM rooms WHERE id < ? AND is_dorm = 0 ORDER BY id').all(FIRST_PLAYER_ROOM_ID).map(hydrate)
