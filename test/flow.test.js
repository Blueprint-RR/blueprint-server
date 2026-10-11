// End-to-end: starts a real server on a spare port with a throwaway data folder, then walks the
// same path the admin panel and the game walk. Run with: npm test
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0' // the server's certificate is its own

const PORT = 4700 + Math.floor(Math.random() * 200)
const GAME = 'https://localhost:' + PORT
const PANEL = 'http://localhost:' + PORT + '/admin/api'
const dataDir = mkdtempSync(join(tmpdir(), 'blueprint-test-'))
let server
let cookie = ''

const STEAM_A = '76561190000000002' // made-up ids below Steam's first real account number
const STEAM_B = '76561190000000003'

before(async () => {
	server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/index.js', import.meta.url))], {
		env: { ...process.env, BLUEPRINT_PORT: String(PORT), BLUEPRINT_DATA: dataDir, BLUEPRINT_BIND: '127.0.0.1' },
		stdio: 'ignore',
	})
	for (let i = 0; i < 50; i++) {
		try {
			await fetch('http://localhost:' + PORT + '/admin/api/setup')
			return
		} catch {
			await new Promise((r) => setTimeout(r, 100))
		}
	}
	throw new Error('server did not start')
})

after(() => {
	server?.kill()
	setTimeout(() => rmSync(dataDir, { recursive: true, force: true }), 300).unref()
})

async function panel(method, path, body) {
	const res = await fetch(PANEL + path, {
		method,
		headers: { 'content-type': 'application/json', 'x-blueprint-panel': '1', cookie },
		body: body === undefined ? undefined : JSON.stringify(body),
	})
	const set = res.headers.get('set-cookie')
	if (set) cookie = set.split(';')[0]
	return { status: res.status, body: await res.json().catch(() => null) }
}

const form = (fields) => ({
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded' },
	body: new URLSearchParams(fields).toString(),
})

test('the name server maps every service to a path on this server, over https', async () => {
	const map = await (await fetch(GAME + '/?v=2')).json()
	assert.equal(map.Auth, GAME + '/svc/auth')
	assert.equal(map.Accounts, GAME + '/svc/accounts')
	assert.ok(Object.keys(map).length > 30)
})

test('nobody can use the panel until the owner login exists, and then only signed in', async () => {
	assert.deepEqual((await panel('GET', '/setup')).body, { needed: true })
	assert.equal((await panel('GET', '/state')).status, 401)
	assert.equal((await panel('POST', '/setup', { username: 'lunar', password: 'short' })).status, 400)
	const made = await panel('POST', '/setup', { username: 'lunar', password: 'a long test password' })
	assert.equal(made.status, 200)
	assert.equal(made.body.me.role, 'Owner')
	assert.equal((await panel('POST', '/setup', { username: 'second', password: 'a long test password' })).status, 409)
	assert.equal((await panel('GET', '/state')).status, 200)
})

