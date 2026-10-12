// The Rooms service: room records, browse lists, cheers and favorites, the owner's settings, and saving
// what gets built in a room. Routes and shapes follow RecFlare's rooms worker (MIT, djdevin). Notes
// from there that matter here:
//   - room lists are bare arrays, except /rooms/hot, /rooms/search and the carousels, which are
//     { Results, TotalResults }
//   - a subroom's saved scene loads from CurrentSave.DataBlob, so that key is always present
//   - a room save answers { success, error: null, value: { room, subRoomDataSave } }
import { Router } from 'express'
import { say } from '../log.js'
import { audit } from '../audit.js'
import { accountData, getAccount } from '../accounts.js'
import { GAME_ROLES } from '../jwt.js'
import { presenceOf } from '../presence.js'
import { allInstances } from '../presence.js'
import {
	ACCESSIBILITY, MAX_ROOMS_PER_ACCOUNT, ROLE, answerRoomRoleInvite, baseRooms, canManageRoom, cloneRoom, cloneSubRoom, countRoomsByCreator, createSubRoom,
	cheeredRooms, deleteRoom, deleteSubRoom, editRoom, editRoomTags, favoritedRooms, findRoom, getInteraction, getOrCreateDorm, getPlayerData, getRoomById,
	getRoomByName, getRoomsByIds, inviteRoomRole, listableRooms, modifySubRoom, publishSave, removeRoomRole, roomNameRejection, roomRoles,
	roomsCreatedBy, saveSubRoom, searchRooms, setInteraction, setPlayerData, setRoomRole, subRoomSave, subRoomSaves, transferRoomOwnership,
	visitedRooms, banFromRoom, isBannedFromRoom, moveSubRoom, roleIn, roomBanHistory, roomBans, setSubRoomPermissions, subRoomPermissions, unbanFromRoom,
} from '../rooms.js'
import { sendToDorm } from './match.js'
import { censorSlurs } from '../slurs.js'
import { field, idList, requireAccount } from './common.js'
import { notifyPlayers } from './notify.js'
import { sendMessage } from './social.js'

export const rooms = Router()

const who = (id) => getAccount(id)?.username ?? 'account ' + id
const ROLE_LABEL = { 0: 'nothing', 10: 'host', 20: 'moderator', 30: 'co-owner', 255: 'creator' }
/** Something a player did in or to a room, in the audit log. */
const auditRoom = (accountId, room, text, data = {}) =>
	audit('room', text, { actor: who(accountId), accountId, data: { roomId: room.RoomId, room: room.Name, ...data } })

const page = (req, list, defaultTake = 100) => {
	const skip = Math.max(0, Number(req.query.skip) || 0)
	const take = Math.max(0, Number(req.query.take) || defaultTake)
	return list.slice(skip, skip + take)
}
const paged = (req, list, take) => ({ Results: page(req, list, take), TotalResults: list.length })

rooms.get('/', (_req, res) => res.json({ service: 'rooms', status: 'ok' }))

// ---- one room ----

rooms.get('/rooms', (req, res) => {
	if (req.query.id) return res.json(getRoomById(idList(req.query.id)[0]) ?? {})
	if (req.query.name) return res.json(findRoom(req.query.name) ?? {})
	res.status(400).json("Either 'id' or 'name' query parameter is required")
})

rooms.get('/rooms/bulk', (req, res) => {
	const ids = idList(req.query.id)
	let list = ids.length ? getRoomsByIds(ids) : req.query.name ? [findRoom(req.query.name)].filter(Boolean) : []
	if (/^true$/i.test(String(req.query.excludePrivateRooms ?? ''))) list = list.filter((r) => r.Accessibility === ACCESSIBILITY.Public)
	res.json(list)
})

rooms.post('/rooms/bulk', (req, res) => {
	const raw = req.body?.id ?? req.body?.Id ?? req.body?.ids
	let list = getRoomsByIds(idList(raw))
	if (/^true$/i.test(String(req.body?.excludePrivateRooms ?? ''))) list = list.filter((r) => r.Accessibility === ACCESSIBILITY.Public)
	res.json(list)
})

// ---- lists ----

rooms.get('/rooms/hot', (req, res) => {
	const tag = String(req.query.tag ?? '').toLowerCase()
	let list = listableRooms()
	if (tag) list = list.filter((r) => (r.Tags ?? []).some((t) => String(t.Tag ?? t).toLowerCase() === tag) || (tag === 'rro' && r.IsRRO))
	res.json(paged(req, list, 100))
})
rooms.get('/rooms/search', (req, res) => res.json(paged(req, searchRooms(req.query.query), 30)))
rooms.get('/rooms/autocomplete_search', (req, res) => {
	const take = Number(req.query.take) || 10
	res.json(searchRooms(req.query.query).slice(0, take).map((r) => r.Name))
})
rooms.get('/rooms/curated_playlists', (_req, res) => res.json([]))
rooms.get(['/rooms/carousel/rising', '/rooms/carousel/foryou'], (req, res) => res.json(paged(req, listableRooms(), 100)))
rooms.get('/rooms/base', (req, res) => res.json(page(req, baseRooms())))
rooms.get('/rooms/recommendations', (req, res) => res.json(page(req, listableRooms())))
rooms.get('/featuredrooms/current', requireAccount, (_req, res) => {
	res.json({
		FeaturedRoomGroupId: 1,
		name: 'Featured Rooms',
		StartAt: '2025-12-01T11:01:00Z',
		EndAt: '9999-12-08T11:00:00Z',
		Rooms: listableRooms().slice(0, 12).map((r) => ({
			RoomId: r.RoomId, RoomName: r.Name, ImageName: r.ImageName ?? '', IsRecRoomApproved: !!r.IsRecRoomApproved,
			ExcludeFromLists: !!r.ExcludeFromLists, ExcludeFromSearch: !!r.ExcludeFromSearch,
		})),
	})
})

