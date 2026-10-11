// Reports from the game become panel cases, worked through to an outcome (warn, kick, ban with a reason
// and a length, dismiss); friend introductions; blocks stopping requests and messages; and the Steam
// friends lookup never listing the player themselves.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, form, useServer, wait } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('reports')

const body = (fields) => new URLSearchParams(fields).toString()
let staff, a, b, c, panel

test('the Steam friends lookup lists other players, never yourself or your own other accounts', async () => {
	staff = await player('76561190000000601') // account 2: Developer
	a = await player('76561190000000602')
	b = await player('76561190000000603')
	c = await player('76561190000000604')
	// a second account on a's Steam account
	await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000602', ver: '20230616' }))
	const found = await (await a.call('POST', '/svc/auth/cachedlogin/forplatformids', { id: ['76561190000000602', '76561190000000603', '76561190000000603'] })).json()
	assert.deepEqual(found.map((f) => f.accountId), [b.id])
})

test('a friend introduction reaches the friend, and is dropped when it would mean nothing', async () => {
	const introduce = (from, to, who) => from.call('POST', '/svc/api/api/messages/v2/send', body({ ToPlayerId: to.id, Type: 130, Data: String(who.id) }), FORM)
	assert.equal((await introduce(a, b, c)).status, 200)
	const inbox = await (await b.call('GET', '/svc/api/api/messages/v2/get')).json()
	assert.ok(inbox.some((m) => m.Type === 130 && m.FromPlayerId === a.id && m.Data === String(c.id)))
	await introduce(a, b, b) // introducing someone to themselves
	assert.equal((await (await b.call('GET', '/svc/api/api/messages/v2/get')).json()).filter((m) => m.Type === 130).length, 1)

	// b takes the introduction up with a friend request; c accepts
	await b.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + c.id)
	await c.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + b.id)
	await introduce(a, b, c) // already friends: nothing new
	assert.equal((await (await b.call('GET', '/svc/api/api/messages/v2/get')).json()).filter((m) => m.Type === 130).length, 1)
})

test('blocking ends a friendship and stops requests and messages, both ways', async () => {
	await c.call('POST', '/svc/api/api/relationships/v1/ignore', body({ PlayerId: b.id }), FORM)
	const view = (p, other) => p.call('GET', '/svc/api/api/relationships/v2/get').then((r) => r.json()).then((all) => all.find((r) => r.PlayerID === other.id))
	assert.equal((await view(b, c)).RelationshipType, 0)
	await b.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + c.id)
	assert.equal((await view(c, b)).RelationshipType, 0)
	await b.call('POST', '/svc/api/api/messages/v2/send', body({ ToPlayerId: c.id, Type: 30, Data: 'hello?' }), FORM)
	assert.ok(!(await (await c.call('GET', '/svc/api/api/messages/v2/get')).json()).some((m) => m.Data === 'hello?'))
	assert.equal((await b.call('POST', '/svc/chat/thread', body({ ids: c.id, messageContents: '{"Type":0,"Version":1,"Data":"hi"}' }), FORM)).status, 400)
})

test('reports land on the panel as open cases', async () => {
	panel = await panelOwner()
	const report = (from, fields) => from.call('POST', '/svc/api/api/PlayerReporting/v3/create', body(fields), FORM)
	assert.deepEqual(await (await report(a, { PlayerIdReported: c.id, ReportCategory: 102, Details: 'said slurs', RoomId: 2 })).json(), { success: true, error: '' })
	await report(b, { PlayerIdReported: c.id, ReportCategory: 103, Details: 'griefing my room' })
	await report(a, { PlayerIdReported: a.id }) // yourself: not filed
	await report(a, { PlayerIdReported: 999999 }) // nobody: not filed
	const { body: list } = await panel('GET', '/cases')
	assert.equal(list.open, 2)
	const first = list.cases[0]
	assert.equal(first.reported.id, c.id)
	assert.equal(first.reporter.id, a.id)
	assert.equal(first.categoryName, 'Hate or harassment')
	assert.equal(first.room.name, 'RecCenter')
	assert.equal(first.reportsAgainst, 2)
	assert.equal((await panel('GET', '/state')).body.openCases, 2)
})