test('a change without the panel header is refused', async () => {
	const res = await fetch(PANEL + '/whitelist', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{}' })
	assert.equal(res.status, 400)
})

test('with the whitelist off, any Steam account gets an account made for it, and ids count up from 2', async () => {
	const state = (await panel('GET', '/state')).body
	assert.equal(state.settings.whitelistOn, false)
	assert.deepEqual([state.players[0].name, state.players[0].level, state.players[0].account], ['Coach', 99, 1])
	// the game's "create account" button: no cached login first, straight to the token call
	const made = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000090' }))
	assert.equal(made.status, 200)
	const claims = JSON.parse(Buffer.from((await made.json()).access_token.split('.')[1], 'base64url').toString())
	assert.equal(claims.sub, '2')
	assert.ok(claims.role.includes('developer')) // nobody is set as owner, so the first account is the owner's
	// a Steam account with no account yet gets an empty list: that is what shows the create-account screen
	const none = await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/76561190000000091')).json()
	assert.deepEqual(none, [])
	const created = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000091', password: 'hunter2 at creation' }))
	assert.equal(created.status, 200)
	const cached = await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/76561190000000091')).json()
	assert.equal(cached[0].accountId, 3)
	const detail = (await panel('GET', '/players/3')).body
	assert.equal(detail.hasPassword, true)
	assert.ok(!JSON.stringify(detail).includes('hunter2') && !('password_hash' in detail) && !('passwordHash' in detail))
	// that password logs in by username, and a wrong one does not
	assert.match(detail.username, /^[A-Z][a-z]+[A-Z][a-z]+\d{4}$/) // a generated name like SwiftKoala4821
	const byPassword = (password) => fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'password', username: detail.username, password }))
	assert.equal((await byPassword('hunter2 at creation')).status, 200)
	assert.equal((await byPassword('wrong')).status, 400)
	assert.equal((await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'password', username: (await panel('GET', '/players/2')).body.username, password: '' }))).status, 400)
	// changing it in game needs the old one; the panel can set one outright or remove it
	const token = (await (await byPassword('hunter2 at creation')).json()).access_token
	const change = (fields) => fetch(GAME + '/svc/auth/account/me/changepassword', { ...form(fields), headers: { ...form(fields).headers, authorization: 'Bearer ' + token } })
	assert.equal((await change({ oldPassword: 'nope', newPassword: 'second password' })).status, 400)
	assert.equal((await change({ oldPassword: 'hunter2 at creation', newPassword: 'second password' })).status, 200)
	assert.equal((await byPassword('second password')).status, 200)
	assert.equal((await panel('PATCH', '/players/3', { password: 'set by an admin' })).status, 200)
	assert.equal((await byPassword('set by an admin')).status, 200)
	assert.equal((await panel('PATCH', '/players/3', { clearPassword: true })).status, 200)
	assert.equal((await byPassword('set by an admin')).status, 400)
	const byHand = await panel('POST', '/players', { username: 'npc_guide', displayName: 'Guide' })
	assert.equal(byHand.body.account, 4)
	assert.equal((await panel('POST', '/players', { username: 'npc_guide' })).status, 409)
	// deleting the newest account must not hand its number to the next one
	assert.equal((await panel('DELETE', '/players/4', { confirm: 'npc_guide' })).status, 200)
	assert.equal((await panel('POST', '/players', { username: 'second_npc' })).body.account, 5)
	assert.equal((await panel('PUT', '/settings', { whitelistOn: true })).status, 200)
})

test('a Steam account that is not on the whitelist is turned away and shows up for the panel', async () => {
	const cached = await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/' + STEAM_A)).json()
	assert.deepEqual(cached, [])
	const token = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: STEAM_A }))
	assert.equal(token.status, 400)
	assert.equal((await token.json()).error, 'invalid_grant')
	const state = (await panel('GET', '/state')).body
	assert.equal(state.turnedAway[0].steamId, STEAM_A)
	assert.ok(state.audit.some((row) => row.kind === 'denied' && row.steamId === STEAM_A))
})

let accessToken = ''

test('once whitelisted, the first login makes the account and a token that works', async () => {
	assert.equal((await panel('POST', '/whitelist', { steam: 'not a steam id' })).status, 400)
	assert.equal((await panel('POST', '/whitelist', { steam: 'https://steamcommunity.com/profiles/' + STEAM_A, name: 'faith' })).status, 200)
	assert.equal((await panel('POST', '/whitelist', { steam: STEAM_A })).status, 409)

	assert.deepEqual(await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/' + STEAM_A)).json(), [])
	const reply = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: STEAM_A, ver: '20230616' }))).json()
	assert.ok(reply.access_token && reply.refresh_token)
	const cached = await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/' + STEAM_A)).json()
	assert.equal(cached.length, 1)
	assert.equal(cached[0].accountId, 6) // 1 is Coach, 2 to 5 were made in the test above
	assert.equal(cached[0].requirePassword, false)
	accessToken = reply.access_token
	const claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString())
	assert.equal(claims.sub, '6')
	assert.deepEqual(claims.role, ['gameClient'])

	const me = await (await fetch(GAME + '/svc/accounts/account/me', { headers: { authorization: 'Bearer ' + accessToken } })).json()
	assert.equal(me.accountId, 6)
	assert.equal(me.username, 'faith')
	assert.ok(!('juniorState' in me))

	assert.equal((await fetch(GAME + '/svc/accounts/account/me')).status, 401)
	const bulk = await (await fetch(GAME + '/svc/accounts/account/bulk?id=1&id=6,99')).json()
	assert.deepEqual(bulk.map((a) => a.accountId), [1, 6, 99])
	assert.equal(bulk[0].username, 'Coach')
})