const ownRooms = (req, res) => res.json(roomsCreatedBy(req.accountId))
rooms.get(['/rooms/createdby/me', '/roomserver/rooms/createdby/me'], requireAccount, ownRooms)
rooms.get('/rooms/ownedby/me', requireAccount, (req, res) => res.json(roomsCreatedBy(req.accountId).filter((r) => !r.IsDorm)))
rooms.get('/rooms/contributedby/me', requireAccount, (_req, res) => res.json([]))
rooms.get('/rooms/ownedby/:accountId', (req, res) =>
	res.json(roomsCreatedBy(Number(req.params.accountId)).filter((r) => !r.IsDorm && r.Accessibility === ACCESSIBILITY.Public))
)
rooms.get('/showcase/:playerId', (_req, res) => res.json([]))
rooms.get('/rooms/cheeredby/me', requireAccount, (req, res) => res.json(cheeredRooms(req.accountId, Number(req.query.skip) || 0, Number(req.query.take) || 100)))
rooms.get('/rooms/favoritedby/me', requireAccount, (req, res) => res.json(favoritedRooms(req.accountId, Number(req.query.skip) || 0, Number(req.query.take) || 100)))
rooms.get('/rooms/visitedby/me', requireAccount, (req, res) => res.json(visitedRooms(req.accountId, Number(req.query.skip) || 0, Number(req.query.take) || 100)))
// Another player's recent rooms (their profile's Recent Rooms tab): only public ones, unless it's your own.
// Logged with what was sent, since the game may leave some out itself (an empty tab with visits on record).
rooms.get('/rooms/visitedby/:playerId', requireAccount, (req, res) => {
	const playerId = Number(req.params.playerId)
	const all = visitedRooms(playerId, Number(req.query.skip) || 0, Number(req.query.take) || 100)
	const shown = playerId === req.accountId ? all : all.filter((r) => r.Accessibility === ACCESSIBILITY.Public)
	say('rooms', `account ${req.accountId} looked at account ${playerId}'s recent rooms: ${shown.length} sent (${shown.map((r) => r.Name + (r.IsRRO ? ' [official]' : '')).slice(0, 8).join(', ') || 'none'})` +
		(all.length > shown.length ? `, ${all.length - shown.length} not public left out` : ''))
	res.json(shown)
})

rooms.get('/dormroom/me', requireAccount, (req, res) => {
	const account = getAccount(req.accountId)
	res.json(Number(getOrCreateDorm(req.accountId, account?.username).RoomId))
})

// ---- cheers, favorites, per-player data ----

const interactionReply = (res, interaction) => res.json({ ...interaction, LastVisitedAt: new Date().toISOString() })
rooms.get('/rooms/:roomId/interactionby/me', requireAccount, (req, res) => interactionReply(res, getInteraction(req.accountId, Number(req.params.roomId))))
rooms.put('/rooms/:roomId/interactionby/me/cheer', requireAccount, (req, res) => {
	const roomId = Number(req.params.roomId)
	interactionReply(res, setInteraction(req.accountId, roomId, 'cheered', !getInteraction(req.accountId, roomId).Cheered))
})
rooms.delete('/rooms/:roomId/interactionby/me/cheer', requireAccount, (req, res) => interactionReply(res, setInteraction(req.accountId, Number(req.params.roomId), 'cheered', false)))
rooms.put('/rooms/:roomId/interactionby/me/favorite', requireAccount, (req, res) => {
	const roomId = Number(req.params.roomId)
	interactionReply(res, setInteraction(req.accountId, roomId, 'favorited', !getInteraction(req.accountId, roomId).Favorited))
})
rooms.delete('/rooms/:roomId/interactionby/me/favorite', requireAccount, (req, res) => interactionReply(res, setInteraction(req.accountId, Number(req.params.roomId), 'favorited', false)))

rooms.get('/rooms/:roomId/playerdata/me', requireAccount, (req, res) => res.json({ Data: getPlayerData(req.accountId, Number(req.params.roomId)) }))
rooms.put('/rooms/:roomId/playerdata/me', requireAccount, (req, res) => {
	const roomId = Number(req.params.roomId)
	if (!getRoomById(roomId)) return res.status(404).end()
	res.json({ Data: setPlayerData(req.accountId, roomId, field(req, 'data')) })
})

rooms.get('/rooms/:roomId/experience', (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	if (!room) return res.status(404).end()
	res.json({ Enabled: room.progressionEnabled === true, DailyLimit: Number(room.progressionDailyLimit) || 0 })
})
rooms.get('/rooms/:roomId/experience/player', (_req, res) => res.json([]))
rooms.get('/rooms/:roomId/similar', (_req, res) => res.json({ Results: [], TotalResults: 0 })) // a page, not a bare list
// ---- room bans ----
// Ported from RecFlare's rooms worker (MIT, djdevin). The room's managers (or staff) ban and unban; a
// banned player in the room is sent home at once, and matchmaking refuses them until the ban ends.

const MODERATION_KICK = 22
const mayModerateRoom = (room, accountId) => canManageRoom(room, accountId) || isStaff(accountId)

rooms.get('/rooms/:roomId/bans', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return res.json([])
	if (!mayModerateRoom(room, req.accountId)) return res.status(403).end()
	res.json(roomBans(room.RoomId).map((b) => ({ accountId: b.BannedPlayerId, bannedByAccountId: b.BannedByAccountId, banStartTime: banTime(b.CreatedAt) })))
})

const banTime = (iso) => String(iso).replace(/\.\d+Z$/, 'Z')

rooms.get('/rooms/:roomId/bans/history', requireAccount, (req, res) => {
	const playerId = intOf(req.query.id)
	if (Number.isNaN(playerId)) return valueResult(res, null, 'You must provide a valid player!')
	const room = roomOf(req)
	if (room && !mayModerateRoom(room, req.accountId)) return res.status(403).end()
	const history = room ? roomBanHistory(room.RoomId, playerId) : { active: null, previous: [] }
	const dto = (b) => ({
		Status: b.Status, UnbannedByAccountId: b.UnbannedByAccountId, BanEndTime: b.EndedAt === null ? null : banTime(b.EndedAt),
		Reason: b.Reason ?? '', AccountId: b.AccountId, BannedByAccountId: b.BannedByAccountId, BanStartTime: banTime(b.StartedAt),
	})
	valueResult(res, { ActiveBan: history.active ? dto(history.active) : null, PreviousBans: history.previous.map(dto) })
})

