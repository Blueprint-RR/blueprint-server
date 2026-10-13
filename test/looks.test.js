// Custom clothing looks: a new look for one of the game's avatar items, made in the panel, listed for the patch,
// and owned like any other avatar item.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game, player, panelOwner } = useServer('looks')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const TEE = '1940c740-695d-4481-a802-bb11b6561635' // the Rec Room untucked tee

test('a recolour and a custom look reach the patch and can be owned', async () => {
	const panel = await panelOwner()
	const feed = async () => (await fetch(game + '/blueprint/looks/v1')).json()
	assert.deepEqual(await feed(), [])

	// what a look can start from: by name, and every swatch of one item
	const byName = (await panel('GET', '/looks/bases?q=' + encodeURIComponent('untucked tee'))).body.bases
	const plain = byName.find((b) => b.desc === TEE + ',')
	assert.ok(plain, 'the plain tee is a base')
	assert.match(plain.colors._Red_Col, /^#[0-9a-f]{6}$/)
	assert.equal(plain.shader, 'AG/Avatar')
	const swatches = (await panel('GET', '/looks/bases?item=' + TEE)).body.bases
	assert.ok(swatches.length > 5 && swatches.every((b) => b.item === TEE))

	// a recolour: starts with the base look's colours, then any colour can be anything
	assert.equal((await panel('POST', '/looks', { name: '', baseDesc: plain.desc })).status, 400)
	assert.equal((await panel('POST', '/looks', { name: 'Blueprint Tee', baseDesc: 'not-an-item,' })).status, 400)
	const made = await panel('POST', '/looks', { name: 'Blueprint Tee', kind: 'recolor', baseDesc: plain.desc })
	assert.equal(made.status, 200, JSON.stringify(made.body))
	const guid = made.body.made
	let look = made.body.looks.find((l) => l.guid === guid)
	assert.equal(look.desc, TEE + ',' + guid)
	assert.deepEqual(look.colors, plain.colors)
	assert.equal((await panel('PATCH', '/looks/' + guid, { colors: { _Red_Col: 'blue' } })).status, 400)
	assert.equal((await panel('PATCH', '/looks/' + guid, { colors: { _Shiny: '#ffffff' } })).status, 400)
	assert.equal((await panel('PATCH', '/looks/' + guid, { colors: { _Red_Col: '#2f6bff', _Base_Col: '#101010' } })).status, 200)
	// it keeps the item's own textures: no uploads
	assert.equal((await panel.upload('/looks/' + guid + '/textures/base', PNG, 'image/png')).status, 400)

	let [listed] = await feed()
	assert.equal(listed.Guid, guid)
	assert.equal(listed.ItemGuid, TEE)
	assert.equal(listed.BaseGuid, '') // the tee's default look
	assert.ok(listed.LoadGuid.length > 10) // a real look of the tee, for the game to load in its place
	assert.deepEqual(listed.Colors._Red_Col, [0.1843, 0.4196, 1])
	assert.deepEqual(listed.Colors._Green_Col.length, 3) // untouched colours are still sent: the look is complete on its own
	assert.deepEqual(listed.Textures, {})

	// a custom look, from a look that has a combination guid: its own mask and logo, and where the logo sits
	const fancy = swatches.find((b) => b.desc !== plain.desc)
	const custom = (await panel('POST', '/looks', { name: 'Blueprint Logo Tee', kind: 'custom', baseDesc: fancy.desc })).body
	const cg = custom.made
	assert.equal((await panel.upload('/looks/' + cg + '/textures/base', Buffer.from('nope'), 'application/octet-stream')).status, 400)
	assert.equal((await panel.upload('/looks/' + cg + '/textures/shiny', PNG, 'image/png')).status, 400)
	assert.equal((await panel.upload('/looks/' + cg + '/textures/base', PNG, 'image/png')).status, 200)
	assert.equal((await panel.upload('/looks/' + cg + '/textures/decal', PNG, 'image/png')).status, 200)
	assert.equal((await panel('PATCH', '/looks/' + cg, { decal: [1, 2, 3] })).status, 400)
	assert.equal((await panel('PATCH', '/looks/' + cg, { decal: [1.2, 1.2, -0.1, -0.12], glow: 2 })).status, 200)
	listed = (await feed()).find((l) => l.Guid === cg)
	assert.equal(listed.BaseGuid, fancy.desc.slice(fancy.desc.indexOf(',') + 1))
	assert.equal(listed.LoadGuid, listed.BaseGuid)
	assert.deepEqual(Object.keys(listed.Textures).sort(), ['_BaseMap', '_DecalTex'])
	assert.deepEqual(listed.Decal, [1.2, 1.2, -0.1, -0.12])
	assert.equal(listed.Glow, 2)
	assert.deepEqual(Buffer.from(await (await fetch(listed.Textures._BaseMap)).arrayBuffer()), PNG)
	assert.equal((await fetch(game + '/blueprint/looks/v1/' + cg + '/spec')).status, 404)
	assert.equal((await fetch(game + '/blueprint/looks/v1/..%2F..%2Fconfig.json/base')).status, 404)

	// it is in the avatar item catalogue: gift it from the panel, and the game is told the player can wear it
	const p = await player('76561190000000311')
	const found = (await panel('GET', '/catalog?kind=avatar&q=' + encodeURIComponent('Blueprint Tee'))).body
	assert.ok(JSON.stringify(found).includes(TEE + ',' + guid))
	const gift = await panel('POST', '/players/' + p.id + '/gift', { kind: 'avatar', key: TEE + ',' + guid, message: 'a tee' })
	assert.equal(gift.status, 200, JSON.stringify(gift.body))

	// renamed, switched off (gone from the patch's list and the catalogue), deleted
	assert.equal((await panel('PATCH', '/looks/' + guid, { name: 'Blueprint Tee 2' })).status, 200)
	assert.equal((await feed()).find((l) => l.Guid === guid).Name, 'Blueprint Tee 2')
	await panel('PATCH', '/looks/' + guid, { enabled: false })
	assert.equal((await feed()).some((l) => l.Guid === guid), false)
	assert.equal((await panel('DELETE', '/looks/' + cg + '/textures/decal')).status, 200)
	assert.equal((await panel('DELETE', '/looks/' + cg)).status, 200)
	assert.equal((await panel('DELETE', '/looks/' + cg)).status, 404)
	assert.deepEqual(await feed(), [])
})