test('the Steam account set as the owner is made a developer', async () => {
	assert.equal((await panel('PUT', '/settings', { ownerSteamId: STEAM_B })).status, 200)
	await panel('POST', '/whitelist', { steam: STEAM_B, name: 'lunar' })
	const reply = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: STEAM_B }))).json()
	const claims = JSON.parse(Buffer.from(reply.access_token.split('.')[1], 'base64url').toString())
	assert.equal(claims.sub, '7')
	assert.ok(claims.role.includes('developer') && claims.role.includes('communityteam'))
})

test('pausing, banning and switching the whitelist off all take effect at the next login', async () => {
	const login = () => fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: STEAM_A }))
	await panel('PATCH', '/whitelist/' + STEAM_A, { allowed: false })
	assert.equal((await login()).status, 400)
	await panel('PATCH', '/whitelist/' + STEAM_A, { allowed: true })
	assert.equal((await login()).status, 200)
	await panel('PATCH', '/players/6', { banned: true })
	assert.equal((await login()).status, 400)
	await panel('PATCH', '/players/6', { banned: false })
	const removed = await panel('DELETE', '/whitelist/' + STEAM_A)
	assert.equal((await login()).status, 400)
	await panel('PUT', '/settings', { whitelistOn: false })
	assert.equal((await login()).status, 200)
	await panel('PUT', '/settings', { whitelistOn: true })
	assert.equal((await panel('POST', '/whitelist/restore', removed.body.removed)).status, 200)
	assert.equal((await login()).status, 200)
})

test('a player can be edited in full from the panel, signed out, and deleted', async () => {
	const authed = () => ({ headers: { authorization: 'Bearer ' + accessToken } })
	const before = (await panel('GET', '/players/6')).body
	assert.equal(before.username, 'faith')
	assert.equal((await panel('PATCH', '/players/6', { username: 'Coach' })).status, 409)
	assert.equal((await panel('PATCH', '/players/6', { level: -1 })).status, 200) // negative levels are allowed
	assert.equal((await panel('PATCH', '/players/6', { data: [] })).status, 400)
	const edit = await panel('PATCH', '/players/6', {
		displayName: 'Faith!', username: 'faith2', bio: 'hello', level: 30, xp: 1234, role: 'Moderator',
		data: { ...before.data, identityFlags: 4 },
		avatar: { OutfitSelections: 'x', FaceFeatures: '{}', SkinColor: 's', HairColor: 'h' },
	})
	assert.equal(edit.status, 200)
	assert.ok(edit.body.changed.includes('level') && edit.body.changed.includes('avatar'))
	const after = (await panel('GET', '/players/6')).body
	assert.deepEqual([after.displayName, after.username, after.bio, after.level, after.xp, after.role], ['Faith!', 'faith2', 'hello', 30, 1234, 'Moderator'])
	assert.equal(after.data.identityFlags, 4)
	const me = await (await fetch(GAME + '/svc/accounts/account/me', authed())).json()
	assert.equal(me.displayName, 'Faith!')
	assert.equal(me.identityFlags, 4)
	assert.equal((await panel('PATCH', '/players/6', { displayName: 'Faith!' })).body.changed.length, 0)

	assert.equal((await panel('POST', '/players/6/signout')).status, 200)
	assert.equal((await fetch(GAME + '/svc/accounts/account/me', authed())).status, 401)
	await new Promise((r) => setTimeout(r, 2100)) // a token issued after the sign-out second is good again
	const reply = await (await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'cached_login', platform: '0', platform_id: STEAM_A }))).json()
	accessToken = reply.access_token
	assert.equal((await fetch(GAME + '/svc/accounts/account/me', authed())).status, 200)

	assert.equal((await panel('DELETE', '/players/1', { confirm: 'Coach' })).status, 400)
	assert.equal((await panel('DELETE', '/players/2', { confirm: 'wrong' })).status, 400)
	assert.equal((await panel('PATCH', '/players/1', { role: 'Player' })).status, 400)

	// a throwaway account, to delete
	await panel('POST', '/whitelist', { steam: '76561190000000044', name: 'temp' })
	await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000044' }))
	const cached = await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/76561190000000044')).json()
	const id = cached[0].accountId
	assert.equal((await panel('DELETE', '/players/' + id, { confirm: 'temp' })).status, 200)
	assert.equal((await panel('GET', '/players/' + id)).status, 404)
})

