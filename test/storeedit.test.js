// Editing the store from the panel: prices, featured items, new items and removals reach the game's
// storefront, buying uses the new price, and a reset puts the original back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { player, panelOwner } = useServer('storeedit')

test('the panel edits a storefront and the game sees it', async () => {
	const me = await player('76561190000000951')
	const panel = await panelOwner()
	const listed = (await panel('GET', '/store')).body
	assert.ok(listed.storefronts.some((f) => f.type === 3 && f.name === 'Main store' && !f.edited))
	const front = (await panel('GET', '/store/3')).body
	const first = front.items.find((i) => i.kind === 'consumable')

	// a new price, featured, in the game's storefront and at the till
	const saved = await panel('PATCH', `/store/3/items/${first.id}`, { price: 7, currencyType: 2, featured: true })
	assert.deepEqual([saved.status, saved.body.prices, saved.body.featured], [200, [{ currencyType: 2, price: 7 }], true])
	const game = async () => (await (await me.call('GET', '/svc/econ/api/storefronts/v3/giftdropstore/3')).json()).StoreItems
	const inGame = (await game()).find((i) => i.PurchasableItemId === first.id)
	assert.equal(inGame.Prices[0].Price, 7)
	assert.equal(inGame.IsFeatured, true)
	const buy = (price) => me.call('POST', '/svc/econ/api/storefronts/v2/buyItem', { StorefrontType: 3, PurchasableItemId: first.id, CurrencyType: 2, RequestedPrice: price })
	assert.equal((await buy(first.prices[0].price === 7 ? 8 : first.prices[0].price)).status, 409) // the old price no longer goes
	assert.equal((await buy(7)).status, 200)
	assert.equal((await panel('PATCH', `/store/3/items/${first.id}`, { price: -1 })).status, 400)

	// put a catalog item up for sale, then take it down
	const pick = (await panel('GET', '/catalog?kind=avatar&q=bishop')).body[0]
	const added = await panel('POST', '/store/3/items', { kind: 'avatar', key: pick.key, price: 1234, currencyType: 2 })
	assert.equal(added.status, 200)
	assert.ok(added.body.id > 900000)
	assert.equal((await panel('POST', '/store/3/items', { kind: 'avatar', key: pick.key, price: 1 })).status, 409)
	assert.equal((await game())[0].GiftDrop.AvatarItemDesc, pick.key)
	assert.equal((await panel('DELETE', `/store/3/items/${added.body.id}`)).status, 200)
	assert.ok(!(await game()).some((i) => i.PurchasableItemId === added.body.id))

	// item sets: the same name groups items under one set id; an empty name takes an item out
	const two = front.items.filter((i) => i.kind === 'consumable').slice(1, 3)
	for (const i of two) assert.equal((await panel('PATCH', `/store/3/items/${i.id}`, { set: 'Snack Pack' })).body.set, 'Snack Pack')
	const drops = (await game()).filter((i) => two.some((t) => t.id === i.PurchasableItemId)).map((i) => i.GiftDrop)
	assert.ok(drops[0].ItemSetId > 0)
	assert.equal(drops[0].ItemSetId, drops[1].ItemSetId)
	assert.equal(drops[0].ItemSetFriendlyName, 'Snack Pack')
	assert.equal((await panel('PATCH', `/store/3/items/${two[0].id}`, { set: '' })).body.set, '')

	// back to the original
	assert.equal((await panel('GET', '/store')).body.storefronts.find((f) => f.type === 3).edited, true)
	assert.equal((await panel('POST', '/store/3/reset')).status, 200)
	assert.equal((await game()).find((i) => i.PurchasableItemId === first.id).Prices[0].Price, first.prices[0].price)
})
