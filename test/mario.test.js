// Mario 64 in Rec Room: the server passes each Mario's look to the other games in the same room, and only there.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import WebSocket from 'ws'
import { useServer, wait } from './harness.js'

import { readFileSync } from 'node:fs'
const { game, player, dataDir, panelOwner } = useServer('mario')
const serverLog = () => { try { return readFileSync(dataDir + '/server.log', 'utf8').split('\n').filter((l) => /devtools|mario/i.test(l)).join('\n') } catch { return '(no log)' } }

const connect = async (p) => {
	const ws = new WebSocket(game.replace('https', 'wss') + '/svc/mario/v1', { headers: { authorization: 'Bearer ' + p.token }, rejectUnauthorized: false })
	const got = []
	ws.on('message', (data) => got.push(Buffer.from(data)))
	await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
	return { ws, got }
}
const goto = async (p, room) => (await (await p.call('POST', '/svc/match/goto/room/' + room)).json()).roomInstance

test('a look goes to the others in the room, with whose it is, and to nobody else', async () => {
	const a = await player('76561190000000701'), b = await player('76561190000000702'), c = await player('76561190000000703')
	const room = await goto(a, 'RecCenter')
	assert.equal((await goto(b, 'RecCenter')).roomInstanceId, room.roomInstanceId)
	await goto(c, 'DormRoom') // somewhere else
	const A = await connect(a), B = await connect(b), C = await connect(c)

	const look = Buffer.concat([Buffer.from([1]), Buffer.alloc(66, 7)])
	A.ws.send(look)
	await wait(300)
	assert.equal(B.got.length, 1)
	assert.equal(B.got[0].readUInt8(0), 1)
	assert.equal(B.got[0].readInt32LE(1), a.id)
	assert.deepEqual(B.got[0].subarray(5), look.subarray(1))
	assert.equal(A.got.length, 0, 'not back to the sender')
	assert.equal(C.got.length, 0, 'not to another room')

	// something that happened (a punch, a coin) travels the same way
	B.ws.send(Buffer.from([3, 1, 42, 0, 0, 0]))
	await wait(300)
	assert.deepEqual([...A.got[0]], [3, ...new Uint8Array(new Int32Array([b.id]).buffer), 1, 42, 0, 0, 0])

	// junk: an op that isn't one, and something far too long
	A.ws.send(Buffer.from([9, 1, 2, 3]))
	A.ws.send(Buffer.concat([Buffer.from([1]), Buffer.alloc(4000)]))
	await wait(300)
	assert.equal(B.got.length, 1)

	// the sender leaves for another room: the room it left is told its Mario is gone, and its next look goes to the new room
	await goto(a, 'DormRoom')
	A.ws.send(look)
	await wait(300)
	assert.equal(B.got.length, 2)
	assert.equal(B.got[1].readUInt8(0), 2)
	assert.equal(B.got[1].readInt32LE(1), a.id)

	// a Mario whose game closes is gone for the room too
	B.ws.send(look)
	await wait(200)
	B.ws.close()
	await wait(300)
	A.ws.close(); C.ws.close()
})

test('a game the server does not know is turned away', async () => {
	const ws = new WebSocket(game.replace('https', 'wss') + '/svc/mario/v1?hub=nobody', { rejectUnauthorized: false })
	const outcome = await new Promise((resolve) => { ws.on('open', () => resolve('open')); ws.on('error', () => resolve('refused')); ws.on('unexpected-response', (_, res) => resolve(res.statusCode)) })
	assert.equal(outcome, 401)
})

test('Dev Tools commands: a developer reaches one player in the room; nobody else can send them', async () => {
	const dev = await player('76561190000000701'), b = await player('76561190000000702'), far = await player('76561190000000703')
	const panel = await panelOwner()
	assert.equal((await panel('PATCH', `/players/${dev.id}`, { role: 'Developer' })).status, 200)
	const room = await goto(dev, 'RecCenter')
	assert.equal((await goto(b, 'RecCenter')).roomInstanceId, room.roomInstanceId)
	await goto(far, 'DormRoom')
	const D = await connect(dev), B = await connect(b), F = await connect(far)
	const command = (target, kind, rest = Buffer.alloc(0)) => {
		const m = Buffer.alloc(6); m.writeUInt8(4, 0); m.writeInt32LE(target, 1); m.writeUInt8(kind, 5)
		return Buffer.concat([m, rest])
	}
	const where = Buffer.alloc(12); where.writeFloatLE(1.5, 0); where.writeFloatLE(2, 4); where.writeFloatLE(-3, 8)
	D.ws.send(command(b.id, 1, where))   // come to me
	D.ws.send(command(b.id, 2))          // freeze
	D.ws.send(command(far.id, 2))        // someone in another room: no
	await wait(300)
	assert.equal(B.got.length, 2, serverLog())
	assert.equal(B.got[0].readUInt8(0), 4)
	assert.equal(B.got[0].readInt32LE(1), dev.id)
	assert.equal(B.got[0].readUInt8(5), 1)
	assert.equal(B.got[0].readFloatLE(6), 1.5)
	assert.equal(B.got[1].readUInt8(5), 2)
	assert.equal(F.got.length, 0)

	// not a developer: dropped
	B.ws.send(command(dev.id, 2))
	await wait(300)
	assert.equal(D.got.filter((m) => m.readUInt8(0) === 4).length, 0)

	// send to the dorm: done by the server
	D.ws.send(command(b.id, 4))
	await wait(300)
	const there = (await (await dev.call('GET', '/svc/match/player?id=' + b.id)).json())[0].roomInstance
	assert.notEqual(there?.roomInstanceId, room.roomInstanceId)
	D.ws.close(); B.ws.close(); F.ws.close()
})

test('a game that never sends (not a Mario) still sees a Mario in the room it moved to', async () => {
	const a = await player('76561190000000704'), b = await player('76561190000000705')
	await goto(b, 'DormRoom')
	const B = await connect(b)            // connected in the dorm, then walks into the Rec Center: says nothing
	const room = await goto(a, 'RecCenter')
	assert.equal((await goto(b, 'RecCenter')).roomInstanceId, room.roomInstanceId)
	const A = await connect(a)
	A.ws.send(Buffer.concat([Buffer.from([1]), Buffer.alloc(66, 7)]))
	await wait(300)
	assert.equal(B.got.length, 1, serverLog())
	assert.equal(B.got[0].readInt32LE(1), a.id)
	A.ws.close(); B.ws.close()
})
