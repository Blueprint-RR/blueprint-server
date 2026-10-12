// Kicks, votes to kick, invites, warnings and room roles, played out by several players at once with
// the live notification hub. Starts its own server with a throwaway data folder.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { game: GAME, player } = useServer('moderation')

const instanceOf = async (p, path) => (await (await p.call('POST', '/svc/match' + path)).json()).roomInstance

let staff, a, b, c

test('the first account is staff, and three more players stand in the same RecCenter', async () => {
	staff = await player('76561190000000301') // account 2: Developer, so the moderator claim
	a = await player('76561190000000302')
	b = await player('76561190000000303')
	c = await player('76561190000000304')
	const first = await instanceOf(a, '/goto/room/RecCenter')
	assert.equal((await instanceOf(b, '/goto/room/RecCenter')).roomInstanceId, first.roomInstanceId)
	assert.equal((await instanceOf(c, '/goto/room/RecCenter')).roomInstanceId, first.roomInstanceId)
	a.session = first.roomInstanceId
})

test('a vote to kick asks the room, and a majority of the players there sends the accused home', async () => {
	const vote = (p, fields) => p.call('POST', '/svc/api/api/PlayerReporting/v3/voteToKick', new URLSearchParams({ GameSessionId: a.session, ...fields }).toString(), FORM)
	// only someone in the session can call one, and an answer with no vote open is refused
	assert.equal((await vote(staff, { PlayerId: c.id, Response: 'True' })).status, 403)
	assert.equal((await vote(b, { PlayerId: c.id, Response: 'False' })).status, 409)

	assert.equal((await vote(a, { PlayerId: c.id, Response: 'True', Reason: 'Spawn camping' })).status, 200)
	await wait()
	const prompt = b.notes.find((n) => n.Id === '2' && n.Msg.Type === 5)
	assert.ok(prompt, 'b was asked to vote')
	assert.equal(prompt.Msg.FromPlayerId, c.id) // the prompt names the accused, not the caller
	assert.equal(prompt.Msg.Data, 'Spawn camping')
	assert.ok(c.notes.some((n) => n.Id === '2' && n.Msg.Type === 5), 'the accused sees the vote too')
	assert.ok(!a.notes.some((n) => n.Id === '2' && n.Msg.Type === 5), 'the caller has already voted')

	// 1 of 3 is not a majority; b's yes makes 2 of 3
	assert.equal((await vote(b, { PlayerId: c.id, Response: 'True' })).status, 200)
	await wait()
	const kick = c.notes.find((n) => n.Id === '22')
	assert.ok(kick, 'c got the kick frame')
	assert.equal(kick.Msg.ReportCategory, 10) // VoteKick
	assert.equal(kick.Msg.IsHostKick, false)
	assert.equal(kick.Msg.VoteKickReason, 'Spawn camping')
	const where = (await (await staff.call('GET', '/svc/match/player?id=' + c.id)).json())[0]
	assert.equal(where.roomInstance.roomInstanceType, 2) // home in their dorm

	// calling another vote straight away is throttled
	assert.equal((await vote(a, { PlayerId: b.id, Response: 'True' })).status, 429)
})

test("one player can't vote someone out alone, and a room's staff can't be voted out", async () => {
	const d = await player('76561190000000305')
	const e = await player('76561190000000306')
	const here = await instanceOf(d, '/goto/room/Paddleball')
	assert.equal((await instanceOf(e, '/goto/room/Paddleball')).roomInstanceId, here.roomInstanceId)
	const vote = (p, fields) => p.call('POST', '/svc/api/api/PlayerReporting/v3/voteToKick', new URLSearchParams({ GameSessionId: here.roomInstanceId, ...fields }).toString(), FORM)
	assert.equal((await vote(d, { PlayerId: e.id, Response: 'True' })).status, 200)
	await wait()
	assert.ok(!e.notes.some((n) => n.Id === '22'), 'a single yes never kicks, even with just the two of them there')
	assert.equal((await vote(e, { PlayerId: e.id, Response: 'True' })).status, 400) // not yourself
	await instanceOf(staff, '/goto/room/Paddleball')
	assert.equal((await vote(e, { PlayerId: staff.id, Response: 'True' })).status, 403) // staff can't be voted out
})

