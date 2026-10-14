// Watch styles: the presets, the server's default, and each player's own saved style (asked for with the id of the
// game's live hub connection, since the patch can't read the game's token).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import WebSocket from 'ws'
import { useServer } from './harness.js'

const { game, player, panelOwner } = useServer('watchstyle')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test("a player's watch style is saved to their account and comes back", async () => {
	const feed = async (query = '') => (await fetch(game + '/blueprint/watchstyle/v1' + query)).json()
	// before a game has signed in: the presets and the default, nobody's own style
	const anon = await feed()
	assert.equal(anon.signedIn, false)
	assert.equal(anon.style, null)
	assert.equal(anon.default.preset, 'blueprint')
	assert.ok(anon.presets.some((p) => p.key === 'original' && p.style.original === true))
	assert.match(anon.default.colors.Accent, /^#[0-9a-f]{6}$/)
	assert.equal((await fetch(game + '/blueprint/watchstyle/v1', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)

	// a game, known by its hub connection
	const p = await player('76561190000000331')
	const id = (await (await p.call('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()).connectionToken
	const hub = new WebSocket(game.replace('https', 'wss') + '/svc/notify/hub/v1?&id=' + id, { headers: { authorization: 'Bearer ' + p.token }, rejectUnauthorized: false })
	await new Promise((resolve, reject) => { hub.on('open', resolve); hub.on('error', reject) })
	await wait(100)
	const mine = await feed('?hub=' + id)
	assert.equal(mine.signedIn, true)
	assert.equal(mine.style, null) // never chose: the default applies

	const put = (body) => fetch(game + '/blueprint/watchstyle/v1?hub=' + id, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	assert.equal((await put([1, 2])).status, 400)
	const saved = await (await put({ preset: 'custom', colors: { Accent: '#FF00AA', Background: 'not a colour' }, textScale: 9, depth: 0, menuScale: 0.9, bold: true, junk: 1 })).json()
	assert.equal(saved.style.colors.Accent, '#ff00aa')
	assert.equal(saved.style.colors.Background, anon.default.colors.Background) // a bad colour falls back
	assert.equal(saved.style.textScale, 1.3) // kept inside what the menus can take
	assert.equal(saved.style.depth, 0)
	assert.equal(saved.style.bold, true)
	assert.equal(saved.style.junk, undefined)
	assert.deepEqual((await feed('?hub=' + id)).style, saved.style)
	// someone else's game doesn't see it
	assert.equal((await feed('?hub=' + id.replace(/.$/, id.endsWith('0') ? '1' : '0'))).style, null)
	// the animated background is part of the style: one of the known patterns, and how much of it shows
	const moving = await (await put({ preset: 'custom', anim: 'ripples', animStrength: 0.85 })).json()
	assert.deepEqual({ anim: moving.style.anim, strength: moving.style.animStrength }, { anim: 'ripples', strength: 0.85 })
	const odd = await (await put({ preset: 'custom', anim: 'not-a-pattern', animStrength: 7 })).json()
	assert.deepEqual({ anim: odd.style.anim, strength: odd.style.animStrength }, { anim: 'none', strength: 1 })
	// and so is the home page's layout
	assert.equal((await (await put({ preset: 'custom', layout: 'grid' })).json()).style.layout, 'grid')
	assert.equal((await (await put({ preset: 'custom', layout: 'sideways' })).json()).style.layout, 'classic')
	assert.equal((await feed('?hub=' + id)).presets.every((x) => x.style.anim === undefined), true) // (a preset is colours: it doesn't say)

	// back to the default, and the default is the panel's to choose
	assert.equal((await (await fetch(game + '/blueprint/watchstyle/v1?hub=' + id, { method: 'DELETE' })).json()).style, null)
	const panel = await panelOwner()
	assert.equal((await panel('PUT', '/settings', { watchStylePreset: 'no-such-look' })).status, 400)
	assert.equal((await panel('PUT', '/settings', { watchStylePreset: 'midnight' })).status, 200)
	assert.equal((await feed('?hub=' + id)).default.preset, 'midnight')
	hub.close()
})
