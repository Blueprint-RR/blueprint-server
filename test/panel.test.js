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
	// someone who made an account but isn't in the game can't be picked or acted on
	const away = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000992' }))
	const awayToken = (await away.json()).access_token
	const awayId = Number(JSON.parse(Buffer.from(awayToken.split('.')[1], 'base64url')).sub)
	// a new account starts in Orientation, so it is online until it leaves the game
	await fetch(GAME + '/svc/match/player/logout', { method: 'POST', headers: { authorization: 'Bearer ' + awayToken } })
	assert.ok(!(await panel('GET', '/testing')).body.realPlayers.some((p) => p.account === awayId))
	const refused = await panel('POST', `/testing/players/${tester.account}/act`, { action: 'friend-request', target: awayId })
	assert.equal(refused.status, 400)
	assert.match(refused.body.error, /isn't online/)

	const act = (action, extra = {}) => panel('POST', `/testing/players/${tester.account}/act`, { action, target: me.id, ...extra })
	await act('friend-request')
	await wait()
	assert.ok(me.notes.some((n) => n.Id === '1' && n.Msg.PlayerID === tester.account && n.Msg.RelationshipType === 2))
	await me.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + tester.account)
	assert.equal((await panel('GET', '/testing')).body.players[0].relationships[0].RelationshipType, 3)

	// a test player's message is a real chat, in the Messages app, not a Coach-style popup
	assert.equal((await act('message', { text: 'hello from Test_1' })).status, 200)
	const threads = await (await me.call('GET', '/svc/chat/thread')).json()
	const dm = threads.find((th) => th.playerIds.includes(tester.account))
	assert.equal(JSON.parse(dm.latestMessage.contents).Data, 'hello from Test_1')
	assert.ok(!(await (await me.call('GET', '/svc/api/api/messages/v2/get')).json()).some((m) => m.Data === 'hello from Test_1'))

	await act('block')
	await act('mute')
	const rel = (await panel('GET', '/testing')).body.players[0].relationships[0]
	assert.deepEqual([rel.Ignored, rel.Muted, rel.RelationshipType], [1, 1, 0]) // blocking ends the friendship
	// my own flags on them are unchanged
	const mine = await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json()
	assert.deepEqual(mine.map((r) => [r.PlayerID, r.RelationshipType, r.Ignored]), [[tester.account, 0, 0]])
	// someone who blocked you can't friend you, or chat with you
	assert.equal((await act('friend-request')).status, 200)
	assert.equal((await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json())[0].RelationshipType, 0)
	assert.equal((await act('message', { text: 'still there?' })).status, 400)
	// I block and mute them back from the game
	await me.call('POST', '/svc/api/api/relationships/v1/ignore', 'PlayerId=' + tester.account, FORM)
	await me.call('POST', '/svc/api/api/relationships/v1/mute', 'PlayerId=' + tester.account, FORM)
	const after = (await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json())[0]
	assert.deepEqual([after.Ignored, after.Muted], [1, 1])
	// nobody can block or mute themselves
	assert.equal((await me.call('POST', '/svc/api/api/relationships/v1/mute', 'PlayerId=' + me.id, FORM)).status, 400)
	assert.ok(!(await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json()).some((r) => r.PlayerID === me.id))

	assert.equal((await panel('DELETE', `/testing/players/${tester.account}`)).status, 200)
	assert.deepEqual(await (await me.call('GET', '/svc/api/api/relationships/v2/get')).json(), [])
})

test('a Coach announcement shows now and stays in the inbox', async () => {
	me.notes.length = 0
	assert.equal((await panel('POST', '/broadcast', { message: 'Party in the Rec Center' })).status, 200)
	await wait()
	// sent to each player as a message from Coach to them, like a one-to-one Coach message
	assert.ok(me.notes.some((n) => n.Id === '2' && n.Msg.Type === 100 && n.Msg.FromPlayerId === 1 && n.Msg.ToPlayerId === me.id && n.Msg.Data === 'Party in the Rec Center'))
	assert.ok((await (await me.call('GET', '/svc/api/api/messages/v2/get')).json()).some((m) => m.Type === 100 && m.FromPlayerId === 1 && m.Data === 'Party in the Rec Center'))
	// without keep, it's shown and not kept
	me.notes.length = 0
	await panel('POST', '/broadcast', { message: 'just a heads up', keep: false })
	await wait()
	assert.ok(me.notes.some((n) => n.Id === '2' && n.Msg.Data === 'just a heads up'))
	assert.ok(!(await (await me.call('GET', '/svc/api/api/messages/v2/get')).json()).some((m) => m.Data === 'just a heads up'))
})

