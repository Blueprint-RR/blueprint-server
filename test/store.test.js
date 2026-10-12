// The store: buying store items for yourself and as gifts, the shopping bag, custom avatar items (the
// creator is paid), inventions (the maker is paid) and query drops.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer, wait } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('store')

const get = async (p, path) => (await p.call('GET', path)).json()
const balance = async (p) => (await get(p, '/svc/econ/api/storefronts/v4/balance/2'))[0].Balance
const buy = (p, body) => p.call('POST', '/svc/econ/api/storefronts/v2/buyItem', body)
const bag = (p, body) => p.call('POST', '/svc/econ/api/items/bulkpurchase', body)

const HELMET = { StorefrontType: 2, PurchasableItemId: 2197, CurrencyType: 2, RequestedPrice: 4500 } // Gladiator Helmet, an avatar item
const HELMET_DESC = '594a69fb-9f76-4f83-b2aa-94f0e72e996c,,,'
const CONSUMABLE = { sf: 3, id: 568, price: 20, desc: 'frOMH6WxDEG1fBqC4_83vg' } // Film (Black & White)
const QUERY = { StorefrontType: 2, PurchasableItemId: 539, CurrencyType: 2, RequestedPrice: 800 } // rolls a rarity-30 item

let a, b

test('buying a store item takes the tokens, gives the item and leaves a gift box', async () => {
	a = await player('76561190000000951')
	b = await player('76561190000000952')
	assert.equal((await buy(a, { ...HELMET, RequestedPrice: 1 })).status, 409) // price mismatch
	assert.equal((await buy(a, { ...HELMET, CurrencyType: 1 })).status, 400) // not sold for that currency
	assert.equal((await buy(a, { ...HELMET, PurchasableItemId: 1 })).status, 404)
	const bought = await (await buy(a, HELMET)).json()
	assert.equal(bought.Balance, -4500)
	assert.equal(bought.BalanceUpdates[0].Data[0].AvatarItemDesc, HELMET_DESC)
	assert.equal(await balance(a), 5500)
	assert.ok((await get(a, '/svc/econ/api/avatar/v4/items')).some((i) => i.avatarItemDesc === HELMET_DESC))
	assert.equal((await get(a, '/svc/econ/api/avatar/v2/gifts')).length, 1)
})

test('a gift goes to the receiver, says who sent it unless anonymous, and the buyer pays', async () => {
	await buy(a, { ...HELMET, Gift: { ToPlayerId: b.id, Message: 'for you' } })
	await wait()
	assert.equal(await balance(a), 1000)
	assert.equal(await balance(b), 10000)
	const [box] = await get(b, '/svc/econ/api/avatar/v2/gifts')
	assert.deepEqual([box.FromPlayerId, box.Message, box.AvatarItemDesc], [a.id, 'for you', HELMET_DESC])
	assert.ok(b.notes.some((n) => n.Msg?.Id === box.Id))
	assert.equal((await buy(a, { ...HELMET, Gift: { ToPlayerId: 999999 } })).status, 404)
	const broke = await (await buy(a, HELMET)).json() // 1000 left: can't afford it
	assert.deepEqual([broke.BalanceUpdates[0].UpdateResponse, broke.Balance], [2, 0])
	assert.equal(await balance(a), 1000)

	const anon = await (await buy(b, { StorefrontType: CONSUMABLE.sf, PurchasableItemId: CONSUMABLE.id, CurrencyType: 2, RequestedPrice: CONSUMABLE.price, Gift: { ToPlayerId: a.id, Anonymous: true } })).json()
	assert.equal(anon.BalanceUpdates[0].Data[0].FromPlayerId, 1) // from Coach
})

test('the bag buys what it can when partial success is allowed, and nothing otherwise', async () => {
	const lines = [
		{ ItemPurchaseMethodId: { Type: 0, NumberId: CONSUMABLE.id }, RequestedPrice: CONSUMABLE.price, DuplicateItemCount: 3 },
		{ ItemPurchaseMethodId: { Type: 0, NumberId: 424242 }, RequestedPrice: 1 },
		{ ItemPurchaseMethodId: { Type: 0, NumberId: CONSUMABLE.id }, RequestedPrice: 5 },
	]
	const all = await (await bag(a, { StorefrontType: CONSUMABLE.sf, CurrencyType: 2, PurchaseItemRequests: lines })).json()
	assert.equal(all.Success, false)
	assert.equal(await balance(a), 1000)

	const some = await (await bag(a, { StorefrontType: CONSUMABLE.sf, CurrencyType: 2, AllowPartialSuccess: true, PurchaseItemRequests: lines })).json()
	assert.equal(some.Success, true)
	assert.deepEqual(some.Value.BalanceUpdates.map((u) => u.UpdateResponse), [0, 4, 6])
	assert.equal(some.Value.Balance, 1000 - 3 * CONSUMABLE.price)
	const owned = (await get(a, '/svc/econ/api/consumables/v2/getUnlocked')).find((c) => c.ConsumableItemDesc === CONSUMABLE.desc)
	assert.ok(owned.Count >= 3)
	assert.equal((await bag(a, { StorefrontType: 3, CurrencyType: 2, PurchaseItemRequests: [] })).status, 400)
})

