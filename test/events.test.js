// Player events: making them, RSVPs, invitations, the browser, joining, editing and cancelling.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { game: GAME, player } = useServer('events')

const hour = 3_600_000
const iso = (ms) => new Date(ms).toISOString()
const get = async (p, path) => (await (p ? p.call('GET', path) : fetch(GAME + path))).json()

let host, guest, stranger, roomId, eventId

test('making an event: the creator is going and gets told; bad times and long names are refused', async () => {
	host = await player('76561190000000601')
	guest = await player('76561190000000602')
	stranger = await player('76561190000000603')
	roomId = (await (await fetch(GAME + '/svc/rooms/rooms?name=RecCenter')).json()).RoomId
	const start = Date.now() - 5 * 60_000 // under way, so it shows as live too
	const make = (body) => host.call('POST', '/svc/api/api/playerevents/v2', body)
	assert.equal((await make({ Name: 'x'.repeat(65), RoomId: roomId })).status, 400)
	assert.equal((await make({ Name: 'Backwards', RoomId: roomId, StartTime: iso(start), EndTime: iso(start - hour) })).status, 400)
	assert.equal((await make({ Name: 'Too long', RoomId: roomId, StartTime: iso(start), EndTime: iso(start + 25 * hour) })).status, 400)

	const made = await (await make({ PlayerEvent: { Name: 'Paintball night', Description: 'bring friends', RoomId: roomId, StartTime: iso(start), EndTime: iso(start + 2 * hour), Accessibility: 0, Tags: ['#Game', 'meetup'] } })).json()
	assert.equal(made.Result, 0)
	eventId = made.PlayerEvent.PlayerEventId
	// Broadcasting from an instance shows on the event; null stops it.
	const cast = await (await host.call('POST', '/svc/api/api/playerevents/v1/broadcast', { PlayerEventId: eventId, BroadcastingRoomInstanceId: 77 })).json()
	assert.equal(cast.PlayerEvent.BroadcastingRoomInstanceId, 77)
	assert.equal((await (await host.call('POST', '/svc/api/api/playerevents/v1/broadcast', { PlayerEventId: eventId, BroadcastingRoomInstanceId: null })).json()).PlayerEvent.BroadcastingRoomInstanceId, null)
	assert.deepEqual(made.PlayerEvent.Tags.map((t) => t.Tag), ['game', 'meetup'])
	assert.deepEqual(made.TagModifyResult.Tags, ['game', 'meetup'])
	assert.equal(made.PlayerEvent.AttendeeCount, 1)
	assert.equal(made.PlayerEvent.ImageName, '')
	assert.ok(!('State' in made.PlayerEvent))
	await wait()
	const created = host.notes.find((n) => n.Id === '80')
	assert.equal(created.Msg.playerEventId, eventId)
	assert.match(created.Msg.startTime, /\.\d{7}Z$/) // the client's tick precision
})

test('the browser finds events by #tag and by words, and the room and live lists show them', async () => {
	const ids = (list) => list.map((e) => e.PlayerEventId)
	assert.deepEqual(ids(await get(null, '/svc/api/api/playerevents/v1/search?query=%23game')), [eventId])
	assert.deepEqual(ids(await get(null, '/svc/api/api/playerevents/v1/search?query=%23game%20%23coop')), [])
	assert.deepEqual(ids(await get(null, '/svc/api/api/playerevents/v1/search?query=paintball')), [eventId])
	assert.deepEqual(ids(await get(null, '/svc/api/api/playerevents/v1/searchlive')), [eventId])
	assert.deepEqual(ids(await get(null, `/svc/api/api/playerevents/v1/room/${roomId}`)), [eventId])
	assert.deepEqual(ids(await get(null, `/svc/api/api/playerevents/v1/bulk?id=${eventId}&id=999`)), [eventId])
	const detailed = await get(null, `/svc/api/api/playerevents/v1/${eventId}?includeDetails=true`)
	assert.deepEqual(detailed.tags.map((t) => t.tag), ['game', 'meetup'])
	assert.equal((await get(host, '/svc/api/api/playerevents/v1/all')).Created[0].PlayerEventId, eventId)
	assert.ok((await get(host, '/svc/api/api/playerevents/v1/tagfilters')).PinnedFilters.includes('game'))
})