rooms.post('/rooms/:roomId/bans', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	const isHostKick = canManageRoom(room, req.accountId)
	if (!isHostKick && !isStaff(req.accountId)) return res.status(403).end()
	const playerId = intOf(field(req, 'id'))
	if (Number.isNaN(playerId)) return envelope(res, null, 'You must provide a valid player to ban!')
	if (playerId === req.accountId) return envelope(res, null, 'You cannot ban yourself!')
	if (canManageRoom(room, playerId)) return envelope(res, null, 'You cannot ban an owner of this room!')
	const raw = field(req, 'durationMinutes').trim()
	const durationMinutes = raw === '' ? 0 : Number(raw)
	if (!Number.isInteger(durationMinutes) || durationMinutes < 0) return envelope(res, null, 'You must provide a valid ban duration!')
	const ban = banFromRoom(room.RoomId, playerId, req.accountId, { reason: field(req, 'reason'), durationMinutes, banMask: intOf(field(req, 'banMask')) || 0 })
	audit('moderation', `banned @${who(playerId)} from ${room.Name} ${durationMinutes ? 'for ' + durationMinutes + ' minutes' : 'for good'}${ban.Reason ? ': ' + ban.Reason : ''}`, {
		actor: who(req.accountId), accountId: playerId, data: { roomId: room.RoomId, by: req.accountId, durationMinutes, reason: ban.Reason ?? '' },
	})
	const instance = presenceOf(playerId)?.roomInstance
	if (instance?.roomId === room.RoomId) {
		sendToDorm(playerId)
		notifyPlayers([playerId], MODERATION_KICK, {
			ReportCategory: -1, Duration: 0, GameSessionId: instance.roomInstanceId, IsHostKick: isHostKick,
			Message: ban.Reason ? `You have been banned from ${room.Name}. Reason: ${ban.Reason}` : `You have been banned from ${room.Name}.`,
			PlayerIdReporter: req.accountId, IsBan: false, IsVoiceModAutoban: false, IsWarning: false, VoteKickReason: '', TimeoutStartedAt: null,
		})
	}
	envelope(res, ban)
})

rooms.get('/rooms/:roomId/bans/:playerId/isBanned', requireAccount, (req, res) =>
	res.json({ success: true, error: null, error_id: null, value: isBannedFromRoom(Number(req.params.roomId), Number(req.params.playerId)) }))
rooms.get('/Room_server/rooms/:roomId/bans/:playerId/isBanned', requireAccount, (req, res) =>
	res.json({ Value: isBannedFromRoom(Number(req.params.roomId), Number(req.params.playerId)), Success: true, Error: null, error_id: null }))

rooms.delete('/rooms/:roomId/bans/bulk', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (!mayModerateRoom(room, req.accountId)) return res.status(403).end()
	const raw = req.body?.id ?? req.query.id
	const ids = [...new Set((Array.isArray(raw) ? raw : [raw]).filter((v) => v != null).flatMap((v) => String(v).split(',')).map((v) => Number.parseInt(v.trim(), 10)).filter(Number.isInteger))]
	if (!ids.length) return envelope(res, null, 'You must provide a valid player to unban!')
	res.json({ success: true, error: '', value: ids.map((id) => unbanFromRoom(room.RoomId, id, req.accountId)).filter(Boolean) })
})

rooms.delete('/rooms/:roomId/bans/:playerId', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (!mayModerateRoom(room, req.accountId)) return res.status(403).end()
	const removed = unbanFromRoom(room.RoomId, Number(req.params.playerId), req.accountId)
	if (!removed) return envelope(res, null, 'This player is not banned from this room!')
	audit('moderation', `lifted the ban on @${who(Number(req.params.playerId))} in ${room.Name}`, { actor: who(req.accountId), accountId: Number(req.params.playerId), data: { roomId: room.RoomId } })
	envelope(res, removed)
})

// ---- saving what was built ----

const managed = (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	if (!room) {
		res.json({ success: false, error: 'This room does not exist!', value: null })
		return null
	}
	if (!canManageRoom(room, req.accountId)) {
		say('rooms', `account ${req.accountId} isn't an owner of room ${room.RoomId} (${room.Name}), so it can't ${req.path.endsWith('/publish_save') ? 'restore or publish a save' : 'save'} there`)
		res.json({ success: false, error: 'You are not the owner of this room!', value: null })
		return null
	}
	return room
}

rooms.post('/rooms/:roomId/subrooms/:subRoomId/data', requireAccount, (req, res) => {
	if (!managed(req, res)) return
	const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}
	const result = saveSubRoom(Number(req.params.roomId), Number(req.params.subRoomId), req.accountId, body)
	if (!result) return res.json({ success: false, error: 'This subroom does not exist!', value: null })
	// A staged save isn't what the room loads until it's published: rejoining shows the published one, which
	// looks like the build was lost. It's in the save history (the restore screen, or the panel's Rooms page).
	const live = result.room.SubRooms.find((s) => s.SubRoomId === Number(req.params.subRoomId))?.CurrentSave?.SubRoomDataSaveId === result.save.SubRoomDataSaveId
	say('rooms', `account ${req.accountId} saved ${result.room.Name} (subroom ${req.params.subRoomId}) as save ${result.save.SubRoomDataSaveId}: ${live ? 'published, the room loads it now' : 'staged, not published yet (AutoPublish ' + JSON.stringify(body.AutoPublish ?? null) + ')'}`)
	auditRoom(req.accountId, result.room, `saved ${result.room.Name} (save ${result.save.SubRoomDataSaveId}, ${live ? 'live' : 'staged, not live yet'})`, { subRoomId: Number(req.params.subRoomId), saveId: result.save.SubRoomDataSaveId, live })
	res.json({ success: true, error: null, value: { room: result.room, subRoomDataSave: result.save } })
})

