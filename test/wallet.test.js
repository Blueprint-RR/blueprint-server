// The economy's foundation: token balances (and setting them from the panel), saved outfits, wishlists,
// gifts, consumables, equipment and influencer support.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { player, panelOwner } = useServer('wallet')

const get = async (p, path) => (await p.call('GET', path)).json()
const body = (fields) => new URLSearchParams(fields).toString()

let a, b, panel

test('a new player starts with the starting tokens, on either service, and the panel can set them live', async () => {
	a = await player('76561190000000901')
	b = await player('76561190000000902')
	panel = await panelOwner()
	assert.deepEqual(await get(a, '/svc/econ/api/storefronts/v4/balance/2'), [{ CurrencyType: 2, Platform: -2, Balance: 10000 }])
	assert.equal((await get(a, '/svc/api/api/storefronts/v4/balance/2'))[0].Balance, 10000)
	assert.equal((await get(a, '/svc/econ/api/storefronts/v4/balance/99'))[0].Balance, 0) // not a currency anyone holds

	assert.equal((await panel('GET', `/players/${a.id}`)).body.tokens, 10000)
	assert.equal((await panel('PATCH', `/players/${a.id}`, { tokens: -5 })).status, 400)
	const saved = await panel('PATCH', `/players/${a.id}`, { tokens: 500 })
	assert.ok(saved.body.changed.includes('tokens (500)'))
	await wait()
	assert.equal(a.notes.find((n) => n.Id === '61').Msg.Balance, 500)
	assert.equal((await get(a, '/svc/econ/api/storefronts/v4/balance/2'))[0].Balance, 500)
	// numbers typed with commas, up to the game's own 2,147,483,647
	assert.equal((await panel('PATCH', `/players/${a.id}`, { tokens: '2,147,483,647' })).status, 200)
	assert.equal((await panel('GET', `/players/${a.id}`)).body.tokens, 2147483647)
	assert.equal((await panel('PATCH', `/players/${a.id}`, { tokens: '2,147,483,648' })).status, 400)
	await panel('PATCH', `/players/${a.id}`, { tokens: 500 })
})

test('outfits save into slots and come back', async () => {
	assert.equal((await a.call('POST', '/svc/econ/api/avatar/v4/saved/set', { Name: 'no slot' })).status, 400)
	const outfit = { Slot: 2, OutfitSelections: 'x,,0', FaceFeatures: '{}', SkinColor: 's', HairColor: 'h' }
	assert.deepEqual(await (await a.call('POST', '/svc/econ/api/avatar/v4/saved/set', outfit)).json(), { Success: true, Slot: 2 })
	assert.deepEqual(await (await a.call('POST', '/svc/econ/api/avatar/v3/saved/set', { ...outfit, SkinColor: 't' })).json(), { ...outfit, SkinColor: 't' })
	assert.deepEqual(await get(a, '/svc/econ/api/avatar/v3/saved'), [{ ...outfit, SkinColor: 't' }])
	assert.deepEqual(await get(b, '/svc/econ/api/avatar/v3/saved'), [])
	assert.ok((await get(a, '/svc/econ/api/avatar/v4/items')).length > 50) // the defaults are always wearable
})

