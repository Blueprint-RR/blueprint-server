// The Rooms service: room records, browse lists, cheers and favorites, the owner's settings, and saving
// what gets built in a room. Routes and shapes follow RecFlare's rooms worker (MIT, djdevin). Notes
// from there that matter here:
//   - room lists are bare arrays, except /rooms/hot, /rooms/search and the carousels, which are
//     { Results, TotalResults }
//   - a subroom's saved scene loads from CurrentSave.DataBlob, so that key is always present
//   - a room save answers { success, error: null, value: { room, subRoomDataSave } }
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { GAME_ROLES } from '../jwt.js'
import { presenceOf } from '../presence.js'
import {
	ACCESSIBILITY, canManageRoom, favoritedRooms, findRoom, getInteraction, getOrCreateDorm, getPlayerData, getRoomById,
	getRoomsByIds, listableRooms, publishSave, roomsCreatedBy, saveSubRoom, searchRooms, setInteraction, setPlayerData,
	subRoomSaves, updateRoom, visitedRooms,
} from '../rooms.js'
import { field, idList, requireAccount } from './common.js'

export const rooms = Router()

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
rooms.get('/rooms/carousel/rising', (req, res) => res.json(paged(req, listableRooms(), 100)))
rooms.get('/rooms/base', (req, res) => res.json(page(req, listableRooms())))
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
rooms.get('/rooms/favoritedby/me', requireAccount, (req, res) => res.json(favoritedRooms(req.accountId, Number(req.query.skip) || 0, Number(req.query.take) || 100)))
rooms.get('/rooms/visitedby/me', requireAccount, (req, res) => res.json(visitedRooms(req.accountId, Number(req.query.skip) || 0, Number(req.query.take) || 100)))
rooms.get('/rooms/visitedby/:playerId', requireAccount, (req, res) =>
	res.json(visitedRooms(Number(req.params.playerId), Number(req.query.skip) || 0, Number(req.query.take) || 100).filter((r) => r.Accessibility === ACCESSIBILITY.Public))
)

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

rooms.get('/rooms/:roomId/experience', (_req, res) => res.json({ Enabled: false, DailyLimit: 0 }))
rooms.get('/rooms/:roomId/experience/player', (_req, res) => res.json([]))
rooms.get('/rooms/:roomId/similar', (_req, res) => res.json([]))
rooms.get('/rooms/:roomId/bans', requireAccount, (_req, res) => res.json([]))
rooms.get(['/rooms/:roomId/bans/:playerId/isBanned', '/Room_server/rooms/:roomId/bans/:playerId/isBanned'], (_req, res) => res.json(false))

// ---- saving what was built ----

const managed = (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	if (!room) {
		res.json({ success: false, error: 'This room does not exist!', value: null })
		return null
	}
	if (!canManageRoom(room, req.accountId)) {
		res.status(403).end()
		return null
	}
	return room
}

rooms.post('/rooms/:roomId/subrooms/:subRoomId/data', requireAccount, (req, res) => {
	if (!managed(req, res)) return
	const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}
	const result = saveSubRoom(Number(req.params.roomId), Number(req.params.subRoomId), req.accountId, body)
	if (!result) return res.json({ success: false, error: 'This subroom does not exist!', value: null })
	res.json({ success: true, error: null, value: { room: result.room, subRoomDataSave: result.save } })
})

rooms.post('/rooms/:roomId/subrooms/:subRoomId/publish_save', requireAccount, (req, res) => {
	if (!managed(req, res)) return
	const room = publishSave(Number(req.params.roomId), Number(req.params.subRoomId), Number(field(req, 'subRoomDataSaveId')))
	if (!room) return res.json({ success: false, error: 'That save does not exist.', value: null })
	res.json({ success: true, error: '', value: room })
})

const canReadSaves = (req, room) =>
	room.CreatorAccountId === req.accountId || presenceOf(req.accountId)?.roomInstance?.roomId === room.RoomId

rooms.get(['/rooms/:roomId/subrooms/:subRoomId/saves', '/rooms/:roomId/subrooms/:subRoomId/saves/no_unity_assets'], requireAccount, (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	if (!room) return res.json({ Results: [], TotalResults: 0, TotalCount: 0 })
	if (!canReadSaves(req, room)) return res.status(403).end()
	const saves = subRoomSaves(Number(req.params.subRoomId))
	res.json({ Results: page(req, saves, saves.length || 1), TotalResults: saves.length, TotalCount: saves.length })
})

// ---- the owner's edits ----

const editable = { description: 'Description', name: 'Name', warning: 'CustomWarning', image: 'ImageName' }
for (const [path, key] of Object.entries(editable)) {
	rooms.put('/rooms/:roomId/' + path, requireAccount, (req, res) => {
		const room = managed(req, res)
		if (!room) return
		const value = field(req, key) || field(req, key.toLowerCase()) || field(req, 'value')
		res.json({ success: true, error: '', value: updateRoom(room.RoomId, { [key]: value }) })
	})
}
rooms.put('/rooms/:roomId/accessibility', requireAccount, (req, res) => {
	const room = managed(req, res)
	if (!room) return
	const accessibility = Number(field(req, 'accessibility') || field(req, 'Accessibility'))
	if (!Number.isInteger(accessibility)) return res.json({ success: false, error: 'Bad accessibility.', value: null })
	res.json({ success: true, error: '', value: updateRoom(room.RoomId, { Accessibility: accessibility }) })
})

// ---- what the client asks before spawning into a room ----

rooms.get('/publishState/configs', (_req, res) =>
	res.json({ value: { UpdateMaxCount: 3, UpdateRollingWindowInDays: 365, UpdateExpirationInDays: 30, UpdateCooldownInDays: 45 }, success: true, error_id: null, error: null })
)

// Who may do what in the room they are in. Owners and co-owners get the Maker Pen; developers get it everywhere.
rooms.get('/photon_access_token', requireAccount, (req, res) => {
	const instance = presenceOf(req.accountId)?.roomInstance
	const perm = (Permission, Role, Override = true) => ({ Override, Permission, Role, Type: 0, Value: 'True' })
	const permissions = []
	for (const role of [0, 30]) {
		for (const name of ['CAN_USE_ROOM_RESET_BUTTON', 'CAN_USE_DELETE_ALL_BUTTON', 'CAN_SAVE_INVENTIONS', 'CAN_SPAWN_INVENTIONS', 'CAN_USE_PLAY_GIZMOS_TOGGLE']) {
			permissions.push(perm(name, role))
		}
	}
	permissions.push(perm('CAN_USE_MAKER_PEN', 30, false))
	const account = getAccount(req.accountId)
	if ((GAME_ROLES[account?.role] ?? []).includes('developer')) permissions.unshift(perm('CAN_USE_MAKER_PEN', 0))
	res.json({ Permissions: permissions, PhotonAccessToken: '', RoomInstanceId: instance?.roomInstanceId ?? null })
})

// Must come after every /rooms/:roomId/... path.
rooms.get('/rooms/:roomId', (req, res) => {
	const room = getRoomById(Number(req.params.roomId))
	return room ? res.json(room) : res.status(404).end()
})
