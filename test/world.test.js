// The parts of RecNet that run once a player is in: settings, going to rooms, saving builds, uploads,
// friends and the live notification hub. Starts its own server with a throwaway data folder.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

const PORT = 4900 + Math.floor(Math.random() * 90)
const GAME = 'https://localhost:' + PORT
const dataDir = mkdtempSync(join(tmpdir(), 'blueprint-world-'))
let server

before(async () => {
	server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/index.js', import.meta.url))], {
		env: { ...process.env, BLUEPRINT_PORT: String(PORT), BLUEPRINT_DATA: dataDir, BLUEPRINT_BIND: '127.0.0.1' },
		stdio: 'ignore',
	})
	for (let i = 0; i < 50; i++) {
		try {
			await fetch(GAME + '/')
			return
		} catch {
			await new Promise((r) => setTimeout(r, 100))
		}
	}
	throw new Error('server did not start')
})

after(() => {
	server?.kill()
	setTimeout(() => rmSync(dataDir, { recursive: true, force: true }), 300).unref()
})

const form = (fields) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })

async function login(steamId) {
	const reply = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: steamId, ver: '20230616' }))).json()
	const token = reply.access_token
	const id = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub)
	const call = (method, path, body, type = 'application/json') =>
		fetch(GAME + path, {
			method,
			headers: { authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'content-type': type }) },
			body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body,
		})
	return { token, id, call }
}

let a, b

test('two players log in and get their settings, with the defaults on first read', async () => {
	a = await login('76561190000000101')
	b = await login('76561190000000102')
	const settings = await (await a.call('GET', '/svc/playersettings/playersettings')).json()
	assert.ok(settings.some((s) => s.Key === 'Recroom.OOBE' && s.PlayerId === a.id))
	assert.equal((await a.call('PUT', '/svc/playersettings/playersettings', 'key=PlayerSessionCount&value=3', 'application/x-www-form-urlencoded')).status, 200)
	const again = await (await a.call('GET', '/svc/api/api/settings/v2')).json()
	assert.equal(again.find((s) => s.Key === 'PlayerSessionCount').Value, '3')
	assert.ok(again.some((s) => s.Key === 'Recroom.OOBE')) // one PUT did not wipe the rest
})

let dorm

test('matchmaking with nowhere to be puts a player in their own dorm, made from the template', async () => {
	const reply = await (await a.call('POST', '/svc/match/matchmake/none', 'CorrelationId=abc', 'application/x-www-form-urlencoded')).json()
	assert.equal(reply.errorCode, 0)
	assert.equal(reply.correlationId, 'abc')
	const instance = reply.roomInstance
	assert.ok(instance.name.startsWith('@') && instance.name.endsWith("'s Dorm"))
	assert.ok(instance.location.length > 10) // the scene id; empty would be rejected
	assert.equal(instance.roomInstanceType, 2)
	assert.ok(instance.photonRoomId)
	dorm = await (await fetch(GAME + '/svc/rooms/rooms/' + instance.roomId)).json()
	assert.equal(dorm.IsDorm, true)
	assert.equal(dorm.CreatorAccountId, a.id)
	assert.ok('CurrentSave' in dorm.SubRooms[0])
	assert.equal(await (await a.call('GET', '/svc/rooms/dormroom/me')).json(), dorm.RoomId)
	// asking again keeps them where they are
	assert.equal((await (await a.call('POST', '/svc/match/matchmake/none')).json()).roomInstance.roomInstanceId, instance.roomInstanceId)
	const info = (await (await a.call('GET', '/svc/match/player/connection-info')).json()).value
	assert.equal(info.photonRoomId, instance.photonRoomId)
	assert.ok(info.photonAuthToken)
	const presence = await (await a.call('POST', '/svc/match/player/heartbeat', {})).json()
	assert.equal(presence.isOnline, true)
	assert.equal(presence.roomInstance.roomInstanceId, instance.roomInstanceId)
})