test('only the owner can create panel logins, and a new login has to change its one-time password', async () => {
	const made = await panel('POST', '/logins', { username: 'faith', role: 'Admin' })
	assert.equal(made.status, 200)
	assert.ok(made.body.password.length >= 10)
	assert.equal((await panel('POST', '/logins', { username: 'boss', role: 'Emperor' })).status, 400) // not a role (an owner may make other owners)

	const ownerCookie = cookie
	cookie = ''
	const signedIn = await panel('POST', '/session', { username: 'faith', password: made.body.password })
	assert.equal(signedIn.status, 200)
	assert.equal(signedIn.body.me.mustChange, true)
	assert.equal((await panel('POST', '/logins', { username: 'sneaky', role: 'Admin' })).status, 403)
	assert.equal((await panel('PUT', '/settings', { requireSteamTicket: true })).status, 403)
	assert.equal((await panel('POST', '/whitelist', { steam: '76561190000000009', name: 'ok' })).status, 200)
	assert.equal((await panel('PUT', '/password', { current: made.body.password, next: 'another long password' })).status, 200)
	cookie = ownerCookie
	assert.equal((await panel('DELETE', '/logins/lunar')).status, 403)
	assert.equal((await panel('DELETE', '/logins/faith')).status, 200)
})

test('the startup config answers, and only our build passes the version check', async () => {
	const check = (v) => fetch(GAME + '/svc/api/api/versioncheck/v4?v=' + v).then((r) => r.json())
	assert.equal((await check('20230616')).VersionStatus, 0)
	assert.equal((await check('20210804')).VersionStatus, 1)
	const config = await (await fetch(GAME + '/svc/api/api/config/v2')).json()
	assert.ok(Array.isArray(config.LevelProgressionMaps) && config.ShareBaseUrl.startsWith(GAME))
	const flags = await (await fetch(GAME + '/svc/api/api/gameconfigs/v1/all')).json()
	assert.ok(flags.length > 100 && 'Key' in flags[0] && 'Value' in flags[0])
	assert.equal((await (await fetch(GAME + '/svc/api/api/config/v1/amplitude')).json()).AmplitudeKey, '')
})

