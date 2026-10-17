// The Matchmaking service: presence (who is online and where), and putting players into room
// instances, including their own dorm. Also hands the game its Photon credentials. Routes, shapes
// and the load-bearing quirks come from RecFlare's match worker (MIT, djdevin):
//   - an instance name starts with ^ so the client resolves the scene; a dorm's is @owner's Dorm
//   - never send a player back into the instance they are already in: the client keys the room
//     change off a changing roomInstanceId and hangs otherwise
//   - an empty `location` (the scene id) makes the client reject the session
import { Router } from 'express'
import { audit } from '../audit.js'
import { say } from '../log.js'
import { COACH_ID, getAccount, steamIdsOf } from '../accounts.js'
import { GAME_VERSION, config } from '../config.js'
import { db, getSetting, now } from '../db.js'
import { accountIdFromRequest, signClaims, verify } from '../jwt.js'
import { isConnected, notifyPlayer, notifyPlayers, onHubDisconnect } from './notify.js'
import {
	allInstances, clearPresence, createInstance, expirePresence, getInstance, joinableInstance, onlineAccountIds, ownedInstance, playersIn, presenceOf, touchPresence,
} from '../presence.js'
import { ACCESSIBILITY, ROLE, findRoom, getOrCreateDorm, getRoomById, isBannedFromRoom, recordVisit } from '../rooms.js'
import { field, idList, optionalAccount, requireAccount } from './common.js'
import { getClub, isClubMember, publicClubhouses } from './clubs.js'
import { getEvent, responseOf } from './events.js'
import { friendIds } from './social.js'
import { joinPartyOf, partyInviteFor } from './chat.js'

export const match = Router()

const ERROR = {
	Success: 0, PlayerNotOnline: 2, InsufficientSpace: 3, BannedFromRoom: 7, AlreadyInTargetInstance: 17, NoSuchRoom: 20,
	RoomIsPrivate: 25, EventIsPrivate: 35, RoomInviteExpired: 40, InstanceJoinNotPermitted: 76,
	// (RoomIsPrivate was 22, which the game's list has as RoomIsNotActive: it said "not active" for a private room)
}
const INSTANCE_TYPE = { Public: 0, Private: 1, Dormroom: 2 }
const EMPTY_CORRELATION_ID = '00000000-0000-0000-0000-000000000000'

const PHOTON_EXPERIMENTS = {
	networkTransformSyncInterval: 10.0,
	shouldUseUnreliableOnChange: false,
	shouldAvoidDiscontinuityRPCs: true,
	shouldAvoidRedundantDiscontinuity: false,
	r2RuntimeStaticBaking: true,
	r2AutoEmbodiment: true,
	r2RuntimeStaticBakingMinShapeThreshold: 1,
	r2UseCheapReplicas: true,
	shouldUseGameServerNetworking: false,
}

// Rec Room's own latency probe servers, served as RecFlare does. The client only ranks them; every
// instance is pinned to the one configured Photon region anyway.
const QOS_REGIONS = [
	{ id: 'us-west1', address: '34.169.254.144:50000' },
	{ id: 'europe-west1', address: '35.205.141.119:50000' },
	{ id: 'asia-northeast1', address: '35.200.67.228:50000' },
	{ id: 'us-east1', address: '34.73.244.122:50000' },
	{ id: 'us-central1', address: '34.69.179.51:50000' },
	{ id: 'northamerica-northeast1', address: '34.152.4.100:50000' },
]

const NULL_CONNECTION_INFO = {
	photonAuthToken: null, photonRealtimeAppId: null, photonVoiceAppId: null, photonChatAppId: null,
	photonRegion: null, photonRoomId: null, voiceConnectionInfo: null, voiceServerId: null,
}

const tokenVersion = (req) => {
	const header = req?.headers.authorization
	const payload = header ? verify(header.slice(7).trim()) : null
	return typeof payload?.['rn.ver'] === 'string' ? payload['rn.ver'] : null
}

