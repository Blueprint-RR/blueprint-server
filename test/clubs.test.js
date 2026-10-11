// Clubs: making and editing them, the three ways to join, ranks, the clubhouse and home club,
// announcements, the gallery, leaving and deleting, and creator subscriptions.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer } from './harness.js'

const { game: GAME, player } = useServer('clubs')

// Lists go as repeated fields (customTags=a&customTags=b), as the game sends them.
const body = (fields) => {
	const params = new URLSearchParams()
	for (const [key, value] of Object.entries(fields)) for (const v of [value].flat()) params.append(key, v)
	return params.toString()
}
const get = async (p, path) => (await (p ? p.call('GET', path) : fetch(GAME + path))).json()
const send = async (p, method, path, fields = {}) => {
	const res = await p.call(method, '/svc/clubs' + path, body(fields), FORM)
	return { status: res.status, json: await res.json().catch(() => null) }
}

let owner, member, outsider, clubId, roomId

test('making a club: the creator is its creator, and bad names and long descriptions are refused', async () => {
	owner = await player('76561190000000701')
	member = await player('76561190000000702')
	outsider = await player('76561190000000703')
	assert.equal((await send(owner, 'POST', '/club/create', { name: '' })).json.error, 'You must enter a name for your club.')
	assert.equal((await send(owner, 'POST', '/club/create', { name: 'Ñoño ☃' })).status, 400) // ☃ isn't allowed
	assert.equal((await send(owner, 'POST', '/club/create', { name: 'x'.repeat(41) })).status, 400)
	const made = await send(owner, 'POST', '/club/create', { name: 'Paintball Crew', description: 'we play', category: 'Competitive', joinability: 'AskToJoin' })
	assert.equal(made.json.success, true)
	clubId = made.json.value.ClubId
	assert.equal(made.json.value.MyMembershipType, 100)
	assert.equal(made.json.value.Club.MemberCount, 1)
	assert.equal(made.json.value.Club.Joinability, 2)
	assert.equal(made.json.value.CoownerPermissions.EditDetails, true)
	assert.deepEqual((await get(owner, '/svc/clubs/club/mine/created')).map((c) => c.ClubId), [clubId])
	assert.deepEqual(await get(null, '/svc/clubs/club/categoryTags'), ['Social', 'Creative', 'Competitive', 'Casual', 'Entertainment'])
})

test('asking to join an ask-to-join club leaves you pending until a co-owner lets you in', async () => {
	const asked = await send(member, 'PUT', `/club/${clubId}/members/requesttojoin`)
	assert.equal(asked.json.value.MyMembershipType, 1) // pending
	assert.equal(asked.json.value.Club.MemberCount, 1)
	// only co-owners and up can set ranks
	assert.equal((await send(outsider, 'PUT', `/club/${clubId}/members/invite`, { accountId: member.id })).status, 403)
	assert.equal((await send(owner, 'PUT', `/club/${clubId}/members/invite`, { accountId: member.id, membershipType: 100 })).status, 400)
	const approved = await send(owner, 'PUT', `/club/${clubId}/members/invite`, { accountId: member.id })
	assert.equal(approved.json.value.Club.MemberCount, 2)
	const members = (await get(null, `/svc/clubs/club/${clubId}/members`)).value
	assert.deepEqual(members.map((m) => [m.AccountId, m.MembershipType]), [[owner.id, 100], [member.id, 10]])
	assert.deepEqual((await get(member, '/svc/clubs/club/mine/member')).map((c) => c.ClubId), [clubId])

	// invite-only refuses, open lets you straight in
	assert.equal((await send(owner, 'PUT', `/club/${clubId}/modify`, { joinability: 'InviteOnly' })).json.value.Club.Joinability, 1)
	assert.equal((await send(outsider, 'PUT', `/club/${clubId}/members/requesttojoin`)).json.error, 'This club is invite only.')
	await send(owner, 'PUT', `/club/${clubId}/modify`, { joinability: 'Open' })
	assert.equal((await send(outsider, 'PUT', `/club/${clubId}/members/requesttojoin`)).json.value.MyMembershipType, 10)
	await send(outsider, 'POST', `/club/${clubId}/members/leave`)
})

test('search finds public clubs; private ones and creator subscription clubs stay out of it', async () => {
	const search = async (q) => (await get(null, '/svc/clubs/club/search?' + q)).Clubs.map((c) => c.ClubId)
	assert.deepEqual(await search('query=paintball'), [clubId])
	assert.deepEqual(await search('category=competitive'), [clubId])
	assert.deepEqual(await search('category=social'), [])
	await send(owner, 'PUT', `/club/${clubId}/modify`, { visibility: 'Private' })
	assert.deepEqual(await search('query=paintball'), [])
	assert.deepEqual(await get(null, `/svc/clubs/account/${member.id}/clubs`), []) // private clubs aren't on profiles
	await send(owner, 'PUT', `/club/${clubId}/modify`, { visibility: 'Public', customTags: ['fps', 'FPS', 'chill'] })
	assert.deepEqual((await get(null, `/svc/clubs/club/${clubId}/details`)).CustomTags, ['fps', 'chill'])
})

