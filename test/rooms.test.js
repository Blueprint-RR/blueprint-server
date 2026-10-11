// Making and managing rooms: creating one (a clone of a base room), renaming it and its settings,
// roles, subrooms, deleting it, and finding rooms by name whatever their case.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { player } = useServer('rooms')

const form = (fields) => new URLSearchParams(fields).toString()
const call = async (p, method, path, fields) => (await p.call(method, '/svc/rooms' + path, fields === undefined ? undefined : form(fields), FORM)).json()

let owner, friend, room

test('the dorm door finds the dorm room whatever the case of its name', async () => {
	owner = await player('76561190000000981')
	friend = await player('76561190000000982')
	assert.equal((await call(owner, 'GET', '/rooms/bulk?name=dormroom'))[0]?.Name, 'DormRoom')
})

test('creating a room clones a base room as a private room the creator owns', async () => {
	const bases = await call(owner, 'GET', '/rooms/base')
	assert.ok(bases.length > 5 && bases.every((r) => r.CloningAllowed === true))
	assert.equal((await call(owner, 'POST', '/rooms/2/clone', { name: 'NotFromRecCenter' })).error, "You can't clone this room!")
	assert.equal((await call(owner, 'POST', '/rooms/25/clone', { name: 'bad name!' })).success, false)
	assert.equal((await call(owner, 'POST', '/rooms/25/clone', { name: 'RecCenter' })).error, 'A room with that name already exists!')
	const made = await call(owner, 'POST', '/rooms/25/clone', { name: 'MyPlace' })
	assert.equal(made.success, true)
	room = made.value
	assert.equal(room.Name, 'MyPlace')
	assert.equal(room.CreatorAccountId, owner.id)
	assert.equal(room.Accessibility, 0)
	assert.ok(room.RoomId >= 1000)
	assert.ok(room.SubRooms.length >= 1)
	assert.notEqual(room.SubRooms[0].SubRoomId, (await call(owner, 'GET', '/rooms/25')).SubRooms[0].SubRoomId)
	assert.deepEqual((await call(owner, 'GET', '/rooms/ownedby/me')).map((r) => r.Name).includes('MyPlace'), true)
})

test('the creator renames it and changes its settings; nobody else can', async () => {
	assert.equal((await call(friend, 'PUT', `/rooms/${room.RoomId}/name`, { name: 'Stolen' })).ErrorId, 'Rooms.NotOwner')
	assert.equal((await call(owner, 'PUT', `/rooms/${room.RoomId}/name`, { name: 'RecCenter' })).ErrorId, 'Rooms.AlreadyExists')
	assert.deepEqual(await call(owner, 'PUT', `/rooms/${room.RoomId}/name`, { name: 'MyBetterPlace' }), { Success: true, Value: null, ErrorId: null, Error: null })
	await call(owner, 'PUT', `/rooms/${room.RoomId}/description`, { description: 'come hang out' })
	await wait()
	assert.ok(owner.notes.some((n) => n.Id === 'RoomUpdate' && n.Msg.Name === 'MyBetterPlace'))
	assert.equal((await call(owner, 'PUT', `/rooms/${room.RoomId}/accessibility`, { accessibility: 1 })).value.Accessibility, 1)
	assert.equal((await call(owner, 'PUT', `/rooms/${room.RoomId}/cloning`, { cloningAllowed: 'true' })).value.CloningAllowed, true)
	const tagged = await call(owner, 'PUT', `/rooms/${room.RoomId}/tags`, { tag: 'pvp' })
	assert.ok(tagged.value.Tags.some((t) => t.Tag === 'pvp'))
	const now = await call(owner, 'GET', `/rooms/${room.RoomId}`)
	assert.deepEqual([now.Name, now.Description], ['MyBetterPlace', 'come hang out'])
	assert.equal((await call(owner, 'GET', '/rooms/bulk?name=mybetterplace'))[0].RoomId, room.RoomId)
	assert.equal((await friend.call('PUT', `/svc/rooms/rooms/${room.RoomId}/warning`, form({ warningMask: 1 }), FORM)).status, 403)
})