rooms.post('/rooms/:roomId/subrooms/:subRoomId/publish_save', requireAccount, (req, res) => {
	if (!managed(req, res)) return
	const room = publishSave(Number(req.params.roomId), Number(req.params.subRoomId), Number(field(req, 'subRoomDataSaveId')))
	if (!room) return res.json({ success: false, error: 'That save does not exist.', value: null })
	auditRoom(req.accountId, room, `made save ${field(req, 'subRoomDataSaveId')} of ${room.Name} live`, { subRoomId: Number(req.params.subRoomId), saveId: Number(field(req, 'subRoomDataSaveId')) })
	res.json({ success: true, error: '', value: room })
})

// Owners, staff, and anyone standing in the room.
const isStaff = (accountId) => (GAME_ROLES[getAccount(accountId)?.role] ?? []).some((r) => r === 'developer' || r === 'moderator')
const canReadSaves = (req, room) =>
	canManageRoom(room, req.accountId) || isStaff(req.accountId) || presenceOf(req.accountId)?.roomInstance?.roomId === room.RoomId

// The save history (the restore screen). no_unity_assets is the light list, without the bundle arrays.
rooms.get(['/rooms/:roomId/subrooms/:subRoomId/saves', '/rooms/:roomId/subrooms/:subRoomId/saves/no_unity_assets'], requireAccount, (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	if (!room || !room.SubRooms.some((s) => s.SubRoomId === Number(req.params.subRoomId))) return res.json({ Results: [], TotalResults: 0, TotalCount: 0 })
	if (!canReadSaves(req, room)) {
		say('rooms', `account ${req.accountId} can't read the saves of room ${room.RoomId} (not an owner, staff, or in the room)`)
		return res.status(403).end()
	}
	const saves = subRoomSaves(Number(req.params.subRoomId))
	const rows = page(req, saves, saves.length || 1)
	res.json({ Results: req.path.endsWith('/no_unity_assets') ? rows.map(saveWithoutUnityAssets) : rows, TotalResults: saves.length, TotalCount: saves.length })
})

// Save rows as RecFlare serves them (MIT, djdevin), built key by key so the client's strict reader gets every field.
const str = (v) => (typeof v === 'string' ? v : null)
const num = (v) => (typeof v === 'number' ? v : null)
const saveCore = (save) => ({
	SubRoomDataSaveId: num(save.SubRoomDataSaveId), SubRoomId: num(save.SubRoomId), UnityAssetId: str(save.UnityAssetId),
	ReferencedUnityAssetIds: Array.isArray(save.ReferencedUnityAssetIds) ? save.ReferencedUnityAssetIds : [], DataBlob: str(save.DataBlob) ?? '',
	DataBlobHash: str(save.DataBlobHash), PersistenceVersion: num(save.PersistenceVersion) ?? 0, OMVersion: num(save.OMVersion) ?? 0,
	SavedByAccountId: num(save.SavedByAccountId), SavedOnPlatform: num(save.SavedOnPlatform) ?? 0, SavedOnDeviceClass: num(save.SavedOnDeviceClass) ?? 0,
	Description: str(save.Description) ?? '', ModerationState: num(save.ModerationState) ?? 0, CreatedAt: str(save.CreatedAt) ?? '', UgcSubVersion: num(save.UgcSubVersion) ?? 0,
})
const saveWithoutUnityAssets = (save) => saveCore(save)
/**
 * One save as the restore screen reads it: each bundle as { UnityAssetId, UnityAsset, UnityAssetHash }, the main one
 * (the target's, else Windows) lifted to UnityAsset/UnityAssetHash, and no Tags. The raw stored save lacked those keys.
 */
function saveDetail(save, target) {
	const rows = (Array.isArray(save.UnitySubAssets) ? save.UnitySubAssets : []).filter((r) => r && typeof r === 'object')
	const bundles = rows.filter((r) => target === null || r.Target === target)
	const main = target === null ? rows.find((r) => r.Target === 0) ?? rows[0] : rows.find((r) => r.Target === target)
	const mainFile = typeof main?.Filename === 'string' && main.Filename ? main.Filename : null
	return {
		UnitySubAssets: bundles.map((r) => ({ UnityAssetId: str(r.UnityAssetId), UnityAsset: str(r.Filename), UnityAssetHash: str(r.Hash) })),
		ReferencedUnityAssets: Array.isArray(save.ReferencedUnityAssets) ? save.ReferencedUnityAssets : [],
		UnityAsset: mainFile, UnityAssetHash: mainFile && typeof main.Hash === 'string' && main.Hash ? main.Hash : null,
		...saveCore(save),
	}
}

// ---- the owner's edits ----

/** Tells the player (and anyone else named) what the room looks like now. */
const pushRoom = (room, ...ids) => notifyPlayers([...new Set(ids)], 'RoomUpdate', room)
/** The same, to everyone standing in the room too. */
export function pushRoomToRoom(room, ...ids) {
	const inRoom = allInstances().filter((i) => i.roomId === room.RoomId).flatMap((i) => i.players)
	pushRoom(room, ...inRoom, ...ids)
}
const envelope = (res, value, error = '') => res.json({ success: error === '', error, value })
const result = (res, fields) => res.json({ Success: fields.Success, Value: fields.Value ?? null, ErrorId: fields.ErrorId ?? null, Error: fields.Error ?? null })
const valueResult = (res, value, error = null) => res.json({ Value: value, Success: error === null, Error: error, error_id: null })
const NO_ROOM = { Success: false, ErrorId: 'Rooms.DoesntExist', Error: 'This room does not exist!' }
const NOT_OWNER = { Success: false, ErrorId: 'Rooms.NotOwner', Error: 'You are not the owner of this room!' }
const roomOf = (req) => getRoomById(Number(req.params.roomId))
const intOf = (v) => (/^-?\d+$/.test(String(v ?? '').trim()) ? Number(v) : NaN)