test('a warning reaches the player; a timed ban with a reason keeps them out, then lifts', async () => {
	const { body: { cases } } = await panel('GET', '/cases')
	const warned = await panel('POST', '/cases/' + cases[0].id, { action: 'warn', reason: 'Keep it friendly', notes: 'first offence' })
	assert.equal(warned.status, 200)
	assert.equal(warned.body.case.outcome, 'warned')
	assert.equal(warned.body.case.handledBy, 'owner')
	const warnings = await (await c.call('GET', '/svc/api/api/playerwarnings')).json()
	assert.equal(warnings[0].DisplayReason, 'Keep it friendly')
	await wait()
	assert.ok(c.notes.some((n) => n.Id === '2' && n.Msg.Type === 30 && n.Msg.Data.includes('Keep it friendly')))
	assert.equal((await panel('POST', '/cases/' + cases[0].id, { action: 'ban' })).status, 400) // closed: reopen first

	assert.equal((await panel('POST', '/cases/' + cases[1].id, { action: 'ban', reason: 'Griefing', length: '' })).status, 400)
	const banned = await panel('POST', '/cases/' + cases[1].id, { action: 'ban', reason: 'Griefing', length: '1d' })
	assert.equal(banned.body.case.outcome, 'banned')
	await wait()
	assert.ok(c.notes.some((n) => n.Id === '6'), 'signed out at once')
	const refused = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: '76561190000000604', ver: '20230616' }))).json()
	assert.match(refused.error_description, /banned from Blueprint until .*Reason: Griefing/)
	const player = (await panel('GET', '/players/' + c.id)).body
	assert.equal(player.banned, true)
	assert.equal(player.banReason, 'Griefing')
	assert.ok(Date.parse(player.bannedUntil) > Date.now() + 23 * 3600_000)

	// the panel's own ban: a typed length is required, then for good, then lifted
	assert.equal((await panel('POST', `/players/${b.id}/ban`, { reason: 'Spam', length: '' })).status, 400)
	assert.equal((await panel('POST', `/players/${b.id}/ban`, { reason: 'Spam', length: '0s' })).status, 400)
	assert.equal((await panel('POST', `/players/${b.id}/ban`, { reason: 'Spam', length: 'permanent' })).body.bannedUntil, null)
	const forGood = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: '76561190000000603', ver: '20230616' }))).json()
	assert.match(forGood.error_description, /banned from Blueprint permanently\. Reason: Spam/)
	await panel('DELETE', `/players/${b.id}/ban`)
	const back = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: '76561190000000603', ver: '20230616' }))).json()
	assert.ok(back.access_token)

	assert.equal((await panel('GET', '/cases')).body.open, 0)
	const closed = (await panel('GET', '/cases?status=closed')).body.cases
	assert.deepEqual(closed.map((x) => x.outcome).sort(), ['banned', 'warned'])
	const reopened = await panel('POST', '/cases/' + cases[0].id, { action: 'reopen' })
	assert.equal(reopened.body.case.status, 'open')
	assert.equal(reopened.body.case.notes, 'first offence')
})

test('a test player can file a report, and a case can be dismissed', async () => {
	await panel('POST', '/testing/players', { count: 1 })
	const tester = (await panel('GET', '/testing')).body.players[0]
	assert.equal((await panel('POST', `/testing/players/${tester.account}/act`, { action: 'report', target: a.id, text: 'test report' })).status, 200)
	const open = (await panel('GET', '/cases')).body.cases
	const filed = open.find((x) => x.reporter.id === tester.account)
	assert.equal(filed.details, 'test report')
	const dismissed = await panel('POST', '/cases/' + filed.id, { action: 'dismiss' })
	assert.equal(dismissed.body.case.outcome, 'dismissed')
	assert.equal((await (await a.call('GET', '/svc/api/api/playerwarnings')).json()).length, 0)
})

test("a player's stats show what they've made and their record", async () => {
	await a.call('POST', '/svc/rooms/rooms/25/clone', body({ name: 'AsPlace' }), FORM)
	const { status, body: stats } = await panel('GET', `/players/${a.id}/stats`)
	assert.equal(status, 200)
	assert.ok(stats.made.rooms.some((r) => r.name === 'AsPlace' && !r.isDorm))
	assert.deepEqual(stats.made.inventions, [])
	assert.equal(stats.record.reportsFiled, 1) // of c; reporting yourself or nobody isn't filed
	// the test player's report was against a
	assert.equal(stats.record.reportsAgainst, 1)
	const cs = (await panel('GET', `/players/${c.id}/stats`)).body
	assert.equal(cs.record.warnings[0].reason, 'Keep it friendly')
	assert.equal(cs.social.blocked, 1)
	assert.equal((await panel('GET', '/players/999999/stats')).status, 404)
})