function playerPayload(playerId, presence, callerVersion, viewerId = playerId) {
	const instance = presence?.roomInstance ?? null
	return {
		appVersion: presence?.appVersion || callerVersion || GAME_VERSION,
		deviceClass: presence?.deviceClass ?? 0,
		errorCode: 0,
		isOnline: presence != null,
		playerId,
		roomInstance: instance ? (viewerId === playerId ? publicInstance(instance) : seenInstance(instance)) : null,
		statusVisibility: presence?.statusVisibility ?? 0,
		vrMovementMode: presence?.vrMovementMode ?? 1,
		platform: presence?.platform ?? 0,
		...NULL_CONNECTION_INFO,
	}
}

/** What the client is told about an instance. The Photon room id only goes to the player joining it. */
/** A private instance, or one of a room set to Private (a dorm made private): not shown to anyone else. */
const hiddenInstance = (instance) => (instance.isPrivate && instance.roomInstanceType !== INSTANCE_TYPE.Dormroom) || getRoomById(instance.roomId)?.Accessibility === ACCESSIBILITY.Private

/**
 * A room as another player sees it. A private one is still sent, marked private and without what joining it takes
 * (the Photon room), and the game shows its own "Private Room" for it. Sending nothing instead (as this did) left
 * friends' games showing the last room they knew of, the dorm, and broke invites from there.
 */
function seenInstance(instance) {
	if (!hiddenInstance(instance)) return publicInstance(instance, false)
	return { ...publicInstance(instance, false), isPrivate: true }
}

function publicInstance(instance, withPhotonRoom = true) {
	return {
		roomInstanceId: instance.roomInstanceId,
		roomId: instance.roomId,
		subRoomId: instance.subRoomId,
		roomInstanceType: instance.roomInstanceType,
		location: instance.location,
		dataBlob: withPhotonRoom ? instance.dataBlob : '',
		eventId: 0,
		clubId: 0,
		roomCode: '',
		photonRegion: config.photon.region,
		photonRegionId: config.photon.region,
		photonRoomId: withPhotonRoom ? instance.photonRoomId : '',
		name: instance.name,
		maxCapacity: instance.maxCapacity,
		isFull: instance.isFull,
		isPrivate: instance.isPrivate,
		isInProgress: instance.isInProgress,
		EncryptVoiceChat: false,
	}
}

function instanceFields(room, subRoomId) {
	const subs = room.SubRooms ?? []
	const sub = (subRoomId === undefined ? undefined : subs.find((s) => s.SubRoomId === subRoomId)) ?? subs[0] ?? {}
	const save = sub.CurrentSave
	const dataBlob = save && typeof save.DataBlob === 'string' && save.DataBlob ? save.DataBlob : typeof sub.DataBlob === 'string' ? sub.DataBlob : ''
	const rawName = String(room.Name ?? 'Room')
	return {
		roomId: Number(room.RoomId),
		subRoomId: Number(sub.SubRoomId ?? 1),
		location: String(sub.UnitySceneId ?? ''),
		dataBlob,
		name: rawName.startsWith('^') || rawName.startsWith('@') ? rawName : '^' + rawName,
		maxCapacity: typeof sub.MaxPlayers === 'number' ? sub.MaxPlayers : 4,
		roomInstanceType: room.IsDorm ? INSTANCE_TYPE.Dormroom : INSTANCE_TYPE.Public,
		isDorm: !!room.IsDorm,
	}
}

function canEnter(room, accountId) {
	if (room.Accessibility === ACCESSIBILITY.Public || room.Accessibility === ACCESSIBILITY.Unlisted) return true
	if (room.CreatorAccountId === accountId) return true
	return (room.Roles ?? []).some((r) => r.AccountId === accountId && r.Role !== ROLE.None)
}

