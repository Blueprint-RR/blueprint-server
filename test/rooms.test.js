// Making and managing rooms: creating one (a clone of a base room), renaming it and its settings,
// roles, subrooms, deleting it, and finding rooms by name whatever their case.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, form as authForm, useServer, wait } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('rooms')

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
	assert.equal((await (await friend.call('PUT', `/svc/rooms/rooms/${room.RoomId}/warning`, form({ warningMask: 1 }), FORM)).json()).success, false)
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

test('room bans: stored, kept out of every way in, kicked out at once, lifted, with history', async () => {
	const place = (await call(owner, 'POST', '/rooms/25/clone', { name: 'BanTest' })).value
	await call(owner, 'PUT', `/rooms/${place.RoomId}/accessibility`, { accessibility: 1 })
	const inside = (await (await friend.call('POST', `/svc/match/goto/room/${place.RoomId}`)).json()).roomInstance
	assert.equal(inside.roomId, place.RoomId)

	assert.equal((await friend.call('POST', `/svc/rooms/rooms/${place.RoomId}/bans`, form({ id: owner.id }), FORM)).status, 403) // not theirs
	assert.equal((await call(owner, 'POST', `/rooms/${place.RoomId}/bans`, { id: owner.id })).error, 'You cannot ban yourself!')
	const ban = await call(owner, 'POST', `/rooms/${place.RoomId}/bans`, { id: friend.id, reason: 'griefing', durationMinutes: 60 })
	assert.equal(ban.success, true)
	assert.equal(ban.value.Reason, 'griefing')
	await wait()
	assert.ok(friend.notes.some((n) => n.Id === '22' && n.Msg.Message.includes('griefing')), 'kicked with the reason')
	const where = await (await owner.call('GET', '/svc/match/player?id=' + friend.id)).json()
	assert.notEqual(where[0].roomInstance?.roomId, place.RoomId)

	const refused = await (await friend.call('POST', `/svc/match/goto/room/${place.RoomId}`)).json()
	assert.equal(refused.errorCode ?? refused.ErrorCode, 7)
	assert.equal((await (await friend.call('GET', `/svc/rooms/rooms/${place.RoomId}/bans/${friend.id}/isBanned`)).json()).value, true)
	assert.equal((await (await friend.call('GET', `/svc/rooms/Room_server/rooms/${place.RoomId}/bans/${friend.id}/isBanned`)).json()).Value, true)
	assert.deepEqual((await call(owner, 'GET', `/rooms/${place.RoomId}/bans`)).map((b) => b.accountId), [friend.id])

	assert.equal((await call(owner, 'DELETE', `/rooms/${place.RoomId}/bans/${friend.id}`)).success, true)
	assert.equal((await (await friend.call('GET', `/svc/rooms/rooms/${place.RoomId}/bans/${friend.id}/isBanned`)).json()).value, false)
	const history = await call(owner, 'GET', `/rooms/${place.RoomId}/bans/history?id=${friend.id}`)
	assert.equal(history.Value.ActiveBan, null)
	assert.deepEqual(history.Value.PreviousBans.map((b) => [b.Status, b.Reason]), [[2, 'griefing']])
	assert.equal((await (await friend.call('POST', `/svc/match/goto/room/${place.RoomId}`)).json()).roomInstance.roomId, place.RoomId)
})

test('only managers build by default; the creator changes permissions per subroom and role', async () => {
	const place = (await call(owner, 'GET', '/rooms/ownedby/me')).find((r) => r.Name === 'BanTest')
	const sub = place.SubRooms[0].SubRoomId
	const table = async (p) => (await (await p.call('GET', '/svc/rooms/photon_access_token')).json()).Permissions
	const value = (rows, name, role) => rows.find((r) => r.Permission === name && r.Role === role)?.Value
	// the friend is a visitor in the room: no delete-all, no maker pen
	assert.equal(value(await table(friend), 'CAN_USE_DELETE_ALL_BUTTON', 0), 'False')
	assert.equal(value(await table(friend), 'CAN_USE_MAKER_PEN', 0), 'False')
	// the creator, standing there too, gets the whole table: managers yes, others no
	await owner.call('POST', `/svc/match/goto/room/${place.RoomId}`)
	const mine = await table(owner)
	assert.equal(value(mine, 'CAN_USE_MAKER_PEN', 30), 'True')
	assert.equal(value(mine, 'CAN_SPAWN_INVENTIONS', 0), 'False')
	assert.ok(mine.some((r) => r.Role === 10) && mine.some((r) => r.Role === 255))

	// let everyone spawn inventions in this subroom
	const set = await owner.call('PUT', `/svc/rooms/rooms/${place.RoomId}/subrooms/${sub}/permissions`, [{ Permission: 'CAN_SPAWN_INVENTIONS', Role: 0, Override: true, Type: 0, Value: 'True' }])
	assert.equal((await set.json()).Success, true)
	assert.equal(value(await table(friend), 'CAN_SPAWN_INVENTIONS', 0), 'True')
	assert.equal(value(await table(friend), 'CAN_USE_DELETE_ALL_BUTTON', 0), 'False')
	assert.equal((await (await friend.call('PUT', `/svc/rooms/rooms/${place.RoomId}/subrooms/${sub}/permissions`, [])).json()).Success, false)
	// back to the default
	await owner.call('PUT', `/svc/rooms/rooms/${place.RoomId}/subrooms/${sub}/permissions`, [{ Permission: 'CAN_SPAWN_INVENTIONS', Role: 0, Override: false, Value: 'True' }])
	assert.equal(value(await table(friend), 'CAN_SPAWN_INVENTIONS', 0), 'False')
})