test('the panel sets Plus, influencer, junior and a subscriber count, resets passwords, and bans IPs', async () => {
	const d = await player('76561190000000605')
	assert.equal((await panel('PATCH', `/players/${d.id}`, { hasPlus: true, isInfluencer: true, isJunior: true, fakeSubscribers: 12345 })).status, 200)
	const shown = (await panel('GET', `/players/${d.id}`)).body
	assert.deepEqual([shown.hasPlus, shown.isInfluencer, shown.isJunior, shown.subscribers.fake, shown.subscribers.shown], [true, true, true, 12345, 12345])

	// Plus reads live; the roles ride in the next token
	const sub = await (await d.call('POST', '/svc/econ/api/CampusCard/v1/UpdateAndGetSubscription')).json()
	assert.equal(sub.Subscription.RecNetPlayerId, d.id)
	assert.deepEqual(await (await a.call('POST', '/svc/econ/api/CampusCard/v1/UpdateAndGetSubscription')).json(), {})
	assert.equal(await (await d.call('GET', `/svc/clubs/subscription/subscriberCount/${d.id}`)).json(), 12345)
	assert.equal((await (await d.call('GET', `/svc/api/api/playerReputation/v1/${d.id}`)).json()).SubscriberCount, 12345)
	const login = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: '76561190000000605', ver: '20230616' }))).json()
	const claims = JSON.parse(Buffer.from(login.access_token.split('.')[1], 'base64url'))
	assert.ok(claims.role.includes('influencer') && claims.role.includes('junior'))
	assert.deepEqual(claims['rn.privilege'], ['BanVChat', 'BanRmChat'])
	assert.equal(claims['rn.plus'], true)
	await panel('PATCH', `/players/${d.id}`, { fakeSubscribers: null })
	assert.equal(await (await d.call('GET', `/svc/clubs/subscription/subscriberCount/${d.id}`)).json(), 0)

	// a reset password logs in; the old one doesn't
	await panel('PATCH', `/players/${d.id}`, { password: 'first password 1' })
	const { password } = (await panel('POST', `/players/${d.id}/password/reset`)).body
	assert.match(password, /^bp-\w{4}-\w{4}-\w{4}$/)
	const byPassword = (pw) => fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'password', account_id: String(d.id), password: pw, ver: '20230616' })).then((r) => r.json())
	assert.ok((await byPassword(password)).access_token)
	// by username too, in any case, with or without the @
	const byName = (name, pw) => fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'password', username: name, password: pw, ver: '20230616' })).then((r) => r.json())
	const username = (await panel('GET', `/players/${d.id}`)).body.username
	assert.ok((await byName(username.toUpperCase(), password)).access_token)
	assert.ok((await byName('@' + username, password)).access_token)
	assert.match((await byName(username, 'wrong')).error_description, /don't match/)
	assert.ok(!(await byPassword('first password 1')).access_token)

	// logins are recorded by address; banning it keeps everyone on it out
	const ips = (await panel('GET', `/players/${d.id}`)).body.ips
	assert.equal(ips[0].ip, '127.0.0.1')
	assert.equal((await panel('POST', '/ipbans', { ip: '127.0.0.1' })).status, 400) // the server's own address
	assert.equal((await panel('POST', '/ipbans', { ip: 'not an ip' })).status, 400)
	assert.equal((await panel('POST', '/ipbans', { ip: '203.0.113.7', reason: 'alts' })).status, 200)
	assert.equal((await panel('GET', '/state')).body.ipBans[0].ip, '203.0.113.7')
	assert.equal((await panel('DELETE', '/ipbans/203.0.113.7')).status, 200)
	assert.deepEqual((await panel('GET', '/ipbans')).body, [])
})

test('the panel can file a test case, by username or id, with Coach reporting by default', async () => {
	const made = await panel('POST', '/cases', { player: c.id, category: 104, details: 'test' })
	assert.equal(made.status, 200)
	assert.equal(made.body.reported.id, c.id)
	assert.equal(made.body.reporter.id, 1)
	assert.equal(made.body.categoryName, 'Cheating')
	assert.equal((await panel('POST', '/cases', { player: 'nobody-by-this-name', category: 0 })).status, 404)
	assert.equal((await panel('POST', '/cases', { player: c.id, category: 55 })).status, 400)
	assert.equal((await panel('POST', '/cases', { player: c.id, reporter: c.id, category: 0 })).status, 400)
})