test('maintenance warns, signs players out, refuses logins and ends', async () => {
	const owner = me // account 2, a Developer: staff stay in during maintenance
	me = await player('76561190000000992')
	assert.equal((await panel('POST', '/maintenance', { in: 'whenever' })).status, 400)
	const scheduled = (await panel('POST', '/maintenance', { in: '10m', message: 'back soon' })).body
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

	// left empty, it starts now: the game's own maintenance warning goes out, and players are signed out
	// a few seconds later
	const listener = await player('76561190000000995')
	const now = (await panel('POST', '/maintenance', { in: '', message: 'quick fix' })).body
	assert.ok(now.at && Date.parse(now.at) - Date.now() <= 15_000)
	await wait()
	assert.equal(listener.notes.find((n) => n.Id === '25')?.Msg.StartsInMinutes, 1) // the game shows nothing for 0
	assert.ok(listener.notes.some((n) => n.Id === '2' && /maintenance now\. quick fix/.test(n.Msg.Data)))
	assert.equal((await panel('DELETE', '/maintenance')).body.at, null)
})

test('owners: several, all equal; only an owner changes who logs in as Coach', async () => {
	const made = (await panel('POST', '/logins', { username: 'fedora', role: 'Owner' })).body
	assert.equal(made.role, 'Owner')
	const admin = (await panel('POST', '/logins', { username: 'helper', role: 'Admin' })).body

	// the admin signs in and tries to touch Coach's links
	let cookie = null
	const asAdmin = async (method, path, body) => {
		const res = await fetch(GAME.replace('https:', 'http:') + '/admin/api' + path, {
			method, headers: { 'content-type': 'application/json', 'x-blueprint-panel': '1', ...(cookie ? { cookie } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		const set = res.headers.get('set-cookie')
		if (set) cookie = set.split(';')[0]
		return { status: res.status, body: await res.json().catch(() => null) }
	}
	assert.equal((await asAdmin('POST', '/session', { username: 'helper', password: admin.password })).status, 200)
	assert.equal((await asAdmin('POST', '/players/1/steam', { steam: '76561199824427545' })).status, 403)
	assert.equal((await asAdmin('POST', '/logins', { username: 'sneaky', role: 'Owner' })).status, 403)

	// an owner links Fedora's Steam account to Coach
	const linked = await panel('POST', '/players/1/steam', { steam: 'https://steamcommunity.com/profiles/76561199824427545/' })
	assert.ok(linked.body.steam.includes('76561199824427545'))
	assert.equal((await panel('DELETE', '/players/1/steam/76561199824427545')).status, 200)

	// roles change, the other owner can be removed, the last one can't
	assert.equal((await panel('PATCH', '/logins/helper', { role: 'Moderator' })).status, 200)
	assert.equal((await panel('DELETE', '/logins/owner')).status, 403) // yourself
	assert.equal((await panel('DELETE', '/logins/fedora')).status, 200)
	assert.equal((await panel('PATCH', '/logins/owner', { role: 'Admin' })).status, 403) // the last owner
})

test('a co-owner does everything an owner does except make or touch owners', async () => {
	const co = (await panel('POST', '/logins', { username: 'fedora2', role: 'CoOwner' })).body
	let cookie = null
	const asCo = async (method, path, body) => {
		const res = await fetch(GAME.replace('https:', 'http:') + '/admin/api' + path, {
			method, headers: { 'content-type': 'application/json', 'x-blueprint-panel': '1', ...(cookie ? { cookie } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		const set = res.headers.get('set-cookie')
		if (set) cookie = set.split(';')[0]
		return { status: res.status, body: await res.json().catch(() => null) }
	}
	const signedIn = await asCo('POST', '/session', { username: 'fedora2', password: co.password })
	assert.equal(signedIn.body.me.role, 'CoOwner')
	assert.ok(signedIn.body.me.can.includes('settings') && signedIn.body.me.can.includes('logins'))
	// Coach's Steam links, settings, logins: yes
	assert.equal((await asCo('POST', '/players/1/steam', { steam: '76561199824427545' })).status, 200)
	assert.equal((await asCo('POST', '/logins', { username: 'mod1', role: 'Moderator' })).status, 200)
	assert.equal((await asCo('POST', '/logins', { username: 'co2', role: 'CoOwner' })).status, 200)
	// owners: no
	assert.equal((await asCo('POST', '/logins', { username: 'boss2', role: 'Owner' })).status, 403)
	assert.equal((await asCo('PATCH', '/logins/mod1', { role: 'Owner' })).status, 403)
	assert.equal((await asCo('PATCH', '/logins/owner', { role: 'Admin' })).status, 403)
	assert.equal((await asCo('DELETE', '/logins/owner')).status, 403)
	assert.equal((await asCo('POST', '/logins/owner/reset')).status, 403)
})

test('a test player cheers you for real, and the panel sets the cheers a player has had', async () => {
	await panel('POST', '/testing/players', { count: 1 })
	const tester = (await panel('GET', '/testing')).body.players.at(-1)
	const fan = await player('76561190000000993') // in the game now (maintenance above signed `me` out)
	assert.equal((await panel('POST', `/testing/players/${tester.account}/act`, { action: 'cheer', target: fan.id, text: 'great host' })).status, 200)
	await wait()
	assert.ok(fan.notes.some((n) => n.Id === '2' && n.Msg.Type === 50 && n.Msg.Data === '30'), 'the cheer plays')
	const rep = async () => (await (await fan.call('GET', `/svc/api/api/playerReputation/v1/${fan.id}`)).json())
	assert.equal((await rep()).CheerGreatHost, 1)
	assert.equal((await panel('POST', `/testing/players/${tester.account}/act`, { action: 'cheer', target: fan.id, text: 'banana' })).status, 400)

	const saved = await panel('PATCH', `/players/${fan.id}`, { cheers: { helpful: 12, creative: 3 } })
	assert.ok(saved.body.changed.some((c) => c.startsWith('cheers')))
	assert.deepEqual([(await rep()).CheerHelpful, (await rep()).CheerCreative, (await rep()).CheerGreatHost], [12, 3, 1])
	assert.equal((await panel('GET', `/players/${fan.id}`)).body.cheers.helpful, 12)
})

test('the panel posts photos to a player\'s photo wall and sets their picture, only as PNG or JPEG', async () => {
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
	const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])
	// the game can't show a WebP: the panel converts it in the browser, and the server takes only what the game reads
	assert.equal((await panel.upload(`/players/${me.id}/photos`, webp, 'image/webp')).status, 400)
	assert.equal((await panel.upload(`/players/${me.id}/picture`, webp, 'image/webp')).status, 400)

	const posted = await panel.upload(`/players/${me.id}/photos?description=${encodeURIComponent('from the panel')}`, jpeg, 'image/jpeg')
	assert.equal(posted.status, 200)
	assert.match(posted.body.name, /^sharecamera\/.+\.jpg$/)
	const hidden = await panel.upload(`/players/${me.id}/photos?private=1`, jpeg, 'image/jpeg')
	const other = await player('76561190000000994')
	const theirView = await (await other.call('GET', `/svc/api/api/images/v4/player/${me.id}`)).json()
	const shown = theirView.find((ph) => ph.SavedImageId === posted.body.id)
	assert.equal(shown.Description, 'from the panel')
	assert.ok(!theirView.some((ph) => ph.SavedImageId === hidden.body.id), 'a private photo shows only to them')
	// the panel can flip a photo public or private
	assert.equal((await panel('PATCH', `/players/${me.id}/photos/${hidden.body.id}`, { private: false })).status, 200)
	assert.ok((await (await other.call('GET', `/svc/api/api/images/v4/player/${me.id}`)).json()).some((ph) => ph.SavedImageId === hidden.body.id))
	assert.equal((await panel('PATCH', `/players/${me.id}/photos/${hidden.body.id}`, { private: true })).status, 200)
	assert.equal((await panel('PATCH', `/players/${me.id}/photos/${hidden.body.id}`, {})).status, 400)
	assert.equal((await fetch(GAME + '/svc/img/' + posted.body.name)).headers.get('content-type'), 'image/jpeg')

	assert.equal((await panel('DELETE', `/players/${me.id}/photos/${posted.body.id}`)).status, 200)
	assert.equal((await panel('DELETE', `/players/${other.id}/photos/${hidden.body.id}`)).status, 404) // not theirs
	const after = await (await other.call('GET', `/svc/api/api/images/v4/player/${me.id}`)).json()
	assert.ok(!after.some((ph) => ph.SavedImageId === posted.body.id))

	const pic = await panel.upload(`/players/${me.id}/picture`, jpeg, 'image/jpeg')
	assert.match(pic.body.profileImage, /^profile_\d+_\d+\.jpg$/)
})

test('BlueNet lists the photos players take, newest first, with who took them', async () => {
	const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
	const snapper = await player('76561190000000996')
	for (const d of ['one', 'two', 'three']) await panel.upload(`/players/${snapper.id}/photos?description=${d}`, jpeg, 'image/jpeg')
	const page = (await panel('GET', '/bluenet?limit=2')).body
	assert.deepEqual(page.photos.map((p) => p.description), ['three', 'two'])
	assert.equal(page.photos[0].player.id, snapper.id)
	assert.equal(page.photos[0].player.username.length > 0, true)
	assert.equal(page.more, true)
	const older = (await panel('GET', '/bluenet?limit=2&before=' + page.photos[1].id)).body
	assert.equal(older.photos[0].description, 'one')
	assert.ok((await panel('GET', '/bluenet?player=' + snapper.id)).body.photos.every((p) => p.player.id === snapper.id))
})

test('a gift box from the panel can say it is from any player', async () => {
	const to = await player('76561190000000997')
	const shirts = (await panel('GET', '/catalog?kind=avatar&q=shirt')).body
	let next = 0 // a different shirt each time: one they already own is refused
	const send = (from) => panel('POST', `/players/${to.id}/gift`, { kind: 'avatar', key: shirts[next++].key, from })
	const gifts = async () => (await (await to.call('GET', '/svc/api/api/avatar/v2/gifts')).json())
	assert.equal((await send('')).status, 200)
	assert.equal((await gifts()).at(-1).FromPlayerId, 1) // Coach by default
	const me2 = (await panel('GET', `/players/${me.id}`)).body
	await send(String(me.id))
	assert.equal((await gifts()).at(-1).FromPlayerId, me.id)
	await send('@' + me2.username.toUpperCase())
	assert.equal((await gifts()).at(-1).FromPlayerId, me.id)
	await send(`${me2.displayName} (@${me2.username}) #${me.id}`)
	assert.equal((await gifts()).at(-1).FromPlayerId, me.id)
	assert.equal((await send('nobody_by_this_name')).status, 400)
	next = 0
	assert.equal((await send('')).status, 409) // they have the first shirt already
})

test('the panel grants and takes away cheer badges; taking one away unpins it', async () => {
	const p = await player('76561190000000998')
	const pin = (category) => p.call('POST', '/svc/api/api/PlayerCheer/v1/SetSelectedCheer', new URLSearchParams({ CheerCategory: category }).toString(), FORM)
	assert.equal((await (await pin(40)).json()).Success, false)
	await panel('PATCH', `/players/${p.id}`, { cheers: { creative: 1 } })
	assert.equal((await (await pin(40)).json()).Success, true)
	await panel('PATCH', `/players/${p.id}`, { cheers: { creative: 0 } })
	assert.equal((await (await p.call('GET', `/svc/api/api/playerReputation/v1/${p.id}`)).json()).SelectedCheer, 0)
	// the developer badge can't be granted, only come with the role
	assert.equal((await (await pin(9000)).json()).Success, false)
	await panel('PATCH', `/players/${p.id}`, { role: 'Developer' })
	assert.equal((await (await pin(9000)).json()).Success, true)
	await panel('PATCH', `/players/${p.id}`, { role: 'Player' })
	assert.equal((await (await p.call('GET', `/svc/api/api/playerReputation/v1/${p.id}`)).json()).SelectedCheer, 0)
	// case totals at the top of the Cases page
	const counts = (await panel('GET', '/cases')).body.counts
	assert.ok(counts.total >= counts.open && 'playersReported' in counts)
})

test('Coach comes with the Maker Pen everywhere, the devlocker and Rec Room Plus, but not the influencer program', async () => {
	const coach = (await panel('GET', '/players/1')).body
	assert.equal(coach.devLocker, true)
	assert.deepEqual([coach.data.makerPenEverywhere, coach.data.hasPlus, coach.data.isInfluencer ?? false], [true, true, false])
})

test('Coach comes with the Maker Pen everywhere, the devlocker, Rec Room Plus and every cheer badge, not the influencer program', async () => {
	const coach = (await panel('GET', '/players/1')).body
	assert.equal(coach.devLocker, true)
	assert.deepEqual([coach.data.makerPenEverywhere, coach.data.hasPlus, coach.data.isInfluencer ?? false], [true, true, false])
	for (const key of ['general', 'helpful', 'sportsman', 'greatHost', 'creative']) assert.ok(coach.cheers[key] >= 100, key)
})

test('mass gift reaches every player', async () => {
	const r = await panel('POST', '/gift/mass', { kind: 'tokens', amount: 5, to: 'all' })
	assert.equal(r.status, 200)
	assert.ok(r.body.sent >= 2)
	assert.equal((await panel('POST', '/gift/mass', { kind: 'avatar', key: 'nope' })).status, 400)
})

test('roles: Admin runs everything but maintenance and the server; Community Team looks, gifts and runs the community', async () => {
	const signIn = async (username, role) => {
		const made = (await panel('POST', '/logins', { username, role })).body
		let cookie = null
		const as = async (method, path, body) => {
			const res = await fetch(GAME.replace('https:', 'http:') + '/admin/api' + path, {
				method, headers: { 'content-type': 'application/json', 'x-blueprint-panel': '1', ...(cookie ? { cookie } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			})
			const set = res.headers.get('set-cookie')
			if (set) cookie = set.split(';')[0]
			return { status: res.status, body: await res.json().catch(() => null) }
		}
		assert.equal((await as('POST', '/session', { username, password: made.password })).status, 200)
		await as('PUT', '/password', { current: made.password, next: 'a long new password' })
		return as
	}
	const target = await player('76561190000000993')
	const admin = await signIn('runner', 'Admin')
	for (const [method, path, body] of [['GET', '/store'], ['GET', '/bluenet'], ['GET', '/board'], ['GET', `/players/${target.id}`], ['POST', `/players/${target.id}/gift`, { kind: 'tokens', amount: 5 }], ['PATCH', `/players/${target.id}`, { level: 3 }]]) {
		assert.equal((await admin(method, path, body)).status, 200, `Admin: ${method} ${path}`)
	}
	for (const [method, path, body] of [['POST', '/maintenance', { in: '30m', message: 'x' }], ['GET', '/stress'], ['PUT', '/photon', {}], ['POST', '/logins', { username: 'x1', role: 'Moderator' }]]) {
		assert.equal((await admin(method, path, body)).status, 403, `Admin can't: ${method} ${path}`)
	}

	const community = await signIn('community', 'CommunityTeam')
	const me = (await community('GET', '/state')).body.me
	assert.equal(me.role, 'CommunityTeam')
	for (const [method, path, body] of [['GET', '/bluenet'], ['GET', '/board'], ['GET', '/challenge'], ['GET', '/testcases'], ['GET', `/players/${target.id}`], ['POST', `/players/${target.id}/gift`, { kind: 'tokens', amount: 5 }], ['POST', `/players/${target.id}/message`, { message: 'hi' }]]) {
		assert.equal((await community(method, path, body)).status, 200, `Community Team: ${method} ${path}`)
	}
	for (const [method, path, body] of [['PATCH', `/players/${target.id}`, { level: 4 }], ['POST', `/players/${target.id}/ban`, { length: '1h' }], ['GET', '/store'], ['GET', '/rooms'], ['POST', '/broadcast', { message: 'x' }], ['POST', '/maintenance', { in: '30m' }]]) {
		assert.equal((await community(method, path, body)).status, 403, `Community Team can't: ${method} ${path}`)
	}
})

test('a hidden avatar shows others the default one, and a black avatar shows them a black one; the player still sees their own', async () => {
	const p = await player('76561190000000994')
	const other = await player('76561190000000995')
	const own = await (await p.call('GET', '/svc/econ/api/avatar/v2')).json()
	const seen = async () => (await other.call('GET', `/svc/econ/api/avatar/v2/${p.id}`)).json()
	await panel('PATCH', `/players/${p.id}`, { hideAvatar: true })
	const hidden = await seen()
	assert.ok(hidden.OutfitSelections && hidden.FaceFeatures && hidden.SkinColor, 'every field is there')
	assert.notEqual(hidden.SkinColor === own.SkinColor && hidden.OutfitSelections === own.OutfitSelections, true)
	await panel('PUT', '/settings', { blackAvatarSkinColor: 'BlackSkinColour1', blackAvatarHairColor: 'BlackHairColour1' })
	await panel('PATCH', `/players/${p.id}`, { blackAvatar: true })
	const black = await seen()
	assert.deepEqual([black.SkinColor, black.HairColor], ['BlackSkinColour1', 'BlackHairColour1'])
	assert.equal((await (await p.call('GET', `/svc/econ/api/avatar/v2/${p.id}`)).json()).SkinColor, own.SkinColor)
	assert.equal((await panel('GET', `/players/${p.id}`)).body.blackAvatar, true)
})