test('a subroom moves to another of your rooms, keeping its id and saves', async () => {
	const a = (await call(owner, 'GET', '/rooms/ownedby/me')).find((r) => r.Name === 'BanTest')
	const b = (await call(owner, 'POST', '/rooms/25/clone', { name: 'MoveTarget' })).value
	const added = await call(owner, 'POST', `/rooms/${a.RoomId}/subrooms`, { name: 'Annex' })
	const annex = added.value.SubRooms.at(-1).SubRoomId
	const move = (p, roomId, subId, newRoomId) => p.call('POST', `/svc/rooms/rooms/${roomId}/subrooms/${subId}/move`, form({ newRoomId }), FORM).then((r) => r.json())
	assert.equal((await move(friend, a.RoomId, annex, b.RoomId)).Success, false)
	const moved = await move(owner, a.RoomId, annex, b.RoomId)
	assert.equal(moved.Success, true, JSON.stringify(moved).slice(0, 300))
	assert.ok(!moved.Value.SubRooms.some((s) => s.SubRoomId === annex))
	assert.ok((await call(owner, 'GET', `/rooms/${b.RoomId}`)).SubRooms.some((s) => s.SubRoomId === annex && s.RoomId === b.RoomId))
	const only = (await call(owner, 'GET', `/rooms/${a.RoomId}`)).SubRooms
	assert.equal((await move(owner, a.RoomId, only[0].SubRoomId, b.RoomId)).Error, "You can't move a room's only subroom!")
})

test("Coach's dorm is its own room, never the template every dorm is copied from", async () => {
	const panel = await panelOwner()
	assert.equal((await panel('POST', '/players/1/steam', { steam: '76561190000000989' })).status, 200)
	const login = await (await fetch(GAME + '/svc/auth/connect/token', authForm({ grant_type: 'cached_login', platform: '0', platform_id: '76561190000000989', account_id: '1', ver: '20230616' }))).json()
	const coach = (method, path) => fetch(GAME + path, { method, headers: { authorization: 'Bearer ' + login.access_token } }).then((r) => r.json())
	const dorm = (await coach('POST', '/svc/match/matchmake/dorm')).roomInstance
	assert.ok(dorm.roomId >= 1000, 'a dorm of its own, not room 1')
	assert.equal((await coach('GET', '/svc/rooms/rooms/1')).Name, 'DormRoom')
})

test('the Maker Pen in rooms that are not yours is a panel switch, not part of being a Developer', async () => {
	const panel = await panelOwner()
	await owner.call('POST', '/svc/match/goto/room/RecCenter') // owner is account 2: a Developer
	const pen = async () => (await (await owner.call('GET', '/svc/rooms/photon_access_token')).json()).Permissions.find((r) => r.Permission === 'CAN_USE_MAKER_PEN' && r.Role === 0)?.Value
	assert.equal(await pen(), 'False')
	assert.equal((await panel('PATCH', `/players/${owner.id}`, { makerPenEverywhere: true })).status, 200)
	assert.equal(await pen(), 'True')
	await panel('PATCH', `/players/${owner.id}`, { makerPenEverywhere: false })
	assert.equal(await pen(), 'False')
})