test('a wishlist holds store items and custom items once each, and friends can see who wants what', async () => {
	const add = (p, fields) => p.call('POST', '/svc/econ/api/itemWishlists/v1/wishlist/add', body(fields), FORM)
	assert.equal((await (await add(a, { purchasableItemId: 'abc' })).json()).Error, 'No item was specified.')
	const added = await (await add(a, { purchasableItemId: 123 })).json()
	assert.equal(added.Value.PurchasableItemId, 123)
	assert.equal((await (await add(a, { purchasableItemId: 123 })).json()).Value.WishlistItemId, added.Value.WishlistItemId) // not twice
	const guid = '0e72ba09-a21e-4a6a-b64e-733b9b074623'
	await add(a, { customAvatarItemId: guid.toUpperCase() })
	const mine = await get(a, '/svc/econ/api/itemWishlists/v1/wishlist/me')
	assert.deepEqual(mine.map((w) => w.CustomAvatarItemId ?? w.PurchasableItemId).sort(), [123, guid].sort())
	assert.equal((await get(b, `/svc/econ/api/itemWishlists/v1/wishlist/${a.id}`)).length, 2)

	const who = await (await b.call('POST', '/svc/econ/api/itemWishlists/v1/isonwishlist/bulk', body({ accountIds: `${a.id},${b.id}`, purchasableItemId: 123 }), FORM)).json()
	assert.deepEqual(who, [true, false])
	await a.call('POST', '/svc/econ/api/itemWishlists/v1/wishlist/remove', body({ purchasableItemId: 123 }), FORM)
	assert.equal((await get(a, '/svc/econ/api/itemWishlists/v1/wishlist/me')).length, 1)
})

test('gifts, consumables and equipment answer even when there are none, and nobody opens another player\'s gift', async () => {
	assert.deepEqual(await get(a, '/svc/econ/api/avatar/v2/gifts'), [])
	assert.deepEqual(await (await a.call('POST', '/svc/econ/api/avatar/v2/gifts/consume', 'Id=999', FORM)).json(), { error: '', success: true, value: null })
	assert.deepEqual(await get(a, '/svc/econ/api/consumables/v2/getUnlocked'), [])
	assert.deepEqual(await get(a, '/svc/api/api/consumables/v2/getUnlocked'), [])
	assert.deepEqual(await (await a.call('POST', '/svc/econ/api/consumables/v1/consume', { Id: 5, DeltaCount: 1 })).json(), { error: '', success: true, value: null })
	assert.deepEqual(await get(a, '/svc/econ/api/equipment/v2/getUnlocked'), [])
	assert.equal((await a.call('PUT', '/svc/econ/api/equipment/v1/update', [{ ModificationGuid: 'g', Favorited: true }])).status, 200)
	assert.equal((await a.call('PUT', '/svc/econ/api/equipment/v1/update', { not: 'a list' })).status, 400)
	assert.deepEqual(await get(a, '/svc/econ/econ/customAvatarItems/v1/owned'), { Results: [], TotalResults: 0 })
})

test('a player can support an influencer the panel has marked as one', async () => {
	const support = (p, id) => p.call('POST', '/svc/econ/api/influencerpartnerprogram/support', body({ influencerAccountId: id }), FORM)
	assert.equal((await support(a, b.id)).status, 400) // b isn't an influencer yet
	await panel('PATCH', `/players/${b.id}`, { isInfluencer: true }) // the panel's influencer / video partner switch
	assert.deepEqual((await get(a, '/svc/econ/api/influencerpartnerprogram/influencers')).InfluencerIds, [b.id])
	assert.equal((await support(a, a.id)).status, 400) // not yourself
	assert.equal((await support(a, b.id)).status, 200)
	assert.equal(await get(a, '/svc/econ/api/influencerpartnerprogram/myinfluencer'), b.id)
	assert.equal(await get(b, `/svc/econ/api/influencerpartnerprogram/influencer?accountId=${a.id}`), b.id)
	// the panel shows it from both sides
	assert.deepEqual((await panel('GET', `/players/${b.id}/stats`)).body.social.supporters.map((x) => x.id), [a.id])
	assert.equal((await panel('GET', `/players/${a.id}/stats`)).body.social.supports.id, b.id)
	assert.equal((await panel('GET', '/state')).body.players.find((x) => x.account === b.id).influencer, true)
	await a.call('POST', '/svc/econ/api/influencerpartnerprogram/remove', body({ influencerAccountId: b.id }), FORM)
	assert.equal(await get(a, '/svc/econ/api/influencerpartnerprogram/myinfluencer'), 0)
})