test('a private event only lets in the people invited; an invitation lands in the inbox', async () => {
	const join = (p) => p.call('POST', `/svc/match/matchmake/event/${eventId}`)
	assert.equal((await (await join(stranger)).json()).errorCode, 35) // EventIsPrivate

	// only the host (or someone already on the list) can invite
	assert.equal((await stranger.call('POST', '/svc/api/api/playerevents/v1/bulkInvite', { PlayerEventId: eventId, InvitedPlayerIds: [stranger.id] })).status, 403)
	guest.notes.length = 0
	const invited = await (await host.call('POST', '/svc/api/api/playerevents/v1/bulkInvite', { PlayerEventId: eventId, InvitedPlayerIds: [guest.id, host.id] })).json()
	assert.equal(invited.Result, 0)
	await wait()
	const message = guest.notes.find((n) => n.Id === '2' && n.Msg.Type === 81)
	assert.equal(message.Msg.PlayerEventId, eventId)
	const inbox = await get(guest, '/svc/api/api/messages/v2/get')
	assert.ok(inbox.some((m) => m.Type === 81 && m.PlayerEventId === eventId))

	const joined = await (await join(guest)).json()
	assert.equal(joined.errorCode, 0)
	assert.equal(joined.roomInstance.roomId, roomId)
})

test('answering an event counts the people going and tells the one who answered', async () => {
	guest.notes.length = 0
	const respond = (Type) => guest.call('POST', '/svc/api/api/playerevents/v1/respond', { PlayerEventId: eventId, Type })
	assert.equal((await respond(3)).status, 400) // pending is not an answer
	assert.equal((await (await respond(0)).json()).PlayerEvent.AttendeeCount, 2)
	await wait()
	assert.equal(guest.notes.find((n) => n.Id === '83').Msg.PlayerEventResponse.Type, 0)
	assert.equal((await (await respond(2)).json()).PlayerEvent.AttendeeCount, 1)
	await respond(0)
	const responses = await get(null, `/svc/api/api/playerevents/v1/${eventId}/responses`)
	assert.deepEqual(responses.map((r) => [r.PlayerId, r.Type]).sort(), [[host.id, 0], [guest.id, 0]].sort())
})

test('only the host edits the event, everyone going hears about it, and cancelling tells them too', async () => {
	assert.equal((await guest.call('PUT', `/svc/api/api/playerevents/v2/${eventId}/name`, 'name=Mine', FORM)).status, 403)
	guest.notes.length = 0
	const renamed = await (await host.call('PUT', `/svc/api/api/playerevents/v2/${eventId}/name`, 'name=Paintball finals', FORM)).json()
	assert.equal(renamed.PlayerEvent.Name, 'Paintball finals')
	await wait()
	assert.equal(guest.notes.find((n) => n.Id === '81').Msg.name, 'Paintball finals')

	assert.equal((await (await host.call('PUT', `/svc/api/api/playerevents/v2/${eventId}/accessibility`, 'accessibility=Public', FORM)).json()).PlayerEvent.Accessibility, 1)
	assert.equal((await host.call('PUT', `/svc/api/api/playerevents/v2/${eventId}/accessibility`, 'accessibility=7', FORM)).status, 400)
	assert.deepEqual((await (await host.call('PUT', `/svc/api/api/playerevents/v2/${eventId}/tags`, ['coop'])).json()).PlayerEvent.Tags.map((t) => t.Tag), ['coop'])
	assert.equal((await (await host.call('PUT', `/svc/api/api/playerevents/v2/${eventId}/description`, 'description=new plan', FORM)).json()).PlayerEvent.Description, 'new plan')

	// now public, so their public events list shows it
	const theirs = await get(null, `/svc/api/api/playerevents/v1/all/${guest.id}`)
	assert.equal(theirs.Responses[0].PlayerEvent.PlayerEventId, eventId)

	guest.notes.length = 0
	assert.deepEqual(await (await host.call('DELETE', `/svc/api/api/playerevents/v2/delete/${eventId}`)).json(), { PlayerEvent: null, Result: 0, TagModifyResult: null })
	await wait()
	assert.equal(guest.notes.find((n) => n.Id === '82').Msg.PlayerEventId, eventId)
	assert.equal((await fetch(GAME + `/svc/api/api/playerevents/v1/${eventId}`)).status, 404)
	assert.deepEqual(await get(null, `/svc/api/api/playerevents/v1/${eventId}/responses`), [])
})