// "Create room": the game clones one of the base rooms under a new name.
rooms.post('/rooms/:roomId/clone', requireAccount, (req, res) => {
	const name = (field(req, 'name') || String(req.query.name ?? '')).trim()
	if (!name) return envelope(res, null, 'You must enter a name for your room.')
	const bad = roomNameRejection(name, 'room name')
	if (bad) return envelope(res, null, bad)
	if (getRoomByName(name)) return envelope(res, null, 'A room with that name already exists!')
	if (countRoomsByCreator(req.accountId) >= MAX_ROOMS_PER_ACCOUNT) return envelope(res, null, `You can only have ${MAX_ROOMS_PER_ACCOUNT} rooms.`)
	const room = cloneRoom(Number(req.params.roomId), name, req.accountId)
	if (!room) return envelope(res, null, "You can't clone this room!")
	auditRoom(req.accountId, room, `made the room ${room.Name} (a copy of room ${req.params.roomId})`)
	envelope(res, room)
})

// Name, description and picture, answered { Success, Value, ErrorId, Error }. The creator and co-owners: a
// co-owner put on the room (from the panel, say) to run it has to be able to change these too.
function creatorEdit(path, read) {
	rooms.put('/rooms/:roomId/' + path, requireAccount, (req, res) => {
		const room = roomOf(req)
		if (!room) return result(res, NO_ROOM)
		if (!canManageRoom(room, req.accountId)) {
			say('rooms', `account ${req.accountId} isn't an owner of room ${room.RoomId} (${room.Name}), so it can't change its ${path}`)
			return result(res, NOT_OWNER)
		}
		const patch = read(req, room, res)
		if (!patch) return
		pushRoom(editRoom(room.RoomId, (r) => Object.assign(r, patch)), req.accountId)
		auditRoom(req.accountId, room, `changed the ${path} of ${room.Name}` + (path === 'image' ? '' : `: ${JSON.stringify(Object.values(patch)[0])}`), { changes: patch })
		result(res, { Success: true })
	})
}
creatorEdit('description', (req) => ({ Description: censorSlurs(field(req, 'description')) }))
creatorEdit('name', (req, room, res) => {
	const name = field(req, 'name').trim()
	if (!name) return void result(res, { Success: false, ErrorId: 'Rooms.InvalidName', Error: 'You must enter a name for your room!' })
	const bad = roomNameRejection(name, 'room name')
	if (bad) return void result(res, { Success: false, ErrorId: 'Rooms.InvalidName', Error: bad })
	const taken = getRoomByName(name)
	if (taken && taken.RoomId !== room.RoomId) return void result(res, { Success: false, ErrorId: 'Rooms.AlreadyExists', Error: 'A room with that name already exists!' })
	return { Name: name }
})
creatorEdit('image', (req, _room, res) => {
	const imageName = field(req, 'imageName').trim()
	if (!imageName) return void result(res, { Success: false, ErrorId: 'Rooms.InvalidImage', Error: 'You must provide an image!' })
	return { ImageName: imageName }
})

// Settings any owner or co-owner may change, answered { success, error, value: room }.
function ownerEdit(path, read) {
	rooms.put('/rooms/:roomId/' + path, requireAccount, (req, res) => {
		const room = roomOf(req)
		if (!room) return envelope(res, null, 'This room does not exist!')
		if (!canManageRoom(room, req.accountId)) {
			say('rooms', `account ${req.accountId} isn't an owner of room ${room.RoomId} (${room.Name}), so it can't change its ${path}`)
			return envelope(res, null, 'You are not the owner of this room!')
		}
		const patch = read(req, res)
		if (!patch) return
		const updated = editRoom(room.RoomId, (r) => Object.assign(r, patch))
		auditRoom(req.accountId, room, `changed the ${path} of ${room.Name}: ${Object.entries(patch).map(([k, v]) => `${k} ${JSON.stringify(room[k] ?? null)} → ${JSON.stringify(v)}`).join(', ')}`, { changes: patch })
		pushRoom(updated, req.accountId)
		envelope(res, updated)
	})
}
ownerEdit('warning', (req, res) => {
	const warningMask = intOf(field(req, 'warningMask'))
	if (Number.isNaN(warningMask)) return void envelope(res, null, 'You must provide a valid warning mask!')
	const patch = { WarningMask: warningMask }
	if (req.body && typeof req.body.customWarning === 'string') patch.CustomWarning = req.body.customWarning
	return patch
})
ownerEdit('accessibility', (req, res) => {
	const accessibility = intOf(field(req, 'accessibility'))
	if (Number.isNaN(accessibility)) return void envelope(res, null, 'You must provide a valid accessibility!')
	return { Accessibility: accessibility }
})
ownerEdit('cloning', (req, res) => {
	const raw = field(req, 'cloningAllowed')
	if (!raw) return void envelope(res, null, 'You must provide cloningAllowed.')
	return { CloningAllowed: raw.toLowerCase() === 'true' }
})
const RESTRICTION_FIELDS = {
	supportsscreens: 'SupportsScreens', supportswalkvr: 'SupportsWalkVR', supportsteleportvr: 'SupportsTeleportVR', supportsvrlow: 'SupportsVRLow',
	supportsquest2: 'SupportsQuest2', supportsmobile: 'SupportsMobile', supportsjuniors: 'SupportsJuniors',
}
ownerEdit('restrictions', (req) => {
	const patch = {}
	for (const [key, value] of Object.entries(req.body ?? {})) {
		const name = RESTRICTION_FIELDS[key.toLowerCase()]
		if (name && typeof value === 'string') patch[name] = value.toLowerCase() === 'true'
	}
	return patch
})
ownerEdit('loadscreen', (req, res) => {
	const imageName = field(req, 'imageName').trim()
	if (!imageName) return void envelope(res, null, 'You must provide an image!')
	return { LoadScreens: [{ ImageName: imageName, Title: field(req, 'title'), Subtitle: field(req, 'subtitle') }] }
})

rooms.put('/rooms/:roomId/max_player_calculation_mode', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return valueResult(res, null, 'This room does not exist!')
	if (!canManageRoom(room, req.accountId)) return valueResult(res, null, 'You are not the owner of this room!')
	const raw = field(req, 'maxPlayerCalculationMode').trim()
	const mode = { allsubrooms: 0, onlyentrysubrooms: 1 }[raw.toLowerCase()] ?? (raw === '0' || raw === '1' ? Number(raw) : undefined)
	if (mode === undefined) return valueResult(res, null, 'You must provide a valid maxPlayerCalculationMode!')
	const updated = editRoom(room.RoomId, (r) => { r.MaxPlayerCalculationMode = mode })
	pushRoom(updated, req.accountId)
	valueResult(res, updated)
})