test('the panel sends gift boxes and switches devlocker on and off', async () => {
	const items = (await panel('GET', '/catalog?kind=avatar&q=helmet')).body
	assert.ok(items.length > 0)
	assert.equal((await panel('POST', `/players/${a.id}/gift`, { kind: 'avatar', key: 'not-an-item' })).status, 400)
	assert.equal((await panel('POST', `/players/${a.id}/gift`, { kind: 'avatar', key: items[0].key, message: 'from the panel', giftContext: 1300 })).status, 200)
	const before = await get(a, '/svc/econ/api/storefronts/v4/balance/2')
	await panel('POST', `/players/${a.id}/gift`, { kind: 'tokens', amount: 250 })
	const gifts = await get(a, '/svc/econ/api/avatar/v2/gifts')
	assert.ok(gifts.some((g) => g.Message === 'from the panel' && g.AvatarItemDesc === items[0].key && g.GiftContext === 1300))
	assert.ok(gifts.some((g) => g.Currency === 250 && g.GiftContext === 500)) // the store gift box by default
	assert.equal((await get(a, '/svc/econ/api/storefronts/v4/balance/2'))[0].Balance, before[0].Balance + 250)

	// XP in a gift box: added at once, levelling up, and the box says how much
	const progression = async () => (await get(a, `/svc/api/api/players/v2/progression/bulk?id=${a.id}`))[0]
	const start = await progression()
	assert.equal((await panel('POST', `/players/${a.id}/gift`, { kind: 'xp', amount: 0 })).status, 400)
	const xp = (await panel('POST', `/players/${a.id}/gift`, { kind: 'xp', amount: 5000 })).body
	assert.ok(xp.level > start.Level, 'levelled up')
	assert.ok((await progression()).Level > start.Level)
	assert.ok((await get(a, '/svc/econ/api/avatar/v2/gifts')).some((g) => g.Xp === 5000))
	assert.ok((await get(a, '/svc/econ/api/avatar/v4/items')).some((i) => i.avatarItemDesc === items[0].key))

	const count = async () => (await get(a, '/svc/econ/api/avatar/v4/items')).length
	const normal = await count()
	assert.ok((await panel('PATCH', `/players/${a.id}`, { devLocker: true })).body.changed.includes('devlocker on'))
	assert.equal((await panel('GET', `/players/${a.id}`)).body.devLocker, true)
	assert.ok(await count() > normal + 1000)
	// items no store sold, from the game's wardrobe, are there too (the Bishop shirt)
	assert.ok((await get(a, '/svc/econ/api/avatar/v4/items')).some((i) => (i.avatarItemDesc ?? i.AvatarItemDesc).startsWith('6930ce13-4be4-4ab9-9817-667bd261ffc3')))
	assert.ok((await get(a, '/svc/econ/api/equipment/v2/getUnlocked')).length > 200)
	// every consumable, 999 of each; using one doesn't run the stack down
	const stacks = await get(a, '/svc/econ/api/consumables/v2/getUnlocked')
	assert.ok(stacks.length > 200 && stacks.every((c) => c.Count >= 999))
	await a.call('POST', '/svc/econ/api/consumables/v1/consume', { Id: stacks[0].Ids.at(-1), DeltaCount: 1 })
	assert.ok((await get(a, '/svc/econ/api/consumables/v2/getUnlocked')).every((c) => c.Count >= 999))
	assert.deepEqual(await (await a.call('POST', '/svc/econ/api/avatar/v1/lockeditems/bulk', { AvatarItemDescriptions: [items[1]?.key ?? items[0].key] })).json(), [])
	await panel('PATCH', `/players/${a.id}`, { devLocker: false })
	assert.equal(await count(), normal)
	assert.ok((await get(a, '/svc/econ/api/consumables/v2/getUnlocked')).length < 10)
})

test("the Alpaca Shirt isn't one of the items everyone has", async () => {
	const defaults = await get(a, '/svc/econ/api/avatar/v1/defaultunlocked')
	assert.ok(defaults.length > 200)
	assert.ok(!defaults.some((i) => i.FriendlyName === 'Alpaca Shirt'))
})