test('the avatar calls made during login answer, and a saved avatar comes back', async () => {
	const authed = { headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' } }
	const unlocked = await fetch(GAME + '/svc/econ/api/avatar/v1/defaultunlocked')
	assert.equal(unlocked.headers.get('cache-control'), 'no-store, no-cache, max-age=0')
	assert.ok((await unlocked.json()).length > 50)
	const items = await (await fetch(GAME + '/svc/econ/api/avatar/v4/items', authed)).json()
	assert.ok('avatarItemDesc' in items[0] && 'isBaseAvatarItem' in items[0])
	const mine = await (await fetch(GAME + '/svc/econ/api/avatar/v2', authed)).json()
	assert.ok(typeof mine.OutfitSelections === 'string')
	// no shared default: a brand-new account gets a random starting look from the game's own unlocked hair
	// and colours, in the Rec Room tee
	const starting = JSON.parse(readFileSync(new URL('../static/starting-avatar.json', import.meta.url), 'utf8'))
	await panel('POST', '/whitelist', { steam: '76561190000000077', name: 'fresh look' })
	const madeFresh = await fetch(GAME + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: '76561190000000077' }))
	const freshText = await madeFresh.text()
	assert.equal(madeFresh.status, 200, freshText)
	const fresh = JSON.parse(freshText).access_token
	const freshAuth = { headers: { authorization: 'Bearer ' + fresh } }
	const look = await (await fetch(GAME + '/svc/econ/api/avatar/v2', freshAuth)).json()
	const [hair, shirt] = look.OutfitSelections.split(';')
	assert.ok(starting.hairItems.includes(hair.split(',')[0]) && hair.endsWith(',,0'))
	assert.equal(shirt, starting.shirt + ',,1')
	assert.ok(starting.skinColors.includes(look.SkinColor) && starting.naturalHairColors.includes(look.HairColor))
	assert.equal(JSON.parse(look.FaceFeatures).hairSecondaryColorId, look.HairColor)
	assert.deepEqual(await (await fetch(GAME + '/svc/econ/api/avatar/v2', freshAuth)).json(), look) // kept, not re-rolled
	const changed = { ...mine, SkinColor: 'test-skin' }
	assert.equal((await fetch(GAME + '/svc/econ/api/avatar/v2/set', { ...authed, method: 'POST', body: JSON.stringify(changed) })).status, 200)
	assert.equal((await (await fetch(GAME + '/svc/econ/api/avatar/v2', authed)).json()).SkinColor, 'test-skin')
	// An empty avatar would make the next login fail with "doll", so it's refused and the saved one kept.
	assert.equal((await fetch(GAME + '/svc/econ/api/avatar/v2/set', { ...authed, method: 'POST', body: '{}' })).status, 400)
	assert.equal((await (await fetch(GAME + '/svc/econ/api/avatar/v2', authed)).json()).SkinColor, 'test-skin')
	assert.equal((await (await fetch(GAME + '/svc/econ/api/avatar/v2/6')).json()).SkinColor, 'test-skin')
	assert.equal((await fetch(GAME + '/svc/econ/api/avatar/v2')).status, 401)
	assert.equal((await fetch(GAME + '/svc/api/api/gamesight/event', { method: 'POST' })).status, 200)
	assert.deepEqual(await (await fetch(GAME + '/svc/api/api/relationships/v1/bulkignoreplatformusers', { ...authed, method: 'POST', body: '[]' })).json(), [])
})

test('every account starts with the Blueprint logo as its profile picture, Coach included', async () => {
	const coach = await (await fetch(GAME + '/svc/accounts/account/1')).json()
	const picture = await fetch(GAME + '/svc/img/' + coach.profileImage + '?sig=p1')
	assert.equal(picture.status, 200)
	assert.equal(picture.headers.get('content-type'), 'image/jpeg')
	assert.ok(picture.headers.get('content-signature').startsWith('key-id=KEY:RSA:p1.rec.net; data='))
	const bytes = Buffer.from(await picture.arrayBuffer())
	assert.ok(bytes.length > 5000 && bytes[0] === 0xff && bytes[1] === 0xd8) // a real JPEG
	// an image nobody has uploaded falls back to the same picture, and paths cannot climb out of the folder
	const missing = Buffer.from(await (await fetch(GAME + '/svc/img/never-uploaded.png')).arrayBuffer())
	assert.equal(missing.length, bytes.length)
	assert.equal((await fetch(GAME + '/svc/img/..%2F..%2Fpackage.json')).headers.get('content-type'), 'image/jpeg')
})

