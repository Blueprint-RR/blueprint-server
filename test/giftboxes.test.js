// Custom gift box types: a new gift context number with its own wrap, made in the panel and listed for the patch.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game, player, panelOwner } = useServer('giftboxes')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test('a gift box type made in the panel reaches the patch and a gift can be sent in it', async () => {
	const panel = await panelOwner()
	const feed = async () => (await fetch(game + '/blueprint/giftboxes/v1')).json()
	assert.deepEqual(await feed(), [])

	assert.equal((await panel('POST', '/giftboxes', { name: '' })).status, 400)
	assert.equal((await panel('POST', '/giftboxes', { name: 'Blueprint box', shape: 'A shape the game has not got' })).status, 400)
	const made = await panel('POST', '/giftboxes', { name: 'Blueprint box', label: 'From the Blueprint team' })
	assert.equal(made.status, 200, JSON.stringify(made.body))
	const context = made.body.made
	assert.ok(context > 900000) // clear of every number the game itself uses
	assert.equal((await panel('POST', '/giftboxes', { name: 'Second box' })).body.made, context + 1)

	// its wrap: an image
	assert.equal((await panel.upload('/giftboxes/' + context + '/wrap', Buffer.from('nope'), 'application/octet-stream')).status, 400)
	assert.equal((await panel.upload('/giftboxes/' + context + '/wrap', PNG, 'image/png')).status, 200)

	const [listed] = await feed()
	assert.deepEqual({ Context: listed.Context, Name: listed.Name, Label: listed.Label, Shape: listed.Shape }, { Context: context, Name: 'Blueprint box', Label: 'From the Blueprint team', Shape: '' })
	assert.ok(listed.Wrap.startsWith(game + '/blueprint/giftboxes/v1/' + context + '/wrap?v='))
	assert.deepEqual(Buffer.from(await (await fetch(listed.Wrap)).arrayBuffer()), PNG)
	assert.equal((await fetch(game + '/blueprint/giftboxes/v1/..%2Fconfig.json/wrap')).status, 404)

	// the panel's gift forms offer it, and a gift sent in it carries its number to the game
	const state = (await panel('GET', '/state')).body
	assert.ok(state.giftBoxes.some((b) => b.context === context && b.name === 'Blueprint box'))
	const p = await player('76561190000000321')
	const gift = await panel('POST', '/players/' + p.id + '/gift', { kind: 'tokens', amount: 5, message: 'in a Blueprint box', giftContext: context })
	assert.equal(gift.status, 200, JSON.stringify(gift.body))
	const gifts = await (await p.call('GET', '/svc/econ/api/avatar/v2/gifts')).json()
	assert.ok(gifts.some((g) => g.GiftContext === context && g.Currency === 5), 'the gift the game is handed has the custom number')

	// a chest shape, switched off, deleted
	assert.equal((await panel('PATCH', '/giftboxes/' + context, { shape: 'Pirate Quest', label: 'Yarr' })).status, 200)
	assert.equal((await feed())[0].Shape, 'Pirate Quest')
	await panel('PATCH', '/giftboxes/' + context, { enabled: false })
	assert.equal((await feed()).some((b) => b.Context === context), false)
	assert.equal((await panel('DELETE', '/giftboxes/' + context + '/wrap')).status, 200)
	assert.equal((await panel('DELETE', '/giftboxes/' + context)).status, 200)
	assert.equal((await panel('DELETE', '/giftboxes/' + context)).status, 404)
})