test('a clubhouse is for members: matchmaking takes them there, and it can be their home club', async () => {
	roomId = (await (await fetch(GAME + '/svc/rooms/rooms?name=RecCenter')).json()).RoomId
	assert.equal((await send(member, 'PUT', `/club/${clubId}/clubhouse`, { roomId })).status, 403)
	assert.equal((await send(owner, 'PUT', `/club/${clubId}/clubhouse`, { roomId })).json.value.Club.ClubhouseRoomId, roomId)

	const go = (p) => p.call('POST', `/svc/match/matchmake/club/${clubId}`)
	assert.equal((await (await go(outsider)).json()).errorCode, 20)
	const there = await (await go(member)).json()
	assert.equal(there.errorCode, 0)
	assert.equal(there.roomInstance.roomId, roomId)
	assert.deepEqual(await get(null, '/svc/match/clubhousesearch/mostactivenow'), [{ RoomId: roomId, ClubId: clubId, PlayerCount: 1 }])

	assert.equal((await member.call('GET', '/svc/clubs/club/home/me')).status, 404)
	assert.equal((await send(outsider, 'PUT', '/club/home/me', { clubId })).status, 403)
	assert.equal((await send(member, 'PUT', '/club/home/me', { clubId })).json.success, true)
	assert.equal((await get(member, '/svc/clubs/club/home/me')).ClubId, clubId)
	await send(member, 'DELETE', '/club/home/me')
	assert.equal((await member.call('GET', '/svc/clubs/club/home/me')).status, 404)
})

test('co-owners post announcements and fill the gallery; members can\'t', async () => {
	assert.equal((await send(member, 'POST', `/announcements/club/${clubId}`, { title: 'hi' })).status, 403)
	const posted = await send(owner, 'POST', `/announcements/club/${clubId}`, { title: 'Tournament', body: 'Saturday' })
	assert.ok(posted.json.value > 0)
	const list = (await get(null, `/svc/clubs/announcements/club/${clubId}`)).value
	assert.equal(list.Announcements[0].Title, 'Tournament')
	assert.equal(list.LastAnnouncementId, posted.json.value)

	await send(owner, 'PUT', `/club/${clubId}/additionalimage/0`, { imageName: 'a.png' })
	assert.equal((await send(owner, 'PUT', `/club/${clubId}/additionalimage/3`, { imageName: 'c.png' })).status, 400) // only slots 0-2
	const gallery = (await get(null, `/svc/clubs/club/${clubId}/details`)).AdditionalImages
	assert.deepEqual(gallery.map((i) => i.ImageName), ['a.png'])
	assert.equal(gallery[0].Id, 0) // not a photo we know, so a stand-in
	assert.equal((await send(owner, 'PUT', `/club/${clubId}/mainimage`, { imageName: 'main.png' })).json.value.Club.MainImageName, 'main.png')
	assert.equal((await send(owner, 'PUT', `/club/${clubId}/minlevel`, { minLevel: 5 })).json.value.Club.MinLevel, 5)
})

test('the creator can\'t leave, only delete; deleting clears it as anyone\'s home club', async () => {
	assert.equal((await send(owner, 'POST', `/club/${clubId}/members/leave`)).status, 403)
	await send(member, 'PUT', '/club/home/me', { clubId })
	assert.equal((await send(member, 'DELETE', `/club/${clubId}`)).status, 403)
	assert.equal((await send(owner, 'DELETE', `/club/${clubId}`)).json.success, true)
	assert.equal((await fetch(GAME + `/svc/clubs/club/${clubId}`)).status, 404)
	assert.equal((await member.call('GET', '/svc/clubs/club/home/me')).status, 404)
	assert.deepEqual(await get(member, '/svc/clubs/club/mine/member'), [])
})

test('subscribing to a creator counts them a subscriber, once; you can\'t subscribe to yourself', async () => {
	const details = await get(null, `/svc/clubs/subscription/details/${owner.id}`)
	assert.equal(details.accountId, owner.id)
	assert.ok(details.clubId > 0)
	assert.equal(details.subscriberCount, 0)
	assert.deepEqual(await get(null, '/svc/clubs/subscription/details/rrplus'), {})
	assert.equal((await send(owner, 'POST', `/subscription/${owner.id}`)).status, 400)
	const subscribed = await send(member, 'POST', `/subscription/${owner.id}`)
	assert.equal(subscribed.json.success, true)
	await send(member, 'POST', `/subscription/${owner.id}`)
	assert.equal(await get(null, `/svc/clubs/subscription/subscriberCount/${owner.id}`), 1)
	assert.deepEqual(await get(member, '/svc/clubs/subscription/mine/member'), [{ AccountId: owner.id, ClubId: details.clubId, SubscriberCount: 1 }])
	// unsubscribing, either way the game asks
	assert.equal((await send(member, 'DELETE', `/subscription/${owner.id}`)).status, 200)
	assert.equal(await get(null, `/svc/clubs/subscription/subscriberCount/${owner.id}`), 0)
	await send(member, 'POST', `/subscription/${owner.id}`)
	await member.call('POST', '/svc/clubs/subscription/v1/cancel', `accountId=${owner.id}`, 'application/x-www-form-urlencoded')
	assert.deepEqual(await get(member, '/svc/clubs/subscription/mine/member'), [])
	await send(member, 'POST', `/subscription/${owner.id}`)
	// a subscription club is not a "club" anywhere else
	assert.deepEqual(await get(owner, '/svc/clubs/club/mine/created'), [])
	assert.deepEqual((await get(null, '/svc/clubs/club/search')).Clubs, [])
})