test('a custom avatar item pays its creator, can\'t be bought twice or by its creator', async () => {
	const form = new FormData()
	form.append('metadata', JSON.stringify({ Name: 'Shirt', BaseAvatarItemId: 1, BaseAvatarItemColor: 'red', Price: 100, Accessibility: 1 }))
	form.append('thumbnailImage', new Blob([Buffer.from('png')]), 'thumb.png')
	form.append('design', new Blob([Buffer.from('png')]), 'design.png')
	const made = await (await fetch(GAME + '/svc/api/api/customAvatarItems/v1', { method: 'POST', headers: { authorization: 'Bearer ' + b.token }, body: form })).json()
	const guid = (made.Value ?? made).CustomAvatarItemId
	assert.ok(guid)
	const line = { ItemPurchaseMethodId: { Type: 1, Guid: guid }, RequestedPrice: 100 }
	const before = { a: await balance(a), b: await balance(b) }
	const own = await (await bag(b, { StorefrontType: 3, CurrencyType: 2, PurchaseItemRequests: [line] })).json()
	assert.equal(own.Success, false)
	const sold = await (await bag(a, { StorefrontType: 3, CurrencyType: 2, PurchaseItemRequests: [line] })).json()
	assert.equal(sold.Success, true)
	assert.equal(sold.Value.BalanceUpdates[0].Data.CustomAvatarItem.CustomAvatarItemId, guid)
	assert.equal(await balance(a), before.a - 100)
	assert.equal(await balance(b), before.b + 100)
	assert.equal((await (await bag(a, { StorefrontType: 3, CurrencyType: 2, PurchaseItemRequests: [line] })).json()).Success, false) // already owned
})

test('an invention purchase pays its maker once', async () => {
	const upload = new FormData()
	upload.append('FileType', '5')
	upload.append('file', new Blob([Buffer.from('inv')]), 'x.inv')
	const filename = (await (await fetch(GAME + '/svc/storage/upload', { method: 'POST', headers: { authorization: 'Bearer ' + b.token }, body: upload })).json()).filename
	const saved = await (await b.call('POST', '/svc/api/api/inventions/v6/save', { inventionDataFilename: filename, name: 'Seesaw' })).json()
	const id = saved.Invention.InventionId
	const v3 = (body) => a.call('POST', '/svc/econ/api/storefronts/v3/buyInvention', body)
	assert.equal((await v3({ InventionId: id, RequestedPrice: 0 })).status, 403) // not published yet
	await b.call('POST', '/svc/api/api/inventions/v4/publish', { InventionId: id, Accessibility: 1, Price: 40 })
	assert.equal((await v3({ InventionId: id, RequestedPrice: 10 })).status, 409)
	const before = { a: await balance(a), b: await balance(b) }
	const done = await (await v3({ InventionId: id, RequestedPrice: 40 })).json()
	assert.equal(done.InventionResponse.Success, true)
	assert.equal(done.BalanceUpdateResponse.Balance, before.a - 40)
	assert.equal(await balance(b), before.b + 40)
	assert.equal((await v3({ InventionId: id, RequestedPrice: 40 })).status, 409) // already owned
	assert.equal((await b.call('GET', `/svc/econ/api/storefronts/v2/buyInvention?inventionId=${id}&requestedPrice=40`)).status, 400) // own invention
})

test('a query drop rolls a real item of its rarity', async () => {
	const rolled = await (await buy(b, QUERY)).json()
	const drop = rolled.BalanceUpdates[0].Data[0]
	assert.equal(drop.GiftRarity, 30)
	assert.ok(drop.AvatarItemDesc || drop.EquipmentModificationGuid)
})

test('a Rec Room Plus player may pay the discounted price their game shows; nobody else may', async () => {
	const panel = await panelOwner()
	const plus = await player('76561190000000953')
	const regular = await player('76561190000000954')
	assert.equal((await panel('PATCH', `/players/${plus.id}`, { hasPlus: true })).status, 200)
	const pizza = { StorefrontType: 3, PurchasableItemId: 574, CurrencyType: 2 } // Supreme Pizza: 95, or 85 with Plus
	assert.equal((await buy(regular, { ...pizza, RequestedPrice: 85 })).status, 409)
	const before = await balance(plus)
	const paid = await (await buy(plus, { ...pizza, RequestedPrice: 85 })).json()
	assert.equal(paid.BalanceUpdates[0].UpdateResponse, 0)
	assert.equal(await balance(plus), before - 85)
	assert.equal((await buy(plus, { ...pizza, RequestedPrice: 50 })).status, 409) // more than any Plus discount
})