test('a co-owner restores an older save, reads a save as the restore screen does, and edits the room', async () => {
	const creator = await player('76561190000000983')
	const helper = await player('76561190000000984')
	const made = (await call(creator, 'POST', '/rooms/25/clone', { name: 'RestoreMe' })).value
	const sub = made.SubRooms[0].SubRoomId
	const save = (p, file) => p.call('POST', `/svc/rooms/rooms/${made.RoomId}/subrooms/${sub}/data`, { SubRoomData: { Filename: file, Hash: 'h-' + file } }).then((r) => r.json())
	// not an owner yet: refused in the game's own envelope
	assert.equal((await save(helper, 'x.room')).success, false)
	// the panel makes them a co-owner outright, no invite
	const panel = await panelOwner()
	await panel('POST', `/rooms/${made.RoomId}/roles`, { player: String(helper.id), role: 30 })
	const first = (await save(helper, 'one.room')).value.subRoomDataSave
	await save(helper, 'two.room')
	const list = await (await helper.call('GET', `/svc/rooms/rooms/${made.RoomId}/subrooms/${sub}/saves/no_unity_assets?skip=0&take=10`)).json()
	assert.equal(list.TotalResults, 2)
	assert.ok(!('UnitySubAssets' in list.Results[0]) && 'UnityAssetId' in list.Results[0])
	const detail = await (await helper.call('GET', `/svc/rooms/rooms/${made.RoomId}/subrooms/${sub}/saves/${first.SubRoomDataSaveId}`)).json()
	assert.deepEqual([detail.DataBlob, detail.UnityAsset, 'Tags' in detail], ['one.room', null, false])
	const restored = await (await helper.call('POST', `/svc/rooms/rooms/${made.RoomId}/subrooms/${sub}/publish_save`, form({ subRoomDataSaveId: first.SubRoomDataSaveId }), FORM)).json()
	assert.equal(restored.success, true)
	assert.equal(restored.value.SubRooms[0].CurrentSave.DataBlob, 'one.room')
	assert.equal((await call(helper, 'PUT', `/rooms/${made.RoomId}/description`, { description: 'run by a co-owner' })).Success, true)
})

test('the panel edits anything about a room, changes its picture, and hands it over', async () => {
	const panel = await panelOwner()
	const maker = await player('76561190000000985')
	const heir = await player('76561190000000986')
	const made = (await call(maker, 'POST', '/rooms/25/clone', { name: 'PanelEdits' })).value
	const edited = await panel('PATCH', `/rooms/${made.RoomId}`, { description: 'set by staff', accessibility: 1, CloningAllowed: true, SupportsJuniors: false, warningMask: 2, customWarning: 'loud', maxPlayers: 8 })
	assert.equal(edited.status, 200)
	const room = await call(maker, 'GET', `/rooms/${made.RoomId}`)
	assert.deepEqual([room.Description, room.Accessibility, room.CloningAllowed, room.WarningMask, room.CustomWarning, room.SubRooms[0].MaxPlayers], ['set by staff', 1, true, 2, 'loud', 8])
	assert.equal((await panel('PATCH', '/rooms/2', { name: 'NotRecCenter' })).status, 400) // official rooms keep their names

	const jpeg = (await import('node:fs')).readFileSync(new URL('../static/room-images/Park.jpg', import.meta.url))
	const uploaded = await panel.upload(`/rooms/${made.RoomId}/image`, jpeg, 'image/jpeg')
	assert.equal(uploaded.status, 200)
	assert.equal((await call(maker, 'GET', `/rooms/${made.RoomId}`)).ImageName, uploaded.body.imageName)
	const photos = (await panel('GET', `/rooms/${made.RoomId}/photos`)).body
	assert.ok(photos.photos.some((p) => p.name === uploaded.body.imageName && p.takenHere))
	assert.equal((await panel('PATCH', `/rooms/${made.RoomId}`, { imageName: 'RecCenter.jpg' })).status, 200)
	assert.equal((await call(maker, 'GET', `/rooms/${made.RoomId}`)).ImageName, 'RecCenter.jpg')

	assert.equal((await panel('POST', `/rooms/${made.RoomId}/roles`, { player: '@nobody_here', role: 30 })).status, 404)
	assert.equal((await panel('POST', `/rooms/${made.RoomId}/creator`, { player: String(heir.id) })).status, 200)
	const after = await call(maker, 'GET', `/rooms/${made.RoomId}`)
	assert.equal(after.CreatorAccountId, heir.id)
	assert.ok(after.Roles.some((r) => r.AccountId === maker.id && r.Role === 30), 'the old creator stays on as co-owner')
	assert.equal((await panel('DELETE', `/rooms/${made.RoomId}/roles/${maker.id}`)).status, 200)
	assert.ok(!(await call(maker, 'GET', `/rooms/${made.RoomId}`)).Roles.some((r) => r.AccountId === maker.id))
	const log = JSON.stringify((await panel('GET', '/state')).body.audit)
	assert.ok(log.includes('edited the room PanelEdits') && log.includes('handed the room PanelEdits'))
})
