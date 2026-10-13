// Importing rooms: a save from a later version of the game is made loadable, and a room comes out of it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game, player, panelOwner } = useServer('roomimport')

// a protobuf message, by hand: [field, value] where value is a number (varint) or a Buffer (bytes / a nested message)
const varint = (n) => { const out = []; let v = BigInt(n); do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b) } while (v); return Buffer.from(out) }
const message = (...pairs) => Buffer.concat(pairs.map(([field, value]) => (Buffer.isBuffer(value)
	? Buffer.concat([varint((field << 3) | 2), varint(value.length), value])
	: Buffer.concat([varint(field << 3), varint(value)]))))

test('a newer save is brought down to this game, and imports as a room', async () => {
	const panel = await panelOwner()
	const p = await player('76561190000000501')
	const known = Buffer.from(Object.keys(JSON.parse(readFileSync(new URL('../static/room-prefabs.json', import.meta.url), 'utf8')))[0], 'base64')
	const unknown = Buffer.alloc(16, 7)
	const view = (id, prefab) => message([1, Buffer.alloc(16, id)], [11, message([1, prefab])])
	const save = message([1, 38], [2, view(1, known)], [2, view(2, unknown)], [2, view(3, known)], [29, Buffer.from('om')], [30, 128], [37, 1])

	const { downgradeSave, GAME_ROOM_VERSION } = await import('../src/roomimport.js')
	const done = downgradeSave(save)
	assert.deepEqual({ version: done.report.version, to: done.report.toVersion, objects: done.report.objects, kept: done.report.kept }, { version: 128, to: GAME_ROOM_VERSION, objects: 3, kept: 2 })
	assert.equal(Object.values(done.report.dropped)[0], 1)
	// what is left: the two known objects, the other fields untouched, and the version this game writes
	assert.deepEqual(done.bytes, message([1, 38], [2, view(1, known)], [2, view(3, known)], [29, Buffer.from('om')], [30, GAME_ROOM_VERSION], [37, 1]))
	// a save this game could have written is left exactly as it is
	const old = message([1, 38], [2, view(1, unknown)], [30, 40])
	assert.deepEqual(downgradeSave(old).bytes, old)
	assert.throws(() => downgradeSave(Buffer.from('this is not a room save at all')))

	// through the panel: one uploaded save becomes a private room on a base room
	const bases = (await panel('GET', '/rooms/import')).body.bases
	assert.ok(bases.length > 3)
	const upload = async (bytes, query) => {
		const res = await panel.raw('POST', '/rooms/import?' + new URLSearchParams(query), bytes)
		return { status: res.status, body: await res.json().catch(() => null) }
	}
	assert.equal((await upload(Buffer.from('nope nope nope'), { filename: 'x.room', owner: String(p.id) })).body.rooms.length, 0)
	const made = await upload(save, { filename: 'My Cool Room.room', owner: String(p.id), base: String(bases[0].id) })
	assert.equal(made.status, 200, JSON.stringify(made.body))
	const room = made.body.rooms[0]
	assert.equal(room.name, 'My_Cool_Room')
	assert.deepEqual({ kept: room.subRooms[0].kept, objects: room.subRooms[0].objects }, { kept: 2, objects: 3 })
	// the game is told about it like any room, and can download its save
	const seen = await (await p.call('GET', '/svc/rooms/rooms/' + room.id + '?include=366')).json()
	assert.equal(seen.Name, 'My_Cool_Room')
	assert.equal(seen.CreatorAccountId, p.id)
	const blob = seen.SubRooms[0].CurrentSave.DataBlob
	const got = await fetch(game + '/svc/cdn/room/' + blob)
	assert.equal(got.status, 200)
	assert.deepEqual(Buffer.from(await got.arrayBuffer()), done.bytes)
	// a second import of the same name gets a name of its own
	assert.equal((await upload(save, { filename: 'My Cool Room.room', owner: String(p.id) })).body.rooms[0].name, 'My_Cool_Room2')
})