/** Finds or makes the instance a player should join for a room. */
function resolveInstance(room, accountId, { isPrivate = false, subRoomId, gate = false } = {}) {
	if (gate && !canEnter(room, accountId)) return { instance: null, errorCode: ERROR.RoomIsPrivate }
	const f = instanceFields(room, subRoomId)
	if (f.isDorm) return { instance: dormInstance(room, accountId, f), errorCode: ERROR.Success }
	const current = presenceOf(accountId)?.roomInstance?.roomInstanceId
	let instance = isPrivate ? null : joinableInstance(f.roomId, f.subRoomId, current)
	if (!instance) {
		instance = createInstance({
			ownerAccountId: accountId, roomId: f.roomId, subRoomId: f.subRoomId, location: f.location, dataBlob: f.dataBlob,
			name: f.name, maxCapacity: f.maxCapacity, isPrivate, roomInstanceType: f.roomInstanceType, // privacy is isPrivate; type 1 reads as an invalid instance
		})
	}
	return { instance, errorCode: ERROR.Success }
}

function dormInstance(room, ownerId, f = instanceFields(room)) {
	let instance = ownedInstance(f.roomId, room.CreatorAccountId)
	if (instance) {
		// a newer save than the one this instance was made with: the next person in gets the new one
		instance.dataBlob = f.dataBlob
		return instance
	}
	return createInstance({
		ownerAccountId: room.CreatorAccountId ?? ownerId, roomId: f.roomId, subRoomId: f.subRoomId, location: f.location,
		dataBlob: f.dataBlob, name: f.name, maxCapacity: f.maxCapacity, isPrivate: true, roomInstanceType: INSTANCE_TYPE.Dormroom,
	})
}

function playerDorm(accountId) {
	const account = getAccount(accountId)
	return getOrCreateDorm(accountId, account?.username)
}

/** Puts the player in the instance and tells their friends where they went. */
function enter(req, accountId, instance) {
	const before = presenceOf(accountId)
	touchPresence(accountId, { roomInstance: instance, appVersion: tokenVersion(req) ?? before?.appVersion ?? GAME_VERSION })
	if (before?.roomInstance?.roomInstanceId !== instance.roomInstanceId) recordVisit(instance.roomId, accountId)
	pushPresence(accountId)
}

/**
 * Moves an online player into their own dorm, as a kick does: their game follows the presence change.
 * Offline players are left alone. Returns the dorm instance, or null.
 */
/**
 * A brand-new player starts in Orientation, where the game's new-player flow (choosing a username and a
 * password) runs. The game loads it itself, without matchmaking, as instance -2; the presence has to say
 * that same instance or the next heartbeat reads it as out of sync and sends them to their dorm.
 * Ported from RecFlare's placeNewPlayerInOrientation.
 */
export function placeInOrientation(accountId) {
	const room = getRoomById(ORIENTATION_ROOM_ID)
	if (!room) return
	const f = instanceFields(room)
	touchPresence(accountId, {
		roomInstance: {
			roomInstanceId: -2, roomId: ORIENTATION_ROOM_ID, subRoomId: f.subRoomId, roomInstanceType: INSTANCE_TYPE.Public,
			location: f.location, dataBlob: f.dataBlob, photonRoomId: `rec.${ORIENTATION_ROOM_ID}`, name: f.name,
			maxCapacity: f.maxCapacity, isFull: false, isPrivate: false, isInProgress: false, EncryptVoiceChat: false,
		},
	})
}
const ORIENTATION_ROOM_ID = 13

export function sendToDorm(accountId) {
	if (!presenceOf(accountId)) return null
	const instance = dormInstance(playerDorm(accountId), accountId)
	touchPresence(accountId, { roomInstance: instance })
	pushPresence(accountId)
	return instance
}

export function pushPresence(accountId) {
	if (accountId === COACH_ID) return // Coach always looks offline to everyone else
	const presence = presenceOf(accountId)
	const friends = friendIds(accountId)
	if (friends.length === 0) return
	notifyPlayers(friends, 'PresenceUpdate', {
		playerId: accountId,
		statusVisibility: presence?.statusVisibility ?? 0,
		deviceClass: presence?.deviceClass ?? 0,
		vrMovementMode: presence?.vrMovementMode ?? 0,
		roomInstance: presence?.roomInstance ? seenInstance(presence.roomInstance) : null,
		isOnline: !!presence,
		appVersion: presence?.appVersion || GAME_VERSION,
	})
}

