// The panel's tools: test players that act on a real player, Coach announcements that reach the
// inbox, and maintenance that warns, signs players out and keeps them out until it ends.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, form, useServer, wait } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('panel')

let me, panel, tester

test('a test player friends, blocks and mutes a real player, and is never in its own list', async () => {
	me = await player('76561190000000991')
	panel = await panelOwner()
	assert.equal((await panel('POST', '/testing/players', { count: 1 })).status, 200)
	const t = (await panel('GET', '/testing')).body
	tester = t.players[0]
	assert.equal(tester.username, 'Test_1')
	assert.ok(t.realPlayers.some((p) => p.account === me.id))

	const act = (action, extra = {}) => panel('POST', `/testing/players/${tester.account}/act`, { action, target: me.id, ...extra })
	await act('friend-request')
	await wait()
	assert.ok(me.notes.some((n) => n.Id === '1' && n.Msg.PlayerID === tester.account && n.Msg.RelationshipType === 2))
	await me.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + tester.account)
	assert.equal((await panel('GET', '/testing')).body.players[0].relationships[0].RelationshipType, 3)

	await act('block')
	await act('mute')
	const rel = (await panel('GET', '/testing')).body.players[0].relationships[0]
	assert.deepEqual([rel.Ignored, rel.Muted], [1, 1])
	// blocking is one-sided: my own view of them is unchanged
	const mine = await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json()
	assert.deepEqual(mine.map((r) => [r.PlayerID, r.RelationshipType, r.Ignored]), [[tester.account, 3, 0]])
	// I block and mute them back from the game
	await me.call('POST', '/svc/api/api/relationships/v1/ignore', 'PlayerId=' + tester.account, FORM)
	await me.call('POST', '/svc/api/api/relationships/v1/mute', 'PlayerId=' + tester.account, FORM)
	const after = (await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json())[0]
	assert.deepEqual([after.Ignored, after.Muted], [1, 1])
	// nobody can block or mute themselves
	assert.equal((await me.call('POST', '/svc/api/api/relationships/v1/mute', 'PlayerId=' + me.id, FORM)).status, 400)
	assert.ok(!(await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json()).some((r) => r.PlayerID === me.id))

	await act('message', { text: 'hello from Test_1' })
	assert.ok((await (await me.call('GET', '/svc/api/api/messages/v2/get')).json()).some((m) => m.Data === 'hello from Test_1'))
	assert.equal((await panel('DELETE', `/testing/players/${tester.account}`)).status, 200)
	assert.deepEqual(await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json(), [])
})

test('a Coach announcement shows now and stays in the inbox', async () => {
	me.notes.length = 0
	assert.equal((await panel('POST', '/broadcast', { message: 'Party in the Rec Center' })).status, 200)
	await wait()
	assert.ok(me.notes.some((n) => n.Id === '2' && n.Msg.Type === 100 && n.Msg.Data === 'Party in the Rec Center'))
	assert.ok((await (await me.call('GET', '/svc/api/api/messages/v2/get')).json()).some((m) => m.Type === 100 && m.FromPlayerId === 1))
})

test('maintenance warns, signs players out, refuses logins and ends', async () => {
	const owner = me // account 2, a Developer: staff stay in during maintenance
	me = await player('76561190000000992')
	const scheduled = (await panel('POST', '/maintenance', { inMinutes: 10, message: 'back soon' })).body
	assert.ok(scheduled.at && !scheduled.active)
	await wait()
	assert.equal(me.notes.find((n) => n.Id === '25')?.Msg.StartsInMinutes, 10)

	assert.equal((await panel('POST', '/maintenance/start')).body.active, true)
	await wait()
	assert.ok(me.notes.some((n) => n.Id === '6'))
	assert.equal((await me.call('GET', '/svc/accounts/account/me')).status, 401) // signed out
	assert.equal((await owner.call('GET', '/svc/accounts/account/me')).status, 200) // staff stay
	const login = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000993', ver: '20230616' }))
	assert.notEqual(login.status, 200)

	assert.equal((await panel('DELETE', '/maintenance')).body.active, false)
	const back = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000993', ver: '20230616' }))
	assert.equal(back.status, 200)
})