test('roles: helpers are granted, co-owners are invited and accept', async () => {
	assert.equal((await call(owner, 'PUT', `/rooms/${room.RoomId}/roles/${friend.id}`, { role: 30 })).success, false) // co-owner must be invited
	assert.equal((await call(owner, 'PUT', `/rooms/${room.RoomId}/roles/${friend.id}`, { role: 20 })).success, true)
	await call(owner, 'PUT', `/rooms/${room.RoomId}/roles/${friend.id}/invite`, { role: 30 })
	const inbox = await (await friend.call('GET', '/svc/api/api/messages/v2/get')).json()
	assert.ok(inbox.some((m) => m.Type === 62 && m.RoomId === room.RoomId && m.Data === '30'))
	const accepted = await call(friend, 'PUT', `/rooms/${room.RoomId}/roles/${friend.id}`, { role: 30 })
	assert.equal(accepted.success, true)
	const roles = await call(owner, 'GET', `/rooms/${room.RoomId}/roles`)
	assert.equal(roles.find((r) => r.AccountId === friend.id).Role, 30)
	// a co-owner may now change settings
	assert.equal((await call(friend, 'PUT', `/rooms/${room.RoomId}/accessibility`, { accessibility: 2 })).success, true)
})

test('subrooms are added, cloned and deleted, never the last one', async () => {
	const added = await call(owner, 'POST', `/rooms/${room.RoomId}/subrooms`, { name: 'Lobby2' })
	const count = added.value.SubRooms.length
	const cloned = await call(owner, 'POST', `/rooms/${room.RoomId}/subrooms/${added.value.SubRooms.at(-1).SubRoomId}/clone`)
	assert.equal(cloned.value.SubRooms.length, count + 1)
	for (const sub of cloned.value.SubRooms.slice(1)) await call(owner, 'DELETE', `/rooms/${room.RoomId}/subrooms/${sub.SubRoomId}`)
	const last = (await call(owner, 'GET', `/rooms/${room.RoomId}`)).SubRooms[0]
	assert.equal((await call(owner, 'DELETE', `/rooms/${room.RoomId}/subrooms/${last.SubRoomId}`)).error, "You can't delete a room's only subroom!")
	const renamed = await call(owner, 'PUT', `/rooms/${room.RoomId}/subrooms/${last.SubRoomId}/modify`, { name: 'Main', maxPlayers: 8 })
	assert.equal(renamed.Success, true)
	assert.equal((await call(owner, 'GET', `/rooms/${room.RoomId}`)).SubRooms[0].MaxPlayers, 8)
})

test('the creator deletes the room; a dorm is never deleted', async () => {
	assert.equal((await call(friend, 'DELETE', `/rooms/${room.RoomId}`)).Success, false)
	assert.equal((await call(owner, 'DELETE', `/rooms/${room.RoomId}`)).Success, true)
	assert.equal((await owner.call('GET', `/svc/rooms/rooms/${room.RoomId}`)).status, 404)
	const dormId = await call(owner, 'GET', '/dormroom/me')
	assert.equal((await call(owner, 'DELETE', `/rooms/${dormId}`)).Success, false)
})

test('home screen rows and notification preferences answer', async () => {
	const hot = await (await owner.call('GET', '/svc/lists/algorithmiclists/HotList?type=1')).json()
	assert.equal(hot.Type, 1)
	assert.ok(hot.Entities.length > 0 && typeof hot.Entities[0].Id === 'string')
	assert.deepEqual(await (await owner.call('GET', '/svc/lists/algorithmiclists/SomethingElse?type=1')).json(), { Type: 1, Entities: [] })
	assert.ok((await (await owner.call('GET', '/svc/rooms/rooms/carousel/foryou?skip=0&take=100')).json()).Results.length > 0)
	assert.deepEqual(await (await owner.call('GET', '/svc/platformnotifications/preferences')).json(), { MutedCategories: [] })
})