test('an invite reaches the friend over the hub and takes them into the inviter\'s dorm; nobody else can use it', async () => {
	const dorm = await instanceOf(a, '/matchmake/dorm')
	b.notes.length = 0
	const invite = await (await a.call('POST', '/svc/match/invite', new URLSearchParams({ playerId: b.id, roomInstanceId: dorm.roomInstanceId }).toString(), FORM)).json()
	assert.equal(invite.FromPlayerId, a.id)
	assert.equal(invite.RoomId, dorm.roomId)
	await wait()
	const note = b.notes.find((n) => n.Id === '2' && n.Msg.Type === 6)
	assert.ok(note, 'b got a v2 game invite')
	assert.equal(JSON.parse(note.Msg.Data).InviteId, invite.RoomInviteId)

	const redeem = (p) => p.call('POST', '/svc/match/matchmake/invite/' + invite.RoomInviteId)
	assert.equal((await (await redeem(c)).json()).ErrorCode, 76) // not addressed to c
	const joined = await (await redeem(b)).json()
	assert.equal(joined.ErrorCode, 0)
	assert.equal(joined.RoomInstance.RoomInstanceId, dorm.roomInstanceId)
	assert.equal((await (await redeem(b)).json()).ErrorCode, 17) // already there
	assert.equal((await (await b.call('POST', '/svc/match/matchmake/invite/999999')).json()).ErrorCode, 40) // no such invite
	a.dorm = dorm
})

test('the room owner can kick a guest out of their dorm, a guest cannot kick the owner, and roles are checked', async () => {
	const verify = (p, role) => p.call('POST', '/svc/api/api/rooms/v1/verifyRole', new URLSearchParams({ roomId: a.dorm.roomId, role }).toString(), FORM)
	assert.equal(await (await verify(a, 255)).json(), true) // the creator always passes
	assert.equal(await (await verify(b, 10)).json(), false)

	const kick = (p, ids) => p.call('POST', '/svc/api/api/PlayerReporting/v1/instantKick', { GameSessionId: a.dorm.roomInstanceId, PlayerIds: ids })
	assert.equal((await kick(b, [a.id])).status, 403)
	b.notes.length = 0
	assert.equal((await kick(a, [b.id, a.id])).status, 200) // the owner is skipped, not refused
	await wait()
	const frame = b.notes.find((n) => n.Id === '22')
	assert.ok(frame)
	assert.equal(frame.Msg.ReportCategory, -1) // Moderator
	assert.equal(frame.Msg.IsHostKick, true)
	const where = (await (await a.call('GET', '/svc/match/player?id=' + b.id)).json())[0]
	assert.notEqual(where.roomInstance.roomInstanceId, a.dorm.roomInstanceId)
})

test('only staff can warn a player, and the player can read their warnings', async () => {
	const warn = (p) => p.call('POST', '/svc/api/api/playerwarnings', new URLSearchParams({ WarnedPlayerId: b.id, ReportCategory: 103, DisplayReason: 'Mic spam' }).toString(), FORM)
	assert.equal((await warn(a)).status, 403)
	assert.equal((await warn(staff)).status, 200)
	const warnings = await (await b.call('GET', '/svc/api/api/playerwarnings')).json()
	assert.equal(warnings.length, 1)
	assert.equal(warnings[0].DisplayReason, 'Mic spam')
	assert.deepEqual(await (await a.call('GET', '/svc/api/api/playerwarnings')).json(), [])
})

test('the small reads the game makes around play all answer', async () => {
	const emojis = await (await fetch(GAME + '/svc/accounts/emojiConfig/whitelistedEmojis')).json()
	assert.ok(emojis.length > 100 && emojis.includes('😀'))
	assert.ok((await (await a.call('GET', '/svc/api/api/activities/charades/v1/words/Charades')).json()).length > 10)
	assert.deepEqual(await (await a.call('GET', '/svc/api/voice/config')).json(), {})
	assert.deepEqual(await (await a.call('GET', '/svc/moderation/voice/config')).json(), { AccountId: '', ApiKey: '' })
	const online = await (await a.call('POST', '/svc/api/api/messages/v1/friendOnlineStatus')).json()
	assert.deepEqual(online, { success: true, value: { FriendsOnlineCount: 0 } })
	const gift = await (await a.call('POST', '/svc/api/api/avatar/v2/gifts/generate', 'GiftContext=3&Xp=50', FORM)).json()
	assert.ok(gift.Currency > 0 && gift.GiftContext === 3 && gift.Xp === 50)
	assert.ok(Array.isArray(await (await fetch(GAME + '/svc/commerce/api/catalog/v1/all')).json()))
	assert.equal(await (await fetch(GAME + '/svc/commerce/purchase/v1/hasspentmoney')).json(), false)
	assert.equal((await (await fetch(GAME + '/svc/platformnotifications/config/categories')).json()).TotalResults, 1)
	assert.deepEqual(await (await fetch(GAME + '/svc/match/clubhousesearch/mostactivenow')).json(), [])
})