rooms.put('/rooms/:roomId/tags', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (!canManageRoom(room, req.accountId)) return res.status(403).end()
	const values = (name) => [req.body?.[name] ?? []].flat().filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean)
	const tags = values('tag')
	const autoTags = values('autoTag')
	const primaryGenre = values('primaryGenreTag')[0]
	if (!tags.length && !autoTags.length && primaryGenre === undefined) return envelope(res, null, 'You must provide a tag!')
	const updated = editRoomTags(room.RoomId, { toggle: tags.length === 1 ? tags[0] : undefined, autoTags, primaryGenre })
	pushRoom(updated, req.accountId)
	envelope(res, updated)
})

// Room XP: whether finishing things in the room pays XP, and how much a day.
rooms.post('/rooms/:roomId/experience', requireAccount, (req, res) => {
	const room = roomOf(req)
	const answer = (error = null) => res.json({ Success: error === null, Error: error, error_id: null })
	if (!room) return answer('This room does not exist!')
	if (!canManageRoom(room, req.accountId)) return res.status(403).end()
	editRoom(room.RoomId, (r) => {
		r.progressionEnabled = field(req, 'enabled').toLowerCase() === 'true'
		r.progressionDailyLimit = intOf(field(req, 'dailyLimit')) || 0
	})
	answer()
})

rooms.delete('/rooms/:roomId', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return result(res, NO_ROOM)
	if (room.CreatorAccountId !== req.accountId || room.IsDorm) return result(res, NOT_OWNER)
	deleteRoom(room.RoomId)
	auditRoom(req.accountId, room, `deleted their room ${room.Name}`)
	result(res, { Success: true })
})

// ---- roles: hosts, moderators and co-owners ----

rooms.get('/rooms/:roomId/roles', (req, res) => {
	const room = roomOf(req)
	res.json(room ? roomRoles(room) : [])
})

rooms.put('/rooms/:roomId/roles/:accountId', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	const target = Number(req.params.accountId)
	const raw = field(req, 'role').trim()
	const role = raw === '' ? ROLE.None : intOf(raw)
	if (Number.isNaN(role)) return envelope(res, null, 'You must provide a valid role!')
	if (target === req.accountId) {
		// answering an invite to this room
		if (raw === '') return envelope(res, null, 'You must provide a valid role!')
		const answered = answerRoomRoleInvite(room.RoomId, req.accountId, role)
		if (!answered) return envelope(res, null, 'You have no such invite to this room!')
		auditRoom(req.accountId, room, role === ROLE.None ? `turned down a role in ${room.Name}` : `accepted becoming ${ROLE_LABEL[role] ?? 'role ' + role} of ${room.Name}`)
		pushRoomToRoom(answered)
		return envelope(res, answered)
	}
	if (!canManageRoom(room, req.accountId)) return res.status(403).end()
	if (role === ROLE.None) {
		const removed = removeRoomRole(room.RoomId, target, req.accountId)
		if (!removed) return envelope(res, null, 'You cannot remove that role!')
		auditRoom(req.accountId, room, `took @${who(target)}'s role in ${room.Name} away`, { accountId: target })
		pushRoomToRoom(removed, target)
		return envelope(res, removed)
	}
	const updated = setRoomRole(room.RoomId, target, role, req.accountId)
	if (!updated) return envelope(res, null, 'Co-ownership must be invited, not granted!')
	auditRoom(req.accountId, room, `made @${who(target)} ${ROLE_LABEL[role] ?? 'role ' + role} of ${room.Name}`, { accountId: target, role })
	pushRoomToRoom(updated, target)
	envelope(res, updated)
})

const ROOM_CO_OWNER_INVITED = 62 // the message type the invite arrives as, in the inbox and live
rooms.put('/rooms/:roomId/roles/:accountId/invite', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room || room.CreatorAccountId !== req.accountId) return res.status(403).end()
	const role = intOf(field(req, 'role'))
	if (Number.isNaN(role)) return res.status(400).end()
	const target = Number(req.params.accountId)
	if (!getAccount(target)) return res.status(400).end()
	inviteRoomRole(room.RoomId, target, role, req.accountId)
	sendMessage(req.accountId, target, ROOM_CO_OWNER_INVITED, String(role), room.RoomId)
	auditRoom(req.accountId, room, `invited @${who(target)} to be ${ROLE_LABEL[role] ?? 'role ' + role} of ${room.Name}`, { accountId: target, role })
	res.json({ success: true })
})

rooms.put('/rooms/:roomId/creator', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (room.CreatorAccountId !== req.accountId) return res.status(403).end()
	const to = intOf(field(req, 'accountId'))
	if (Number.isNaN(to)) return envelope(res, null, 'You must provide an account!')
	if (to === req.accountId) return envelope(res, null, 'You already own this room!')
	if (!getAccount(to)) return envelope(res, null, 'That player does not exist!')
	const updated = transferRoomOwnership(room.RoomId, req.accountId, to)
	if (!updated) return envelope(res, null, 'A dorm cannot be given away!')
	auditRoom(req.accountId, room, `gave the room ${room.Name} to @${who(to)}`, { accountId: to })
	pushRoomToRoom(updated, req.accountId, to)
	envelope(res, updated)
})

// ---- subrooms ----

rooms.post('/rooms/:roomId/subrooms', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (room.CreatorAccountId !== req.accountId) return envelope(res, null, 'You are not the owner of this room!')
	const name = field(req, 'name').trim()
	if (!name) return envelope(res, null, 'You must enter a name for your subroom!')
	const bad = roomNameRejection(name, 'subroom name')
	if (bad) return envelope(res, null, bad)
	const updated = createSubRoom(room.RoomId, req.accountId, name)
	pushRoom(updated, req.accountId)
	envelope(res, updated)
})