test("a gift someone already owns (or has with the dev locker) is refused before anyone pays", async () => {
	const panel = await panelOwner()
	const giver = await player('76561190000000955')
	const locker = await player('76561190000000956')
	await panel('PATCH', `/players/${locker.id}`, { devLocker: true })
	const before = await balance(giver)
	const refused = await (await buy(giver, { ...HELMET, Gift: { ToPlayerId: locker.id } })).json()
	assert.equal(refused.BalanceUpdates[0].UpdateResponse, 3) // AlreadyOwned
	assert.equal(await balance(giver), before)
	assert.equal((await get(locker, '/svc/econ/api/avatar/v2/gifts')).length, 0)
	// b got the helmet as a gift earlier: giving it again is refused too, in the bag as well
	const line = { ItemPurchaseMethodId: { Type: 0, NumberId: HELMET.PurchasableItemId }, RequestedPrice: HELMET.RequestedPrice, Gift: { ToPlayerId: b.id } }
	const bagged = await (await bag(giver, { StorefrontType: 2, CurrencyType: 2, AllowPartialSuccess: true, PurchaseItemRequests: [line] })).json()
	assert.equal(bagged.Success, false)
	assert.equal(await balance(giver), before)
	// consumables can always be given again
	const food = await (await buy(giver, { StorefrontType: CONSUMABLE.sf, PurchasableItemId: CONSUMABLE.id, CurrencyType: 2, RequestedPrice: CONSUMABLE.price, Gift: { ToPlayerId: locker.id } })).json()
	assert.equal(food.BalanceUpdates[0].UpdateResponse, 0)
})

test('purchases and gifts land in the audit log, searchable by item and by player', async () => {
	const panel = await panelOwner()
	const buyer = await player('76561190000000957')
	const friend = await player('76561190000000958')
	await buy(buyer, { StorefrontType: CONSUMABLE.sf, PurchasableItemId: CONSUMABLE.id, CurrencyType: 2, RequestedPrice: CONSUMABLE.price, Gift: { ToPlayerId: friend.id } })
	const found = (await panel('GET', '/audit?q=' + encodeURIComponent('Film (Black'))).body
	const entry = found.find((a) => a.kind === 'economy' && a.accountId === buyer.id)
	assert.ok(entry, 'the purchase is in the log')
	assert.match(entry.text, /bought Film \(Black & White\) for 20 tokens as a gift for @/)
	assert.equal(entry.data.to, friend.id)
	// the receiver's own entries include gifts bought for them
	assert.ok((await panel('GET', `/audit?account=${friend.id}`)).body.some((a) => a.id === entry.id))
	// a panel change says which panel login made it, and from where
	await panel('PATCH', `/players/${buyer.id}`, { level: 7 })
	const change = (await panel('GET', `/audit?kind=admin&account=${buyer.id}`)).body[0]
	assert.match(change.text, /level 1 → 7/)
	assert.deepEqual([change.data.panelLogin, change.data.panelIp], ['owner', '127.0.0.1'])
})

test('a custom shirt put on sale shows how to buy it, and anyone (Plus too) can buy it', async () => {
	const panel = await panelOwner()
	const maker = await player('76561190000000959')
	const fan = await player('76561190000000960')
	const form = new FormData()
	form.append('metadata', JSON.stringify({ Name: 'Sale Shirt', BaseAvatarItemId: 1, BaseAvatarItemColor: 'red' }))
	form.append('thumbnailImage', new Blob([Buffer.from('png')]), 'thumb.png')
	form.append('design', new Blob([Buffer.from('png')]), 'design.png')
	const id = (await (await maker.call('POST', '/svc/api/api/customAvatarItems/v1', form, null)).json()).Value.CustomAvatarItemId
	// private: no way to buy it
	assert.equal((await get(maker, `/svc/api/api/customAvatarItems/v2/fromCreator/${maker.id}`)).Results[0].PurchaseInfo, null)
	await maker.call('PUT', `/svc/api/api/customAvatarItems/v1/${id}`, { Name: null, Description: null, Price: 200, Accessibility: 1 })
	const [listed] = await get(fan, '/svc/api/api/customAvatarItems/v1/search?searchQuery=sale%20shirt&includePurchaseInfos=true')
	assert.deepEqual([listed.PurchaseInfo.PurchaseMethodId.Guid, listed.PurchaseInfo.Prices[0].Price], [id, 200])

	await panel('PATCH', `/players/${fan.id}`, { hasPlus: true })
	const before = { fan: await balance(fan), maker: await balance(maker) }
	const line = { ItemPurchaseMethodId: { Type: 1, NumberId: 0, Guid: id }, RequestedPrice: 180, DuplicateItemCount: 0, CouponConsumablePlayerMappingId: 0 } // unset fields as zeros
	const bought = await (await bag(fan, { CurrencyType: 2, PurchaseItemRequests: [line] })).json() // no storefront: it's not in one
	assert.equal(bought.Success, true)
	assert.equal(await balance(fan), before.fan - 180)
	assert.equal(await balance(maker), before.maker + 180) // the maker gets what was paid
	assert.ok((await get(fan, '/svc/econ/econ/customAvatarItems/v1/owned')).Results.some((i) => i.CustomAvatarItemId === id))
})