function matchmakeResult(req, res, errorCode, instance) {
	const correlationId = field(req, 'CorrelationId') || String(req.query.CorrelationId ?? req.query.correlationId ?? '') || EMPTY_CORRELATION_ID
	if (/^\/matchmake\/(v2|invite|chatinvite)\//.test(req.path)) {
		return res.json({
			ErrorCode: errorCode,
			CorrelationId: correlationId,
			RoomInstance: instance
				? {
						RoomInstanceId: instance.roomInstanceId, RoomId: instance.roomId, SubRoomId: instance.subRoomId, Location: instance.location,
						EventId: 0, ClubId: 0, RoomCode: '', Name: instance.name, MaxCapacity: instance.maxCapacity, IsFull: instance.isFull,
						IsPrivate: instance.isPrivate, IsInProgress: instance.isInProgress, EncryptVoiceChat: false,
						RoomInstanceType: instance.roomInstanceType, MatchmakingPolicy: 0,
					}
				: null,
		})
	}
	res.json({ errorCode, result: errorCode, roomInstance: instance ? publicInstance(instance) : null, correlationId })
}

// ---- presence ----

match.post('/player/login', optionalAccount, (req, res) => {
	if (req.accountId !== null) {
		const lock = field(req, 'LoginLock')
		// A second game logging in to an account that's already playing (a shared one, like Coach) takes over;
		// the first game is pushed out, losing anything unsaved. Said in the log, since it looks like a random kick.
		const already = presenceOf(req.accountId)
		if (already?.loginLock && lock && already.loginLock !== lock) {
			const account = getAccount(req.accountId)
			say('login', `account ${req.accountId} (${account?.username ?? '?'}) logged in from another game while already playing${already.roomInstance ? ' in ' + already.roomInstance.name : ''}; the earlier game is pushed out`)
			audit('login', 'logged in from a second game while already playing; the first one was pushed out', { actor: account?.username ?? String(req.accountId), accountId: req.accountId })
		}
		touchPresence(req.accountId, { loginLock: lock || undefined, appVersion: tokenVersion(req) ?? GAME_VERSION })
	}
	res.status(200).end()
})

match.post('/player/exclusivelogin', (_req, res) => res.json({ errorCode: 0 }))

match.post('/player/logout', optionalAccount, (req, res) => {
	if (req.accountId !== null) {
		clearPresence(req.accountId)
		pushPresence(req.accountId)
	}
	res.status(200).end()
})

match.post('/player/notifydisconnect', (_req, res) => res.status(200).end())

match.post('/player/heartbeat', requireAccount, (req, res) => {
	const lock = field(req, 'LoginLock')
	const before = presenceOf(req.accountId)
	if (before && lock && before.loginLock && before.loginLock !== lock) return res.status(200).end() // an older session
	const presence = touchPresence(req.accountId, { appVersion: tokenVersion(req) ?? before?.appVersion ?? GAME_VERSION })
	if (!before) pushPresence(req.accountId) // back after being shown as gone
	res.json(playerPayload(req.accountId, presence, tokenVersion(req)))
})

// A game that closes without logging out drops its hub connection. Unless it reconnects soon (a scene load
// can drop it for a moment), its player is shown as gone at once: they used to stay "in the room" for up to
// two minutes after they left, until their presence ran out.
const HUB_GONE_GRACE_MS = Number(process.env.BLUEPRINT_HUB_GRACE_MS) || 20_000 // (tests shorten it)
onHubDisconnect((accountId) => {
	setTimeout(() => {
		if (isConnected(accountId) || !presenceOf(accountId)) return
		expirePresence(accountId)
		pushPresence(accountId)
	}, HUB_GONE_GRACE_MS).unref()
})

// Several players' presence at once.
const batchPlayers = (req, res) => {
	const ids = idList(req.query.id ?? req.body?.id)
	const viewer = accountIdFromRequest(req)
	res.json(ids.map((id) => playerPayload(id, id === COACH_ID && id !== viewer ? null : presenceOf(id), undefined, viewer)))
}
match.get('/player', batchPlayers)
match.post('/player', batchPlayers)

