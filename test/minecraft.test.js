// RecCraft's relay (src/minecraft.js) against a stand-in for Minecraft's Link: who a game is comes from its token,
// watchers can't play, chat is filtered. The real Minecraft is checked by hand with tools/mc-check.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const linkPort = Number(execFileSync(process.execPath, ['-e',
	"const s = require('net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close() })"]))
process.env.BLUEPRINT_MINECRAFT = '1'
process.env.BLUEPRINT_MC_LINK_PORT = String(linkPort)
const { useServer, wait } = await import('./harness.js')

// the stand-in: remembers every frame the server sends, answers RPC with "echo:<cmd>"
const frames = []
let fake, peer
before(() => new Promise((resolve) => {
	fake = net.createServer((socket) => {
		peer = socket
		let buffered = Buffer.alloc(0)
		socket.on('data', (data) => {
			buffered = Buffer.concat([buffered, data])
			while (buffered.length >= 4 && buffered.length >= 4 + buffered.readInt32LE(0)) {
				const body = buffered.subarray(4, 4 + buffered.readInt32LE(0))
				buffered = buffered.subarray(4 + body.length)
				const f = { op: body.readUInt8(0), who: body.readInt32LE(1), req: body.readInt32LE(5), payload: Buffer.from(body.subarray(9)) }
				frames.push(f)
				if (f.op === 0) send(100, 0, 0)
				if (f.op === 3) send(101, f.who, f.req, Buffer.from('echo:' + f.payload.toString()))
			}
		})
		socket.on('error', () => {})
	}).listen(linkPort, '127.0.0.1', resolve)
}))
after(() => { peer?.destroy(); fake.close() })

function send(op, who, req, payload = Buffer.alloc(0)) {
	const head = Buffer.alloc(13)
	head.writeInt32LE(9 + payload.length, 0); head.writeUInt8(op, 4); head.writeInt32LE(who, 5); head.writeInt32LE(req, 9)
	peer.write(Buffer.concat([head, payload]))
}

const { game, player } = useServer('minecraft')

async function join(p) {
	const ws = new WebSocket(game.replace('https', 'wss') + '/svc/minecraft/hub', { headers: { authorization: 'Bearer ' + p.token }, rejectUnauthorized: false })
	const got = []
	ws.on('message', (data) => got.push({ op: data.readUInt8(0), req: data.readInt32LE(1), body: data.subarray(5) }))
	await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
	const say = (op, req, payload = Buffer.alloc(0)) => { const head = Buffer.alloc(5); head.writeUInt8(op, 0); head.writeInt32LE(req, 1); ws.send(Buffer.concat([head, payload])) }
	await wait(300)
	return { ws, got, say }
}

test('a game needs a token; its name and rights come from the server, and chat is filtered', async () => {
	await assert.rejects(new Promise((resolve, reject) => {
		const ws = new WebSocket(game.replace('https', 'wss') + '/svc/minecraft/hub', { rejectUnauthorized: false })
		ws.on('open', resolve); ws.on('error', reject)
	}))

	const dev = await player('76561190000000101'), friend = await player('76561190000000102')
	const a = await join(dev), b = await join(friend)
	const welcomeA = JSON.parse(a.got.find((m) => m.op === 110).body), welcomeB = JSON.parse(b.got.find((m) => m.op === 110).body)
	assert.equal(welcomeA.canPlay, true) // the first account is the Developer
	assert.equal(welcomeB.canPlay, false)

	// OPEN carries the account's @username and its rights
	const open = frames.find((f) => f.op === 1 && f.who === friend.id)
	const nameLength = open.payload.readInt32LE(0)
	assert.equal(open.payload.toString('utf8', 4, 4 + nameLength), welcomeB.name)
	assert.equal(open.payload.readUInt8(4 + nameLength) & 1, 0)
	assert.equal(frames.find((f) => f.op === 1 && f.who === dev.id).payload.readUInt8(4 + welcomeA.name.length) & 3, 3)

	// the player number on every call is the token's account, whatever the game sends
	a.say(3, 7, Buffer.from('inv'))
	await wait(200)
	assert.equal(a.got.find((m) => m.op === 101 && m.req === 7).body.toString(), 'echo:inv')
	assert.equal(frames.find((f) => f.op === 3 && f.payload.toString() === 'inv').who, dev.id)

	// a watcher: no spawning, no building, no Steve commands; lookups are fine
	b.say(4, 1, Buffer.alloc(24))
	b.say(3, 2, Buffer.from('inv'))
	b.say(3, 3, Buffer.from('model 5'))
	await wait(200)
	assert.equal(b.got.find((m) => m.req === 1).body.readInt32LE(0), -5)
	assert.equal(b.got.find((m) => m.req === 2).body.toString(), 'ERR watching')
	assert.equal(b.got.find((m) => m.req === 3).body.toString(), 'echo:model 5')
	assert.ok(!frames.some((f) => f.op === 4 && f.who === friend.id))

	// chat, both directions, loses its slurs
	const word = /censorSlurs\('shut up you (\S+) lol'\)/.exec(readFileSync(fileURLToPath(new URL('./slurs.test.js', import.meta.url)), 'utf8'))[1]
	a.say(3, 8, Buffer.from('chat hi ' + word))
	b.say(12, 0, Buffer.from('rec room says ' + word))
	await wait(200)
	assert.ok(frames.some((f) => f.op === 3 && f.payload.toString() === 'chat hi [REDACTED]'))
	const said = frames.find((f) => f.op === 12)
	assert.equal(said.payload.toString('utf8', 4 + said.payload.readInt32LE(0)), 'rec room says [REDACTED]')

	// a tick for one game goes to that game only
	send(102, friend.id, 0, Buffer.from([1, 2, 3]))
	await wait(200)
	assert.ok(b.got.some((m) => m.op === 102 && m.body.length === 3))
	assert.ok(!a.got.some((m) => m.op === 102))

	// leaving closes the player on Minecraft's side
	b.ws.close()
	await wait(300)
	assert.ok(frames.some((f) => f.op === 2 && f.who === friend.id))
	a.ws.close()
})

