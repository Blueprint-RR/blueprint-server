// Game passwords: a typed password has to be right even on the Steam login, a reset signs everyone out of
// the account, and wrong guesses are limited.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { form, useServer } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('passwords')
const token = (fields) => fetch(GAME + '/svc/auth/connect/token', form({ ver: '20230616', ...fields })).then((r) => r.json())

test('a wrong password typed at the Steam login is refused, not ignored', async () => {
	const panel = await panelOwner()
	const p = await player('76561190000000891')
	await panel('PATCH', `/players/${p.id}`, { password: 'right password 1' })
	const steam = (password) => token({ grant_type: 'cached_login', platform: '0', platform_id: '76561190000000891', account_id: String(p.id), password })
	assert.match((await steam('wrong one')).error_description, /isn't right/)
	assert.ok((await steam('right password 1')).access_token)
	assert.ok((await steam('')).access_token) // the Steam link alone is still enough
})

test('resetting a password signs out whoever is in the account', async () => {
	const panel = await panelOwner()
	const p = await player('76561190000000892')
	assert.equal((await p.call('GET', '/svc/accounts/account/me')).status, 200)
	const reset = (await panel('POST', `/players/${p.id}/password/reset`)).body
	assert.ok(reset.password && reset.until)
	assert.equal((await p.call('GET', '/svc/accounts/account/me')).status, 401, 'the old session is no longer accepted')
	const fresh = await token({ grant_type: 'password', account_id: String(p.id), password: reset.password })
	assert.ok(fresh.access_token)
	const audit = (await panel('GET', '/state')).body
	assert.ok(JSON.stringify(audit).includes('temporary password'))
})

test('five wrong passwords lock password logins for that account for a while', async () => {
	const panel = await panelOwner()
	const p = await player('76561190000000893')
	await panel('PATCH', `/players/${p.id}`, { password: 'good password 1' })
	const login = (password) => token({ grant_type: 'password', account_id: String(p.id), password })
	for (let i = 0; i < 5; i++) assert.match((await login('guess ' + i)).error_description, /don't match/)
	assert.match((await login('good password 1')).error_description, /Too many wrong passwords/)
})