match.put('/player/statusvisibility', optionalAccount, (req, res) => {
	const value = Number(field(req, 'statusVisibility'))
	if (req.accountId !== null && !Number.isNaN(value)) {
		touchPresence(req.accountId, { statusVisibility: value })
		pushPresence(req.accountId)
	}
	res.status(200).end()
})

match.get('/player/avoidjuniors', requireAccount, (_req, res) => res.json(false))
match.put('/player/avoidjuniors', requireAccount, (req, res) => res.json(/^true$/i.test(field(req, 'avoidJuniors'))))

match.get('/tachyon', (req, res) => res.json(presenceOf(Number(req.query.id))?.roomInstance?.roomInstanceId ?? 0))

// ---- matchmaking ----

// Stay where you are, or go home.
match.post(['/matchmake/none', '/goto/none'], requireAccount, (req, res) => {
	const current = presenceOf(req.accountId)?.roomInstance
	// Orientation (-2) is loaded by the game itself; a matchmake from there goes home, not back into it
	const instance = current && current.roomInstanceId !== -2 ? current : dormInstance(playerDorm(req.accountId), req.accountId)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, 0, instance)
})

match.post(['/matchmake/dorm', '/goto/dorm'], requireAccount, (req, res) => {
	const instance = dormInstance(playerDorm(req.accountId), req.accountId)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, 0, instance)
})