test('the panel lists rooms, edits them, messages players, announces, and takes Photon ids it never shows back', async () => {
	const list = (await panel('GET', '/rooms')).body.rooms
	const rec = list.find((r) => r.name === 'RecCenter')
	assert.equal(rec.official, true)
	assert.equal((await panel('PATCH', '/rooms/' + rec.id, { name: 'Renamed' })).status, 400)
	assert.equal((await panel('PATCH', '/rooms/' + rec.id, { description: 'hello there' })).status, 200)
	assert.equal((await panel('GET', '/rooms/' + rec.id)).body.room.Description, 'hello there')
	assert.equal((await panel('POST', '/players/6/message', { message: 'hi from the panel' })).status, 200)
	assert.equal((await panel('POST', '/broadcast', { message: 'server restarting soon' })).status, 200)
	assert.equal((await panel('PUT', '/photon', { realtimeAppId: 'not-an-id' })).status, 400)
	assert.equal((await panel('PUT', '/photon', { realtimeAppId: '00000000-0000-4000-8000-000000000001', region: 'eu' })).status, 200)
	const server = (await panel('GET', '/state')).body.server
	assert.equal(server.photon.realtime, true)
	assert.equal(server.photon.region, 'eu')
	assert.ok(!JSON.stringify(server).includes('00000000-0000-4000-8000-000000000001'))
	const info = await (await fetch(GAME + '/svc/match/player/connection-info', { headers: { authorization: 'Bearer ' + accessToken } })).json()
	assert.equal(info.value.photonRealtimeAppId, '00000000-0000-4000-8000-000000000001') // the game does get it
})

test('a profile picture uploaded from the panel is what the game is served for that player', async () => {
	const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)])
	const send = (body, type) => fetch(PANEL + '/players/6/picture', { method: 'POST', headers: { 'content-type': type, 'x-blueprint-panel': '1', cookie }, body })
	assert.equal((await send(Buffer.from('not an image at all'), 'image/png')).status, 400)
	const up = await send(png, 'image/png')
	assert.equal(up.status, 200)
	const name = (await up.json()).profileImage
	assert.match(name, /^profile_6_\d+\.png$/)
	const me = await (await fetch(GAME + '/svc/accounts/account/me', { headers: { authorization: 'Bearer ' + accessToken } })).json()
	assert.equal(me.profileImage, name)
	const served = Buffer.from(await (await fetch(GAME + '/svc/img/' + name)).arrayBuffer())
	assert.ok(served.equals(png))
	assert.equal((await panel('DELETE', '/players/6/picture')).body.profileImage, 'DefaultProfileImage.jpg')
})

test('a request nothing answers is a 404 and lands in the unanswered list', async () => {
	assert.equal((await fetch(GAME + '/svc/api/api/not/built/yet?x=1')).status, 404)
	const state = (await panel('GET', '/state')).body
	assert.ok(state.server.unanswered.some((u) => u.path === '/svc/api/api/not/built/yet'))
})

