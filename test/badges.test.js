// Custom cheer badges: made in the panel's Badges tab, worn by whoever may wear them, listed in the patch's feed with
// who is wearing which, and taken off when they're taken away or deleted.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('badges')

const form = (fields) => new URLSearchParams(fields).toString()
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const pin = async (p, category) => (await (await p.call('POST', '/svc/api/api/PlayerCheer/v1/SetSelectedCheer', form({ CheerCategory: category }), FORM)).json()).Success
const feed = async () => (await fetch(GAME + '/blueprint/badges/v1')).json()

test('a badge is made with a picture, worn only by whoever may wear it, and shown in the feed', async () => {
	const panel = await panelOwner()
	const a = await player('76561190000000981')
	const b = await player('76561190000000982')
	// a picture is required, and it has to be a square PNG
	assert.equal((await panel.upload('/badges?name=Beta', Buffer.from('nope'), 'application/octet-stream')).status, 400)
	assert.equal((await panel.upload('/badges?name=', PNG, 'image/png')).status, 400)
	const made = await panel.upload('/badges?name=Beta%20tester', PNG, 'image/png')
	assert.equal(made.status, 200)
	const category = made.body.made
	assert.ok(category >= 9100)

	// only given players may wear it
	assert.equal(await pin(a, category), false)
	assert.equal((await panel('POST', `/badges/${category}/grant`, { accountId: a.id, granted: true })).status, 200)
	assert.equal(await pin(a, category), true)
	assert.equal(await pin(b, category), false)

	const f = await feed()
	const listed = f.badges.find((x) => x.category === category)
	assert.equal(listed.name, 'Beta tester')
	assert.deepEqual(listed.allowed, [a.id])
	assert.equal(f.wearing[a.id], category)
	assert.match((await fetch(GAME + `/blueprint/badges/v1/${category}/image`)).headers.get('content-type'), /^image\/png/)
	// the picture itself, byte for byte (it once went out as JSON of its bytes)
	assert.deepEqual(Buffer.from(await (await fetch(GAME + `/blueprint/badges/v1/${category}/image`)).arrayBuffer()), PNG)

	// anyone: b can wear it too
	assert.equal((await panel('PATCH', `/badges/${category}`, { everyone: true })).status, 200)
	assert.equal(await pin(b, category), true)
})

test('taking a badge away or deleting it takes it off whoever wears it', async () => {
	const panel = await panelOwner()
	const c = await player('76561190000000983')
	const made = await panel.upload('/badges?name=Gone&everyone=0', PNG, 'image/png')
	const category = made.body.made
	await panel('POST', `/badges/${category}/grant`, { accountId: c.id, granted: true })
	assert.equal(await pin(c, category), true)
	await panel('POST', `/badges/${category}/grant`, { accountId: c.id, granted: false })
	assert.equal((await feed()).wearing[c.id], undefined)

	const kept = await panel.upload('/badges?name=Deleted&everyone=1', PNG, 'image/png')
	assert.equal(await pin(c, kept.body.made), true)
	assert.equal((await panel('DELETE', `/badges/${kept.body.made}`)).status, 200)
	assert.equal((await feed()).wearing[c.id], undefined)
	assert.equal(await pin(c, kept.body.made), false)
})

test('a holotar track is kept under its recording name and read back; bad names and bodies are refused', async () => {
	const track = JSON.stringify({ v: 1, frames: [{ t: 0, mario: null }] })
	assert.equal((await fetch(GAME + '/blueprint/holotars/v1/abc_123.holo', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: track })).status, 204)
	assert.deepEqual(await (await fetch(GAME + '/blueprint/holotars/v1/abc_123.holo')).json(), JSON.parse(track))
	assert.equal((await fetch(GAME + '/blueprint/holotars/v1/nothing-here')).status, 404)
	assert.equal((await fetch(GAME + '/blueprint/holotars/v1/..%2F..%2Fx', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: track })).status, 400)
	assert.equal((await fetch(GAME + '/blueprint/holotars/v1/ok', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'nope' })).status, 400)
})

test('a badge can be worn by whole roles, and the game\'s own badges can be downloaded as bases', async () => {
	const panel = await panelOwner()
	const d = await player('76561190000000984')
	const made = await panel.upload('/badges?name=Players&roles=Player', PNG, 'image/png')
	assert.equal(made.status, 200)
	const category = made.body.made
	assert.deepEqual(made.body.badges.find((x) => x.category === category).roles, ['Player'])
	assert.equal(await pin(d, category), true)   // (a new account is a Player)
	assert.ok((await feed()).badges.find((x) => x.category === category).allowed.includes(d.id))
	// no roles left: only those given it
	assert.equal((await panel('PATCH', `/badges/${category}`, { roles: [] })).status, 200)
	assert.equal((await feed()).wearing[d.id], undefined)
	assert.equal(await pin(d, category), false)
	// junk roles are dropped
	assert.deepEqual((await panel('PATCH', `/badges/${category}`, { roles: ['Owner', 'Moderator'] })).body.badges.find((x) => x.category === category).roles, ['Moderator'])
	const bases = (await panel('GET', '/badges')).body.bases
	assert.ok(Array.isArray(bases))
})