function matchmakeRoom(req, res) {
	const key = String(req.params.roomId ?? req.params.room ?? '')
	if (/^(dorm|dormroom)$/i.test(key)) {
		const instance = dormInstance(playerDorm(req.accountId), req.accountId)
		enter(req, req.accountId, instance)
		return matchmakeResult(req, res, 0, instance)
	}
	const room = findRoom(key)
	if (!room) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	if (isBannedFromRoom(room.RoomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	const subRoomId = req.params.subRoomId === undefined ? undefined : Number(req.params.subRoomId)
	const joinMode = Number(field(req, 'JoinMode')) || 0
	const { instance, errorCode } = resolveInstance(room, req.accountId, { isPrivate: joinMode === 2, subRoomId, gate: true })
	if (!instance) return matchmakeResult(req, res, errorCode, null)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, 0, instance)
}

match.post(['/matchmake/room/:roomId/:subRoomId', '/matchmake/v2/room/:roomId/:subRoomId'], requireAccount, matchmakeRoom)
match.post(['/matchmake/room/:roomId', '/matchmake/v2/room/:roomId', '/goto/room/:room'], requireAccount, matchmakeRoom)

// Join a friend where they are.
match.post(['/matchmake/player/:playerId', '/matchmake/v2/player/:playerId', '/goto/player/:playerId'], requireAccount, (req, res) => {
	const target = presenceOf(Number(req.params.playerId))?.roomInstance
	if (!target || target.isPrivate) return matchmakeResult(req, res, 2, null) // PlayerNotOnline
	if (isBannedFromRoom(target.roomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	enter(req, req.accountId, target)
	matchmakeResult(req, res, 0, target)
})

match.post(['/matchmake/instance/:instanceId'], requireAccount, (req, res) => {
	const instance = getInstance(req.params.instanceId)
	if (!instance) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	if (isBannedFromRoom(instance.roomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, 0, instance)
})

// ---- invites: "come join me" ----
// Ported from RecFlare's match worker (MIT, djdevin). An invite is a row (its id is what the game
// redeems) plus a MessageReceived frame. This build is past the 20230414 cutoff, so it gets the v2
// message: type 6, with Data a JSON string naming the invite.

const INVITE_TTL_MS = 5 * 60_000
const GAME_INVITE_V2 = 6
const PLAY_TOGETHER = 22

function dropExpiredInvites() {
	db.prepare('DELETE FROM room_invites WHERE created_at < ?').run(new Date(Date.now() - INVITE_TTL_MS).toISOString())
}

const inviteDto = (row) => ({ RoomInviteId: row.id, FromPlayerId: row.from_player_id, ToPlayerId: row.to_player_id, RoomId: row.room_id })

match.post('/invite', requireAccount, (req, res) => {
	const toId = Number.parseInt(field(req, 'playerId'), 10)
	if (!Number.isInteger(toId) || toId === 0) return res.status(400).end()
	const instance = getInstance(Number.parseInt(field(req, 'roomInstanceId'), 10)) ?? null
	dropExpiredInvites()
	const id = Number(db.prepare('INSERT INTO room_invites (from_player_id, to_player_id, room_id, created_at) VALUES (?, ?, ?, ?)')
		.run(req.accountId, toId, instance?.roomId ?? null, now()).lastInsertRowid)
	const row = db.prepare('SELECT * FROM room_invites WHERE id = ?').get(id)
	// Not kept in the inbox: an invite is only good for a few minutes, so it is a live message.
	notifyPlayer(toId, 2, {
		Id: Date.now(), FromPlayerId: req.accountId, ToPlayerId: toId, Type: GAME_INVITE_V2,
		Data: JSON.stringify({ InviteId: id, Name: instance?.name ?? '', InviteMode: PLAY_TOGETHER }),
		SentTime: now(), RoomId: instance?.roomId ?? null,
	})
	res.json(inviteDto(row))
})

// Redeeming an invite: join the inviter wherever they are now.
match.post('/matchmake/invite/:inviteId', requireAccount, (req, res) => {
	dropExpiredInvites()
	const invite = db.prepare('SELECT * FROM room_invites WHERE id = ?').get(Number(req.params.inviteId))
	if (!invite) return matchmakeResult(req, res, ERROR.RoomInviteExpired, null)
	if (invite.to_player_id !== req.accountId) return matchmakeResult(req, res, ERROR.InstanceJoinNotPermitted, null)
	const instance = presenceOf(invite.from_player_id)?.roomInstance
	if (!instance) return matchmakeResult(req, res, ERROR.PlayerNotOnline, null)
	if (presenceOf(req.accountId)?.roomInstance?.roomInstanceId === instance.roomInstanceId) {
		return matchmakeResult(req, res, ERROR.AlreadyInTargetInstance, null)
	}
	// This skips room matchmaking, so the head count and room bans are checked here.
	if (isBannedFromRoom(instance.roomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	if (instance.maxCapacity && playersIn(instance.roomInstanceId).length >= instance.maxCapacity) {
		return matchmakeResult(req, res, ERROR.InsufficientSpace, null)
	}
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, ERROR.Success, instance)
})

// Taking up a party invite from chat (the invite is a chat message: {Type: 1}): join the inviter where they are,
// a private room too (being invited is what lets you in), and join their party chat.
const CHAT_INVITE = { NotFound: 78, NotAnInvite: 80 }
match.post('/matchmake/chatinvite/:threadId/:messageId', requireAccount, (req, res) => {
	const { message, why } = partyInviteFor(Number(req.params.threadId), Number(req.params.messageId), req.accountId)
	if (why === 'missing') return matchmakeResult(req, res, CHAT_INVITE.NotFound, null)
	if (why === 'not-invite') return matchmakeResult(req, res, CHAT_INVITE.NotAnInvite, null)
	if (why === 'expired') return matchmakeResult(req, res, ERROR.RoomInviteExpired, null)
	const hostId = message.sender_id
	const instance = presenceOf(hostId)?.roomInstance
	if (!instance) return matchmakeResult(req, res, ERROR.PlayerNotOnline, null)
	joinPartyOf(hostId, req.accountId)
	if (presenceOf(req.accountId)?.roomInstance?.roomInstanceId === instance.roomInstanceId) return matchmakeResult(req, res, ERROR.AlreadyInTargetInstance, null)
	if (isBannedFromRoom(instance.roomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	if (instance.maxCapacity && playersIn(instance.roomInstanceId).length >= instance.maxCapacity) return matchmakeResult(req, res, ERROR.InsufficientSpace, null)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, ERROR.Success, instance)
})

/**
 * Puts a player into the room instance another player is in, as following them there would (the panel's
 * test players use this). Returns the instance, or why not.
 */
export function joinPlayerInstance(accountId, otherId) {
	const instance = presenceOf(otherId)?.roomInstance
	if (!instance) return { error: "They aren't in a room right now." }
	if (presenceOf(accountId)?.roomInstance?.roomInstanceId === instance.roomInstanceId) return { instance }
	if (instance.maxCapacity && playersIn(instance.roomInstanceId).length >= instance.maxCapacity) return { error: 'That room is full.' }
	if (isBannedFromRoom(instance.roomId, accountId)) return { error: "They're banned from that room." }
	enter(null, accountId, instance)
	return { instance }
}

/** Takes up the newest room invite a player has from someone (or from anyone): joins the inviter. */
export function acceptLatestInvite(accountId, fromId = null) {
	dropExpiredInvites()
	const invite = db.prepare(`SELECT * FROM room_invites WHERE to_player_id = ? ${fromId === null ? '' : 'AND from_player_id = ?'} ORDER BY id DESC LIMIT 1`)
		.get(...(fromId === null ? [accountId] : [accountId, fromId]))
	if (!invite) return { error: 'No invite to accept (they last a few minutes).' }
	return joinPlayerInstance(accountId, invite.from_player_id)
}

// Joining a player event: the event's room (and subroom), behind a check on the event. A private
// event lets in its creator and anyone invited or answering; unknown and private look the same.
match.post('/matchmake/event/:eventId', requireAccount, (req, res) => {
	const event = getEvent(Number(req.params.eventId))
	if (!event) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	const open = event.Accessibility === ACCESSIBILITY.Public || event.Accessibility === ACCESSIBILITY.Unlisted
	if (!open && event.CreatorPlayerId !== req.accountId && !responseOf(event.PlayerEventId, req.accountId)) {
		return matchmakeResult(req, res, ERROR.EventIsPrivate, null)
	}
	const room = findRoom(String(event.RoomId))
	if (!room) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	if (isBannedFromRoom(room.RoomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	const joinMode = Number(field(req, 'JoinMode')) || 0
	const { instance, errorCode } = resolveInstance(room, req.accountId, { isPrivate: joinMode === 2, subRoomId: event.SubRoomId ?? undefined })
	if (!instance) return matchmakeResult(req, res, errorCode, null)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, ERROR.Success, instance)
})

// Going to a club's clubhouse: members only. "No such club", "no clubhouse" and "not a member" look
// the same, so non-members can't find out which clubs have one.
match.post('/matchmake/club/:clubId', requireAccount, (req, res) => {
	const club = getClub(Number(req.params.clubId))
	if (!club?.ClubhouseRoomId || !isClubMember(club.ClubId, req.accountId)) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	const room = findRoom(String(club.ClubhouseRoomId))
	if (!room) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	if (isBannedFromRoom(room.RoomId, req.accountId)) return matchmakeResult(req, res, ERROR.BannedFromRoom, null)
	const joinMode = Number(field(req, 'JoinMode')) || 0
	const { instance, errorCode } = resolveInstance(room, req.accountId, { isPrivate: joinMode === 2 })
	if (!instance) return matchmakeResult(req, res, errorCode, null)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, ERROR.Success, instance)
})

// The busiest public clubhouses right now, by how many players are standing in them.
match.get('/clubhousesearch/mostactivenow', (_req, res) => {
	const busy = publicClubhouses()
		.map((c) => ({ RoomId: c.clubhouse_room_id, ClubId: c.id, PlayerCount: onlineAccountIds().filter((id) => presenceOf(id)?.roomInstance?.roomId === c.clubhouse_room_id).length }))
		.filter((c) => c.PlayerCount > 0)
		.sort((a, b) => b.PlayerCount - a.PlayerCount || a.ClubId - b.ClubId)
	res.json(busy.slice(0, 50))
})

// Must come after every fixed /matchmake/... path.
match.post('/matchmake/:room', requireAccount, matchmakeRoom)

// ---- the Photon handoff ----

// The client asks the server, not its own config, for its Photon apps and the room it should join.
match.get('/player/connection-info', requireAccount, (req, res) => {
	let instance = presenceOf(req.accountId)?.roomInstance ?? null
	if (!instance && req.query.roomInstanceId) instance = getInstance(req.query.roomInstanceId)
	const presence = presenceOf(req.accountId)
	const photonAuthToken = signClaims({
		sub: String(req.accountId),
		'rn.platid': steamIdsOf(req.accountId)[0] ?? '',
		'rn.plat': String(presence?.platform ?? 0),
		'rn.deviceclass': String(presence?.deviceClass ?? 0),
		'rn.env': 'prod',
		exp: Math.floor(Date.now() / 1000) + 86400,
		aud: config.photon.realtimeAppId,
	})
	res.json({
		success: true,
		value: {
			photonAuthToken,
			photonRealtimeAppId: config.photon.realtimeAppId,
			photonVoiceAppId: config.photon.voiceAppId,
			photonChatAppId: config.photon.chatAppId,
			photonRegion: config.photon.region,
			photonRoomId: instance?.photonRoomId ?? '',
			voiceConnectionInfo: '',
			voiceServerId: '',
			experiments: PHOTON_EXPERIMENTS,
		},
		error: null,
	})
})

// The Blueprint patch reads the Photon apps from here when its own config has none, so they only have
// to be set once, on the panel's Server page. Not secret: every game is handed them anyway.
match.get('/blueprint/photon-apps', (_req, res) => res.json({
	realtimeAppId: config.photon.realtimeAppId,
	voiceAppId: config.photon.voiceAppId,
	chatAppId: config.photon.chatAppId,
	region: config.photon.region,
}))

// Who holds the Owner role (Owner of Blueprint tag): the patch asks once a session.
match.get('/blueprint/owners', (_req, res) => {
	const owners = getSetting('ownerAccounts')
	res.setHeader('Cache-Control', 'no-store')
	res.json(Array.isArray(owners) ? owners.filter((id) => Number.isInteger(id)) : [])
})

match.get('/player/qos', (_req, res) => res.json(QOS_REGIONS))
match.put(['/player/photonregionpings', '/player/gameserverregionpings'], (_req, res) => res.status(200).end())

match.post('/roominstance/:id/reportjoinresult', (_req, res) => res.status(200).end())
match.put('/roominstance/:id/inprogress', requireAccount, (req, res) => {
	const instance = getInstance(req.params.id)
	if (instance) instance.isInProgress = /^true$/i.test(field(req, 'isInProgress') || field(req, 'inProgress'))
	res.status(200).end()
})
match.put('/roominstance/:id/markprivate', requireAccount, (req, res) => {
	const instance = getInstance(req.params.id)
	if (instance && instance.ownerAccountId === req.accountId) instance.isPrivate = true
	res.status(200).end()
})

// The room's live instances, for the instance browser: everyone can see the public ones; a private one
// only shows to the players in it. Fullest first.
match.get('/room/:roomId/instances', requireAccount, (req, res) => {
	const roomId = Number(req.params.roomId)
	const mine = presenceOf(req.accountId)?.roomInstance?.roomInstanceId
	res.json(allInstances()
		.filter((i) => i.roomId === roomId && i.players.length > 0 && (!hiddenInstance(i) || i.roomInstanceId === mine))
		.sort((a, b) => b.players.length - a.players.length || a.roomInstanceId - b.roomInstanceId)
		// the browser's row: these six fields only, and PlayerIds must be there (a missing list fails the whole answer)
		.map((i) => ({
			RoomInstanceId: i.roomInstanceId, RoomId: i.roomId, SubRoomId: i.subRoomId,
			IsFull: i.maxCapacity > 0 && i.players.length >= i.maxCapacity, CreatedAt: i.createdAt, PlayerIds: i.players,
		})))
})
match.get(['/rooms/requiring/developer', '/rooms/requiring/rrplus'], (_req, res) => res.json([]))