rooms.delete('/rooms/:roomId/subrooms/:subRoomId', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (room.CreatorAccountId !== req.accountId) return envelope(res, null, 'You are not the owner of this room!')
	const done = deleteSubRoom(room.RoomId, Number(req.params.subRoomId))
	if (done === 'last_subroom') return envelope(res, null, "You can't delete a room's only subroom!")
	if (done === 'not_found' || !done) return envelope(res, null, 'This subroom does not exist!')
	pushRoom(done, req.accountId)
	envelope(res, done)
})

rooms.post('/rooms/:roomId/subrooms/:subRoomId/clone', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (room.CreatorAccountId !== req.accountId) return envelope(res, null, 'You are not the owner of this room!')
	const updated = cloneSubRoom(room.RoomId, Number(req.params.subRoomId), req.accountId)
	if (!updated) return envelope(res, null, 'This subroom does not exist!')
	pushRoom(updated, req.accountId)
	envelope(res, updated)
})

const subAccessibility = (raw) => {
	const n = intOf(raw)
	return [ACCESSIBILITY.Private, ACCESSIBILITY.Public, ACCESSIBILITY.Unlisted].includes(n) ? n : undefined
}

rooms.put('/rooms/:roomId/subrooms/:subRoomId/modify', requireAccount, (req, res) => {
	const room = roomOf(req)
	const subRoomId = Number(req.params.subRoomId)
	if (!room) return result(res, NO_ROOM)
	if (room.CreatorAccountId !== req.accountId) return result(res, NOT_OWNER)
	if (!room.SubRooms.some((s) => s.SubRoomId === subRoomId)) return result(res, { ...NO_ROOM, Error: 'This subroom does not exist!' })
	const name = field(req, 'name').trim()
	if (!name) return result(res, { Success: false, ErrorId: 'Rooms.InvalidName', Error: 'You must enter a name for your room!' })
	const bad = roomNameRejection(name, 'subroom name')
	if (bad) return result(res, { Success: false, ErrorId: 'Rooms.InvalidName', Error: bad })
	const maxPlayers = intOf(field(req, 'maxPlayers'))
	const updated = modifySubRoom(room.RoomId, subRoomId, {
		name, accessibility: subAccessibility(field(req, 'accessibility')), maxPlayers: maxPlayers > 0 ? maxPlayers : undefined,
	})
	pushRoom(updated, req.accountId)
	result(res, { Success: true })
})

rooms.put('/rooms/:roomId/subrooms/:subRoomId/accessibility', requireAccount, (req, res) => {
	const room = roomOf(req)
	const subRoomId = Number(req.params.subRoomId)
	if (!room) return envelope(res, null, 'This room does not exist!')
	if (room.CreatorAccountId !== req.accountId) return envelope(res, null, 'You are not the owner of this room!')
	const accessibility = subAccessibility(field(req, 'accessibility'))
	if (accessibility === undefined) return envelope(res, null, 'You must provide a valid accessibility!')
	const updated = modifySubRoom(room.RoomId, subRoomId, { accessibility })
	if (!updated) return envelope(res, null, 'This subroom does not exist!')
	pushRoom(updated, req.accountId)
	envelope(res, updated)
})

rooms.get('/rooms/:roomId/subrooms/:subRoomId/saves/:saveId(\\d+)', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return res.status(404).end()
	if (!canReadSaves(req, room)) return res.status(403).end()
	const save = subRoomSave(Number(req.params.subRoomId), Number(req.params.saveId))
	const target = /^-?\d+$/.test(String(req.query.unityAssetTarget ?? '')) ? Number(req.query.unityAssetTarget) : null
	return save ? res.json(saveDetail(save, target)) : res.status(404).end()
})

// ---- what the client asks before spawning into a room ----

rooms.get('/publishState/configs', (_req, res) =>
	res.json({ value: { UpdateMaxCount: 3, UpdateRollingWindowInDays: 365, UpdateExpirationInDays: 30, UpdateCooldownInDays: 45 }, success: true, error_id: null, error: null })
)

// ---- who may do what in the room they're in ----
// RecFlare's permission table (MIT, djdevin). By default only the room's managers (co-owner and up) may
// build; the creator can change any permission per subroom and per role on the permissions screen
// (PUT .../subrooms/:id/permissions). A manager gets the whole table, a row per permission and role,
// since that screen draws each cell from the row at exactly that role; anyone else gets just their own
// values, at role 0 and again at their role. Developers get the Maker Pen everywhere.

const BUILD_PERMISSIONS = ['CAN_USE_MAKER_PEN', 'CAN_USE_ROOM_RESET_BUTTON', 'CAN_USE_DELETE_ALL_BUTTON', 'CAN_SAVE_INVENTIONS', 'CAN_SPAWN_INVENTIONS', 'CAN_USE_PLAY_GIZMOS_TOGGLE']
const PERMISSION_ROLES = [ROLE.None, ROLE.Host, ROLE.Moderator, ROLE.CoOwner, ROLE.Creator]
const buildsByDefault = (role) => role >= ROLE.CoOwner

export function permissionTable(role, overrides, { makerPenEverywhere = false } = {}) {
	const names = [...new Set([...BUILD_PERMISSIONS, ...overrides.map((o) => o.Permission)])]
	const storedAt = (name, at) => overrides.find((o) => o.Permission === name && o.Role === at)
	const fromBelow = (name, at) => overrides.filter((o) => o.Permission === name && o.Role < at).reduce((best, o) => (best && best.Role > o.Role ? best : o), undefined)
	const inherited = (name, at) => fromBelow(name, at)?.Value ?? (BUILD_PERMISSIONS.includes(name) ? (buildsByDefault(at) ? 'True' : 'False') : undefined)
	const row = (Permission, Role, Value, Override, Type = 0) => ({ Override, Permission, Role, Type, Value })
	const out = []
	if (buildsByDefault(role)) {
		for (const at of PERMISSION_ROLES) {
			for (const name of names) {
				const own = storedAt(name, at)
				if (own) out.push(row(name, at, own.Value, true, own.Type))
				else {
					const value = inherited(name, at)
					if (value !== undefined) out.push(row(name, at, value, false))
				}
			}
		}
		if (makerPenEverywhere) {
			const own = out.find((p) => p.Permission === 'CAN_USE_MAKER_PEN' && p.Role === role)
			if (own) own.Value = 'True'
		}
		// the caller's own row is marked set: a default (Override false) row may read to the game as "not set",
		// and its own default for inventions is off, which greyed out Make Invention even for the creator
		for (const p of out) if (p.Role === role) p.Override = true
		// the caller's own row is marked set: a default (Override false) row reads to the game as "not set",
		// and its own default for inventions is off, which greyed out Make Invention even for the creator
		for (const p of out) if (p.Role === role) p.Override = true
	} else {
		const values = new Map()
		for (const name of names) {
			const value = storedAt(name, role)?.Value ?? inherited(name, role)
			if (value !== undefined) values.set(name, value)
		}
		if (makerPenEverywhere) values.set('CAN_USE_MAKER_PEN', 'True')
		for (const at of role === ROLE.None ? [ROLE.None] : [ROLE.None, role]) for (const [name, value] of values) out.push(row(name, at, value, true))
	}
	return out
}

