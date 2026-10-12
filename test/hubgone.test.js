// A game that closes without logging out: its player stops showing in the room once its hub connection
// is gone, instead of lingering until their presence runs out.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer, wait } from './harness.js'

process.env.BLUEPRINT_HUB_GRACE_MS = '300'
const { player } = useServer('hubgone')

test('a player whose game closed leaves the room and shows offline; a heartbeat brings them back where they were', async () => {
	const jack = await player('76561190000000981')
	const me = await player('76561190000000982')
	await jack.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + me.id)
	await me.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + jack.id)
	const rec = await (await jack.call('GET', '/svc/rooms/rooms?name=RecCenter')).json()
	const there = (await (await jack.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=0', 'application/x-www-form-urlencoded')).json()).roomInstance
	const instances = async () => (await (await me.call('GET', `/svc/match/room/${rec.RoomId}/instances`)).json())
	assert.ok((await instances()).some((i) => i.PlayerIds.includes(jack.id)))

	me.notes.length = 0
	jack.quit()
	await wait(800)
	assert.ok(!(await instances()).some((i) => i.PlayerIds.includes(jack.id)), 'jack is no longer listed in the Rec Center')
	const [seen] = await (await me.call('GET', '/svc/match/player?id=' + jack.id)).json()
	assert.equal(seen.isOnline, false)
	assert.ok(me.notes.some((n) => n.Id === 'PresenceUpdate' && n.Msg.playerId === jack.id && n.Msg.isOnline === false))

	// the game was still running after all: its heartbeat puts jack back in the same instance
	const back = await (await jack.call('POST', '/svc/match/player/heartbeat')).json()
	assert.equal(back.roomInstance?.roomInstanceId, there.roomInstanceId)
})