test('official rooms resolve by name and two players going to one share the instance, but nobody is re-placed into their own', async () => {
	const rec = await (await fetch(GAME + '/svc/rooms/rooms?name=RecCenter')).json()
	assert.equal(rec.Name, 'RecCenter')
	const first = (await (await a.call('POST', '/svc/match/matchmake/room/' + rec.RoomId)).json()).roomInstance
	assert.equal(first.name, '^RecCenter')
	const second = (await (await b.call('POST', '/svc/match/goto/room/RecCenter')).json()).roomInstance
	assert.equal(second.roomInstanceId, first.roomInstanceId)
	const again = (await (await a.call('POST', '/svc/match/matchmake/room/' + rec.RoomId)).json()).roomInstance
	assert.notEqual(again.roomInstanceId, first.roomInstanceId)
	assert.equal((await (await a.call('POST', '/svc/match/matchmake/room/999999')).json()).errorCode, 20)
	// A private instance of a public room: a fresh one, marked private, but still the room's own type (1 hangs the game).
	const alone = (await (await a.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=2', 'application/x-www-form-urlencoded')).json()).roomInstance
	assert.notEqual(alone.roomInstanceId, again.roomInstanceId)
	assert.equal(alone.isPrivate, true)
	assert.equal(alone.roomInstanceType, 0)
	// Cheering and favoriting a room toggle, and the "by me" lists follow.
	const cheer = (method) => a.call(method, `/svc/rooms/rooms/${rec.RoomId}/interactionby/me/cheer`)
	const fav = (method) => a.call(method, `/svc/rooms/rooms/${rec.RoomId}/interactionby/me/favorite`)
	const ids = async (path) => (await (await a.call('GET', path)).json()).map((r) => r.RoomId)
	assert.equal((await (await cheer('PUT')).json()).Cheered, true)
	assert.deepEqual(await ids('/svc/rooms/rooms/cheeredby/me'), [rec.RoomId])
	assert.equal((await (await cheer('PUT')).json()).Cheered, false)
	assert.deepEqual(await ids('/svc/rooms/rooms/cheeredby/me'), [])
	assert.equal((await (await fav('PUT')).json()).Favorited, true)
	assert.deepEqual(await ids('/svc/rooms/rooms/favoritedby/me'), [rec.RoomId])
	assert.equal((await (await fav('DELETE')).json()).Favorited, false)
	const hot = await (await fetch(GAME + '/svc/rooms/rooms/hot?tag=rro')).json()
	assert.ok(hot.Results.length > 5 && typeof hot.TotalResults === 'number')
	const visited = await (await a.call('GET', '/svc/rooms/rooms/visitedby/me')).json()
	assert.ok(visited.some((r) => r.Name === 'RecCenter'))
})

test('a build uploaded and saved in the dorm is what the next visit to the dorm loads', async () => {
	const upload = new FormData()
	upload.append('FileType', '1')
	upload.append('file', new Blob([Buffer.from('fake room scene bytes')]), 'room.dat')
	const stored = await (await fetch(GAME + '/svc/storage/upload', { method: 'POST', headers: { authorization: 'Bearer ' + a.token }, body: upload })).json()
	assert.match(stored.filename, /^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}$/)
	const download = await fetch(GAME + '/svc/cdn/room/' + stored.filename)
	assert.equal(await download.text(), 'fake room scene bytes')
	const part = await fetch(GAME + '/svc/cdn/room/' + stored.filename, { headers: { range: 'bytes=0-3' } })
	assert.equal(part.status, 206)
	assert.equal(await part.text(), 'fake')

	const sub = dorm.SubRooms[0].SubRoomId
	const saved = await (await a.call('POST', '/svc/rooms/rooms/' + dorm.RoomId + '/subrooms/' + sub + '/data', { SubRoomData: { Filename: stored.filename, Hash: 'h' }, PersistenceVersion: 200, Description: 'my build' })).json()
	assert.equal(saved.success, true)
	assert.equal(saved.error, null)
	assert.equal(saved.value.room.SubRooms[0].CurrentSave.DataBlob, stored.filename) // dorms publish straight away
	assert.equal((await (await b.call('POST', '/svc/rooms/rooms/' + dorm.RoomId + '/subrooms/' + sub + '/data', {})).json()).success, false)
	const back = (await (await a.call('POST', '/svc/match/matchmake/dorm')).json()).roomInstance
	assert.equal(back.dataBlob, stored.filename)
	const saves = await (await a.call('GET', '/svc/rooms/rooms/' + dorm.RoomId + '/subrooms/' + sub + '/saves')).json()
	assert.equal(saves.TotalResults, 1)
	const perms = await (await a.call('GET', '/svc/rooms/photon_access_token')).json()
	assert.ok(perms.Permissions.some((p) => p.Permission === 'CAN_USE_MAKER_PEN'))
})

test('friend requests arrive over the hub as they happen, and friends see where each other are', async () => {
	const negotiate = await (await b.call('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()
	assert.ok(negotiate.connectionToken)
	const received = []
	const ws = new WebSocket('wss://localhost:' + PORT + '/svc/notify/hub/v1?id=' + negotiate.connectionToken, {
		headers: { authorization: 'Bearer ' + b.token },
		rejectUnauthorized: false,
	})
	await new Promise((resolve, reject) => {
		ws.on('open', resolve)
		ws.on('error', reject)
	})
	ws.on('message', (data) => {
		for (const record of String(data).split('\u001e')) if (record) received.push(JSON.parse(record))
	})
	ws.send(JSON.stringify({ protocol: 'json', version: 1 }) + '\u001e')
	await new Promise((r) => setTimeout(r, 200))
	assert.deepEqual(received[0], {})
	assert.equal(received[1].target, 'OnConnect')

	const sent = await (await a.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + b.id)).json()
	assert.equal(sent.RelationshipType, 1)
	await new Promise((r) => setTimeout(r, 200))
	const notes = received.filter((m) => m.target === 'Notification').map((m) => JSON.parse(m.arguments[0]))
	assert.ok(notes.some((n) => n.Id === '1' && n.Msg.RelationshipType === 2)) // RelationshipChanged: request received
	assert.ok(notes.some((n) => n.Id === '2' && n.Msg.Type === 4)) // MessageReceived: friend invite

	const accepted = await (await b.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + a.id)).json()
	assert.equal(accepted.RelationshipType, 3)
	const list = await (await a.call('GET', '/svc/api/api/relationships/v2/get')).json()
	assert.deepEqual(list.map((r) => [r.PlayerID, r.RelationshipType]), [[b.id, 3]])
	// the id in a form body, not the query, finds the player too
	const removed = await (await a.call('POST', '/svc/api/api/relationships/v2/removefriend', 'PlayerId=' + b.id, 'application/x-www-form-urlencoded')).json()
	assert.deepEqual([removed.PlayerID, removed.RelationshipType], [b.id, 0])
	await a.call('POST', '/svc/api/api/relationships/v2/addfriend', 'id=' + b.id, 'application/x-www-form-urlencoded')
	const messages = await (await b.call('GET', '/svc/api/api/messages/v2/get')).json()
	assert.equal(messages[0].FromPlayerId, a.id)

	received.length = 0
	await a.call('POST', '/svc/match/matchmake/dorm')
	await new Promise((r) => setTimeout(r, 200))
	const presence = received.filter((m) => m.target === 'Notification').map((m) => JSON.parse(m.arguments[0])).find((n) => n.Id === 'PresenceUpdate')
	assert.equal(presence.Msg.playerId, a.id)
	assert.equal(presence.Msg.roomInstance.photonRoomId, '') // friends see where, not the Photon room
	ws.close()
})

test('the store catalogs, chat, clubs and telemetry the game reads at login all answer', async () => {
	const store = await (await a.call('GET', '/svc/econ/api/storefronts/v3/giftdropstore/3')).json()
	assert.ok(Array.isArray(store.StoreItems) && store.StoreItems.length > 0)
	assert.equal((await a.call('GET', '/svc/econ/api/storefronts/v3/giftdropstore/99999')).status, 404)
	assert.deepEqual(await (await a.call('GET', '/svc/chat/thread?maxCount=50&mode=0')).json(), [])
	assert.deepEqual(await (await a.call('GET', '/svc/clubs/club/mine/member')).json(), [])
	assert.deepEqual(await (await a.call('GET', '/svc/clubs/announcements/v2/mine/unread')).json(), [])
	assert.equal((await (await a.call('POST', '/svc/datacollection/data/heartbeat', {})).json()).Success, true)
})

test('the calls made around login answer with their expected shapes', async () => {
	const prog = await (await a.call('GET', '/svc/api/api/players/v2/progression/bulk?id=' + a.id + '&id=1')).json()
	assert.deepEqual(prog.map((p) => p.PlayerId), [a.id, 1])
	assert.equal(prog[1].Level, 99)
	assert.equal((await a.call('GET', '/svc/api/api/progressionEvents/active')).status, 204)
	assert.equal((await (await a.call('GET', '/svc/econ/api/storefronts/v4/balance/2')).json())[0].CurrencyType, 2)
	assert.equal((await (await a.call('GET', '/svc/api/api/PlayerReporting/v1/moderationBlockDetails')).json()).ReportCategory, 0)
	assert.ok(Array.isArray((await (await fetch(GAME + '/svc/api/api/rooms/v1/filters')).json()).PinnedFilters))
	assert.ok((await (await fetch(GAME + '/svc/cdn/config/LoadingScreenTipData')).json()).length > 0)
	assert.equal((await fetch(GAME + '/svc/cdn/config/RRPlusConfig_v3')).status, 200)
})