rooms.get('/photon_access_token', requireAccount, (req, res) => {
	const instance = presenceOf(req.accountId)?.roomInstance
	const room = instance?.roomId ? getRoomById(instance.roomId) : null
	const role = roleIn(room, req.accountId)
	const overrides = typeof instance?.subRoomId === 'number' ? subRoomPermissions(instance.subRoomId) : []
	// the Maker Pen in every room is a per-player panel switch, not something a role brings
	const makerPenEverywhere = accountData(getAccount(req.accountId) ?? {}).makerPenEverywhere === true
	const permissions = permissionTable(role, overrides, { makerPenEverywhere })
	const mine = (name) => permissions.find((p) => p.Permission === name && p.Role === role)?.Value ?? '-'
	say('perms', `account ${req.accountId} in room ${instance?.roomId ?? 'none'} (instance ${instance?.roomInstanceId ?? 'none'}): role ${role}, pen ${mine('CAN_USE_MAKER_PEN')}, save inventions ${mine('CAN_SAVE_INVENTIONS')}, spawn inventions ${mine('CAN_SPAWN_INVENTIONS')}`)
	res.json({ Permissions: permissions, PhotonAccessToken: '', RoomInstanceId: instance?.roomInstanceId ?? null })
})

const toText = (v) => (typeof v === 'string' ? v : typeof v === 'boolean' ? (v ? 'True' : 'False') : typeof v === 'number' ? String(v) : '')
const toInt = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : /^-?\d+$/.test(String(v ?? '').trim()) ? Number(v) : undefined)

rooms.put('/rooms/:roomId/subrooms/:subRoomId/permissions', requireAccount, (req, res) => {
	const room = roomOf(req)
	if (!room) return valueResult(res, null, 'This room does not exist!')
	const subRoomId = Number(req.params.subRoomId)
	if (!room.SubRooms.some((s) => s.SubRoomId === subRoomId)) return valueResult(res, null, 'This subroom does not exist!')
	if (!canManageRoom(room, req.accountId)) return valueResult(res, null, 'You are not the owner of this room!')
	const entries = (Array.isArray(req.body) ? req.body : []).flatMap((e) => {
		const permission = typeof e?.Permission === 'string' ? e.Permission.trim() : ''
		const role = toInt(e?.Role)
		if (!permission || role === undefined) return []
		return [{ Permission: permission, Role: role, Override: e.Override === true || String(e.Override).toLowerCase() === 'true', Type: toInt(e.Type) ?? 0, Value: toText(e.Value) }]
	})
	setSubRoomPermissions(subRoomId, entries)
	valueResult(res, getRoomById(room.RoomId))
})

rooms.post('/rooms/:roomId/subrooms/:subRoomId/move', requireAccount, (req, res) => {
	const newRoomId = intOf(field(req, 'newRoomId'))
	const roomId = Number(req.params.roomId)
	if (Number.isNaN(newRoomId)) return valueResult(res, null, 'You must provide a valid newRoomId!')
	if (newRoomId === roomId) return valueResult(res, null, 'This subroom is already in that room!')
	const room = roomOf(req)
	if (!room) return valueResult(res, null, 'This room does not exist!')
	if (!canManageRoom(room, req.accountId)) return valueResult(res, null, 'You are not the owner of this room!')
	const target = getRoomById(newRoomId)
	if (!target) return valueResult(res, null, 'The destination room does not exist!')
	if (!canManageRoom(target, req.accountId)) return valueResult(res, null, 'You are not the owner of the destination room!')
	const moved = moveSubRoom(roomId, Number(req.params.subRoomId), newRoomId)
	if (typeof moved === 'string') return valueResult(res, null, moved === 'last_subroom' ? "You can't move a room's only subroom!" : 'This subroom does not exist!')
	pushRoom(moved, req.accountId)
	pushRoom(getRoomById(newRoomId), req.accountId)
	valueResult(res, moved)
})

// Rec Room Studio bundles: none are made on Blueprint, so there's never one to hand out.
rooms.get('/rooms/:roomId/subrooms/:subRoomId/unityasset', (_req, res) => res.status(404).end())
rooms.post('/unity_assets/baked/bulk', (_req, res) => res.json([]))

// Staff hide a room from the lists and search (it stays reachable by link).
rooms.put('/rooms/:roomId/exclude', requireAccount, (req, res) => {
	if (!isStaff(req.accountId)) return res.status(403).end()
	const raw = field(req, 'excluded').toLowerCase()
	const excluded = raw === 'true' || raw === '1' ? true : raw === 'false' || raw === '0' ? false : null
	if (excluded === null) return envelope(res, null, 'You must provide a valid excluded!')
	const room = roomOf(req)
	if (!room) return envelope(res, null, 'This room does not exist!')
	envelope(res, editRoom(room.RoomId, (r) => { r.ExcludeFromLists = excluded; r.ExcludeFromSearch = excluded }))
})

// Must come after every /rooms/:roomId/... path.
rooms.get('/rooms/:roomId', (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	return room ? res.json(room) : res.status(404).end()
})