test('one Steam account can have several accounts, and Coach can be shared by linking Steam accounts to it', async () => {
	const ALT = '76561190000000123', FRIEND = '76561190000000124'
	await panel('POST', '/whitelist', { steam: ALT })
	await panel('POST', '/whitelist', { steam: FRIEND })
	const token = (fields) => fetch(GAME + '/svc/auth/connect/token', form({ platform: '0', ...fields }))
	const sub = async (reply) => JSON.parse(Buffer.from((await reply.json()).access_token.split('.')[1], 'base64url').toString()).sub
	const picker = async (steam) => (await (await fetch(GAME + '/svc/auth/cachedlogin/forplatformid/0/' + steam)).json()).map((c) => c.accountId)

	// "create an account" twice from one Steam account: two accounts, both in its picker
	const first = Number(await sub(await token({ grant_type: 'create_account', platform_id: ALT })))
	const second = Number(await sub(await token({ grant_type: 'create_account', platform_id: ALT, password: 'alt pass' })))
	assert.ok(second > first)
	assert.deepEqual((await picker(ALT)).sort(), [first, second])
	// the picker's choice comes back as account_id, and only a linked account is let in
	assert.equal(await sub(await token({ grant_type: 'cached_login', platform_id: ALT, account_id: String(first) })), String(first))
	assert.equal((await token({ grant_type: 'cached_login', platform_id: FRIEND, account_id: String(first) })).status, 400)
	assert.equal((await token({ grant_type: 'cached_login', platform_id: ALT, account_id: '1' })).status, 400)

	// linking a Steam account to Coach puts Coach in its picker, alongside its own accounts
	assert.equal((await panel('POST', '/players/1/steam', { steam: 'not one' })).status, 400)
	assert.equal((await panel('POST', '/players/1/steam', { steam: 'https://steamcommunity.com/profiles/' + ALT })).status, 200)
	assert.equal((await panel('POST', '/players/1/steam', { steam: FRIEND })).status, 200)
	assert.equal((await panel('POST', '/players/1/steam', { steam: FRIEND })).status, 409)
	assert.ok((await picker(ALT)).includes(1) && (await picker(FRIEND)).includes(1))
	const coach = await token({ grant_type: 'cached_login', platform_id: FRIEND, account_id: '1' })
	assert.equal(coach.status, 200)
	const coachToken = (await coach.json()).access_token
	const claims = JSON.parse(Buffer.from(coachToken.split('.')[1], 'base64url').toString())
	assert.ok(claims.role.includes('developer'))
	assert.equal((await (await fetch(GAME + '/svc/accounts/account/me', { headers: { authorization: 'Bearer ' + coachToken } })).json()).username, 'Coach')
	const detail = (await panel('GET', '/players/1')).body
	assert.deepEqual(detail.steam.map((s) => s.id), [ALT, FRIEND])
	assert.ok((await panel('GET', '/state')).body.players.find((p) => p.account === 1).steamIds.includes(FRIEND))
	// unlinking takes it back out of the picker
	assert.equal((await panel('DELETE', '/players/1/steam/' + FRIEND)).status, 200)
	assert.equal((await token({ grant_type: 'cached_login', platform_id: FRIEND, account_id: '1' })).status, 400)
	assert.ok(!(await picker(FRIEND)).includes(1))

	// a ban is on the account: the other one still logs in, but no more can be made
	await panel('PATCH', '/players/' + second, { banned: true })
	assert.equal((await token({ grant_type: 'cached_login', platform_id: ALT, account_id: String(second) })).status, 400)
	assert.equal((await token({ grant_type: 'cached_login', platform_id: ALT, account_id: String(first) })).status, 200)
	assert.equal((await token({ grant_type: 'create_account', platform_id: ALT })).status, 400)
	await panel('PATCH', '/players/' + second, { banned: false })
})

test('not being blocked reads as category 0, since -1 is a moderator block to the 2023 client', async () => {
	const block = await (await fetch(GAME + '/svc/api/api/PlayerReporting/v1/moderationBlockDetails', { headers: { authorization: 'Bearer ' + accessToken } })).json()
	assert.deepEqual(block, { ReportCategory: 0, Duration: 0, GameSessionId: 0, Message: '' })
	// the game itself POSTs it, with its device token as a form field
	const posted = await fetch(GAME + '/svc/api/api/PlayerReporting/v1/moderationBlockDetails', { method: 'POST', headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/x-www-form-urlencoded' }, body: 'deviceToken=' })
	assert.equal(posted.status, 200)
	assert.deepEqual(await posted.json(), block)
})

test('the cheat-flag check and the bulk account lookup also answer the POSTs the game sends', async () => {
	const auth = { authorization: 'Bearer ' + accessToken }
	const hile = await fetch(GAME + '/svc/api/api/PlayerReporting/v1/hile', { method: 'POST', headers: auth })
	assert.equal(hile.status, 200)
	assert.equal(await hile.json(), false)
	const bulk = await fetch(GAME + '/svc/accounts/account/bulk', { method: 'POST', headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' }, body: 'id=1&id=6' })
	assert.deepEqual((await bulk.json()).map((a) => a.accountId), [1, 6])
})
