// The Matchmaking service: presence (who is online and where), and putting players into room
// instances, including their own dorm. Also hands the game its Photon credentials. Routes, shapes
// and the load-bearing quirks come from RecFlare's match worker (MIT, djdevin):
//   - an instance name starts with ^ so the client resolves the scene; a dorm's is @owner's Dorm
//   - never send a player back into the instance they are already in: the client keys the room
//     change off a changing roomInstanceId and hangs otherwise
//   - an empty `location` (the scene id) makes the client reject the session
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { GAME_VERSION, config } from '../config.js'
import { signClaims, verify } from '../jwt.js'
import { notifyPlayers } from './notify.js'
import {
	clearPresence, createInstance, getInstance, joinableInstance, ownedInstance, presenceOf, touchPresence,
} from '../presence.js'
import { ACCESSIBILITY, ROLE, findRoom, getOrCreateDorm, recordVisit } from '../rooms.js'
import { field, idList, optionalAccount, requireAccount } from './common.js'
import { friendIds } from './social.js'

export const match = Router()

const ERROR = { Success: 0, NoSuchRoom: 20, RoomIsPrivate: 22, BannedFromRoom: 7 }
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
	const header = req.headers.authorization
	const payload = header ? verify(header.slice(7).trim()) : null
	return typeof payload?.['rn.ver'] === 'string' ? payload['rn.ver'] : null
}

function playerPayload(playerId, presence, callerVersion) {
	return {
		appVersion: presence?.appVersion || callerVersion || GAME_VERSION,
		deviceClass: presence?.deviceClass ?? 0,
		errorCode: 0,
		isOnline: presence != null,
		playerId,
		roomInstance: presence?.roomInstance ? publicInstance(presence.roomInstance) : null,
		statusVisibility: presence?.statusVisibility ?? 0,
		vrMovementMode: presence?.vrMovementMode ?? 1,
		platform: presence?.platform ?? 0,
		...NULL_CONNECTION_INFO,
	}
}

/** What the client is told about an instance. The Photon room id only goes to the player joining it. */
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
			name: f.name, maxCapacity: f.maxCapacity, isPrivate, roomInstanceType: isPrivate ? INSTANCE_TYPE.Private : f.roomInstanceType,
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

export function pushPresence(accountId) {
	const presence = presenceOf(accountId)
	const friends = friendIds(accountId)
	if (friends.length === 0) return
	notifyPlayers(friends, 'PresenceUpdate', {
		playerId: accountId,
		statusVisibility: presence?.statusVisibility ?? 0,
		deviceClass: presence?.deviceClass ?? 0,
		vrMovementMode: presence?.vrMovementMode ?? 0,
		roomInstance: presence?.roomInstance ? publicInstance(presence.roomInstance, false) : null,
		isOnline: !!presence,
		appVersion: presence?.appVersion || GAME_VERSION,
	})
}

function matchmakeResult(req, res, errorCode, instance) {
	const correlationId = field(req, 'CorrelationId') || String(req.query.CorrelationId ?? req.query.correlationId ?? '') || EMPTY_CORRELATION_ID
	if (/^\/matchmake\/(v2|invite)\//.test(req.path)) {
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
	res.json(playerPayload(req.accountId, presence, tokenVersion(req)))
})

// Several players' presence at once.
const batchPlayers = (req, res) => {
	const ids = idList(req.query.id ?? req.body?.id)
	res.json(ids.map((id) => playerPayload(id, presenceOf(id))))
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
	const instance = current ?? dormInstance(playerDorm(req.accountId), req.accountId)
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
	enter(req, req.accountId, target)
	matchmakeResult(req, res, 0, target)
})

match.post(['/matchmake/instance/:instanceId'], requireAccount, (req, res) => {
	const instance = getInstance(req.params.instanceId)
	if (!instance) return matchmakeResult(req, res, ERROR.NoSuchRoom, null)
	enter(req, req.accountId, instance)
	matchmakeResult(req, res, 0, instance)
})

// Must come after every fixed /matchmake/... path.
match.post('/matchmake/:room', requireAccount, matchmakeRoom)

// ---- the Photon handoff ----

// The client asks the server, not its own config, for its Photon apps and the room it should join.
match.get('/player/connection-info', requireAccount, (req, res) => {
	let instance = presenceOf(req.accountId)?.roomInstance ?? null
	if (!instance && req.query.roomInstanceId) instance = getInstance(req.query.roomInstanceId)
	const account = getAccount(req.accountId)
	const presence = presenceOf(req.accountId)
	const photonAuthToken = signClaims({
		sub: String(req.accountId),
		'rn.platid': account?.steam_id ?? '',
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

match.get('/room/:roomId/instances', requireAccount, (_req, res) => res.json([]))
match.get(['/rooms/requiring/developer', '/rooms/requiring/rrplus'], (_req, res) => res.json([]))