test('a game can sign in with the id of its live hub connection instead of its token', async () => {
	const p = await player('76561190000000121')
	const id = (await (await p.call('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()).connectionToken
	const open = (query) => new Promise((resolve) => {
		const ws = new WebSocket(game.replace('https', 'wss') + '/svc/minecraft/hub' + query, { rejectUnauthorized: false })
		ws.on('message', (data) => { if (data.readUInt8(0) === 110) { resolve(JSON.parse(data.subarray(5))); ws.close() } })
		ws.on('error', () => resolve(null))
		ws.on('unexpected-response', () => resolve(null))
	})
	assert.equal(await open('?hub=' + id), null) // negotiated, but no hub connection is open with it yet
	const hub = new WebSocket(game.replace('https', 'wss') + '/svc/notify/hub/v1?&id=' + id, { headers: { authorization: 'Bearer ' + p.token }, rejectUnauthorized: false })
	await new Promise((resolve, reject) => { hub.on('open', resolve); hub.on('error', reject) })
	await wait(100)
	const welcome = await open('?hub=' + id)
	assert.ok(welcome) // now it says who the game is
	assert.equal((await open('?hub=' + id.replace(/.$/, id.endsWith('0') ? '1' : '0'))), null) // a made-up id doesn't
	hub.close()
	await wait(200)
	assert.equal(await open('?hub=' + id), null) // and it stops counting when the hub connection closes
})

test('builds belong to a room instance: the same instance shares a place, another copy of the room gets its own', async () => {
	const a = await player('76561190000000111'), b = await player('76561190000000112'), c = await player('76561190000000113')
	const rooms = await (await a.call('GET', '/svc/rooms/rooms/bulk?name=RecCenter')).json()
	const rec = rooms[0]
	const shared = (await (await a.call('POST', '/svc/match/matchmake/room/' + rec.RoomId)).json()).roomInstance
	assert.equal((await (await b.call('POST', '/svc/match/matchmake/room/' + rec.RoomId)).json()).roomInstance.roomInstanceId, shared.roomInstanceId)
	const alone = (await (await c.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=2', 'application/x-www-form-urlencoded')).json()).roomInstance
	assert.notEqual(alone.roomInstanceId, shared.roomInstanceId)

	const ga = await join(a), gb = await join(b), gc = await join(c)
	const ask = async (g, floor) => {
		const req = 100 + Math.floor(Math.random() * 1e6), payload = Buffer.alloc(4)
		payload.writeFloatLE(floor, 0)
		g.say(20, req, payload)
		await wait(200)
		return JSON.parse(g.got.find((m) => m.op === 101 && m.req === req).body)
	}
	const ra = await ask(ga, 0.5), rb = await ask(gb, 9), rc = await ask(gc, NaN)
	assert.equal(ra.key, rb.key) // same instance, same place
	assert.equal(ra.floor, 0.5)
	assert.equal(rb.floor, 0.5) // the first measurement is the room's floor for everyone in it
	assert.notEqual(rc.key, ra.key) // the private copy is somewhere else: its players never see the first one's builds
	assert.equal(rc.floor, null)
	// and each game is put in its instance's group, which is who gets shown whose Steve
	const groups = frames.filter((f) => f.op === 13)
	assert.equal(groups.find((f) => f.who === a.id).payload.readInt32LE(0), shared.roomInstanceId)
	assert.equal(groups.find((f) => f.who === c.id).payload.readInt32LE(0), alone.roomInstanceId)
	for (const g of [ga, gb, gc]) g.ws.close()
})
