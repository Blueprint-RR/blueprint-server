// The built-in rooms' photos and load screens, nobody being a co-owner of the built-in rooms but Coach,
// the dorm's community board set from the panel (photos and videos), and test players joining you and
// taking up your invites.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('board')

const body = (fields) => new URLSearchParams(fields).toString()
let me, panel

test('built-in rooms have their own photos and load behind them', async () => {
	me = await player('76561190000000701') // account 2, the first player
	const fallback = readFileSync(new URL('../static/DefaultProfileImage.jpg', import.meta.url))
	for (const name of ['RecCenter.jpg', 'Paintball.jpg', 'LaserTagCyberJunk.jpg', 'tip.jpg']) {
		const res = await me.call('GET', '/svc/img/' + name)
		assert.equal(res.headers.get('content-type'), 'image/jpeg')
		assert.ok(!Buffer.from(await res.arrayBuffer()).equals(fallback), name + ' is its own picture')
	}
	const rec = await (await me.call('GET', '/svc/rooms/rooms/2')).json()
	assert.equal(rec.ImageName, 'RecCenter.jpg')
	assert.deepEqual(rec.LoadScreens, [{ ImageName: 'RecCenter.jpg', Title: '', Subtitle: '' }])
})

test('nobody but Coach owns the built-in rooms, so nobody else can save over them', async () => {
	const rec = await (await me.call('GET', '/svc/rooms/rooms/2')).json()
	assert.deepEqual(rec.Roles.map((r) => [r.AccountId, r.Role]), [[1, 255]])
	const save = await me.call('POST', `/svc/rooms/rooms/2/subrooms/${rec.SubRooms[0].SubRoomId}/data`, { SubRoomDataSaveId: 1 })
	assert.equal(save.status, 403)
})

test('the community board shows what the panel puts on it', async () => {
	panel = await panelOwner()
	const fresh = await (await me.call('GET', '/svc/api/api/communityboard/v2/current')).json()
	assert.equal(fresh.CurrentAnnouncement.Message, 'Welcome to Blueprint')
	assert.deepEqual([fresh.InstagramImages, fresh.Videos], [[], []])

	const jpeg = readFileSync(new URL('../static/room-images/Park.jpg', import.meta.url))
	const photo = await panel.upload('/board/media', jpeg, 'image/jpeg')
	assert.match(photo.body.name, /^board\/[0-9a-f-]{36}\.jpg$/)
	const clip = Buffer.alloc(4096, 7)
	const video = (await panel.upload('/board/media', clip, 'video/mp4')).body.name
	assert.equal((await panel.upload('/board/media', Buffer.from('hi'), 'text/plain')).status, 400)

	const saved = await panel('PUT', '/board', {
		message: 'Game night Friday!', moreInfoUrl: 'https://example.com', featuredPlayerId: me.id, featuredTitle: 'Builder of the week',
		featuredRoomIds: [2, 8], images: [{ imageName: photo.body.name, url: 'https://example.com/p' }, { imageName: '../../etc/passwd' }],
		videos: [{ blobName: video, thumbnail: photo.body.name, title: 'Trailer', description: 'Watch this', sourceUrl: 'https://youtube.com' }],
	})
	assert.equal(saved.status, 200)
	assert.equal(saved.body.images.length, 1) // the made-up name was dropped

	const board = await (await me.call('GET', '/svc/api/api/communityboard/v2/current')).json()
	assert.deepEqual(board.CurrentAnnouncement, { Message: 'Game night Friday!', MoreInfoUrl: 'https://example.com' })
	assert.deepEqual(board.FeaturedPlayer, { Id: me.id, TitleOverride: 'Builder of the week', UrlOverride: null })
	assert.deepEqual(board.FeaturedRoomGroup.Rooms.map((r) => r.RoomName), ['RecCenter', 'Dodgeball'])
	assert.deepEqual(board.InstagramImages, [{ ImageName: photo.body.name, ImageUrl: 'https://example.com/p' }])
	assert.equal(board.Videos[0].BlobName, video)

	// photos load from the image service; videos too, a range at a time
	assert.ok(Buffer.from(await (await me.call('GET', '/svc/img/' + photo.body.name)).arrayBuffer()).equals(jpeg))
	const part = await fetch(GAME + '/svc/img/' + video, { headers: { range: 'bytes=0-99' } })
	assert.equal(part.status, 206)
	assert.equal((await part.arrayBuffer()).byteLength, 100)
	assert.equal((await me.call('GET', '/svc/cdn/video/' + video.replace('board/', ''))).status, 200)

	// taking a video off the board deletes its file
	await panel('PUT', '/board', { ...saved.body, videos: [] })
	assert.equal((await me.call('GET', '/svc/img/' + video)).status, 404)
	assert.equal((await panel('PUT', '/board', { featuredPlayerId: 99999 })).status, 400)
})

test('a test player joins you, takes up your invite, and accepts a room role', async () => {
	await panel('POST', '/testing/players', { count: 1 })
	const tester = (await panel('GET', '/testing')).body.players[0]
	const act = (action) => panel('POST', `/testing/players/${tester.account}/act`, { action, target: me.id })
	assert.equal((await act('join')).status, 400) // I'm not in a room yet

	const mine = (await (await me.call('POST', '/svc/match/goto/room/Park')).json()).roomInstance
	assert.equal((await act('join')).status, 200)
	const where = await (await me.call('GET', '/svc/match/player?id=' + tester.account)).json()
	assert.equal(where[0].roomInstance.roomInstanceId, mine.roomInstanceId)

	// I move on and invite them; they follow
	const dorm = (await (await me.call('POST', '/svc/match/goto/dorm')).json()).roomInstance
	assert.equal((await act('accept-invite')).status, 400) // no invite yet
	await me.call('POST', '/svc/match/invite', body({ playerId: tester.account, roomInstanceId: dorm.roomInstanceId }), FORM)
	assert.equal((await act('accept-invite')).status, 200)
	const now = await (await me.call('GET', '/svc/match/player?id=' + tester.account)).json()
	assert.equal(now[0].roomInstance.roomInstanceId, dorm.roomInstanceId)

	// a room of mine, and a co-owner invite they accept
	const room = (await (await me.call('POST', '/svc/rooms/rooms/25/clone', body({ name: 'TestersWelcome' }), FORM)).json()).value
	await me.call('PUT', `/svc/rooms/rooms/${room.RoomId}/roles/${tester.account}/invite`, body({ role: 30 }), FORM)
	const accepted = await act('accept-role')
	assert.equal(accepted.body.accepted, 1)
	const roles = await (await me.call('GET', `/svc/rooms/rooms/${room.RoomId}/roles`)).json()
	assert.equal(roles.find((r) => r.AccountId === tester.account).Role, 30)
	await wait()
})
