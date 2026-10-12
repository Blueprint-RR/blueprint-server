// A room's own economy: currencies its owner mints and awards, offers that sell them for tokens,
// consumables, and room keys bought with tokens or with the room's currency.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer } from './harness.js'

const { player } = useServer('roomecon')

const form = (fields) => new URLSearchParams(fields).toString()
const post = async (p, path, fields) => (await p.call('POST', '/svc/econ' + path, form(fields), FORM)).json()
const get = async (p, path) => (await p.call('GET', '/svc/econ' + path)).json()
const tokens = async (p) => (await get(p, '/api/storefronts/v4/balance/2'))[0].Balance

let owner, visitor, roomId, currency

test('a room owner mints a currency; nobody else can, and anyone can list it', async () => {
	owner = await player('76561190000000961')
	visitor = await player('76561190000000962')
	roomId = (await (await owner.call('POST', '/svc/match/matchmake/none', 'CorrelationId=x', FORM)).json()).roomInstance.roomId

	assert.equal((await visitor.call('POST', '/svc/econ/api/roomcurrencies/v1/createCurrency', form({ RoomId: roomId, Name: 'Coins' }), FORM)).status, 403)
	assert.equal((await post(owner, '/api/roomcurrencies/v1/createCurrency', { RoomId: roomId, Name: ' ' })).Success, false)
	const made = await post(owner, '/api/roomcurrencies/v1/createCurrency', { RoomId: roomId, Name: 'Coins', Description: 'shiny', Limit: 50, Shape: 0, Color: 19 })
	assert.equal(made.Success, true)
	currency = made.Value
	assert.deepEqual([currency.CurrencyType, currency.Limit, currency.Color, currency.ImageName], [300, 50, 19, null])
	assert.deepEqual((await get(visitor, `/api/roomcurrencies/v1/currencies?roomId=${roomId}`)).map((c) => c.CurrencyId), [currency.CurrencyId])

	const edited = await post(owner, '/api/roomcurrencies/v1/updateCurrency', { CurrencyId: currency.CurrencyId, Name: 'Gold' })
	assert.deepEqual([edited.Value.Name, edited.Value.Description], ['Gold', 'shiny']) // untouched fields stay
})

test('awards move a balance, never below zero, and only the owner may award', async () => {
	const award = (p, list) => p.call('POST', '/svc/econ/api/roomcurrencies/v1/awardCurrency/bulk', list)
	const [given] = await (await award(owner, [{ CurrencyId: currency.CurrencyId, RecipientId: visitor.id, Amount: 30 }])).json()
	assert.deepEqual([given.Success, given.Response.Balance, given.Response.AmountAwarded], [true, 30, 30])
	const [taken] = await (await award(owner, [{ CurrencyId: currency.CurrencyId, RecipientId: visitor.id, Amount: -100 }])).json()
	assert.deepEqual([taken.Response.Balance, taken.Response.AmountAwarded], [0, -30])
	const [refused] = await (await award(visitor, [{ CurrencyId: currency.CurrencyId, RecipientId: visitor.id, Amount: 5 }])).json()
	assert.equal(refused.Error, 'Not permitted')
})

test('an offer sells the currency for tokens, paid to the room\'s creator', async () => {
	const offer = (await post(owner, '/api/roomcurrencies/v1/createPurchaseOffer', { CurrencyId: currency.CurrencyId, Name: 'pile', Amount: 40, Price: 100 })).Value
	const batch = await get(visitor, `/api/roomcurrencies/v1/getPurchaseOffersBatch?ids=${currency.CurrencyId},nope`)
	assert.deepEqual(batch.map((g) => g.PurchaseOffers.map((o) => o.CurrencyPurchaseOfferId)), [[offer.CurrencyPurchaseOfferId]])

	const before = { visitor: await tokens(visitor), owner: await tokens(owner) }
	assert.equal((await post(visitor, '/api/roomCurrencies/v2/purchase', { PurchaseOfferId: offer.CurrencyPurchaseOfferId, RequestedAmount: 40, RequestedPrice: 1 })).Success, false)
	const bought = await post(visitor, '/api/roomCurrencies/v2/purchase', { PurchaseOfferId: offer.CurrencyPurchaseOfferId.toUpperCase(), RequestedAmount: 40, RequestedPrice: 100 })
	assert.equal(bought.Value.CurrencyBalanceResponse.Balance, 40)
	assert.equal(bought.Value.TokenBalanceResponse.Balance, before.visitor - 100)
	assert.equal(await tokens(owner), before.owner + 100)
	// what the visitor holds shows in the room's balances, not only in the purchase answer
	const [held] = await get(visitor, `/api/roomcurrencies/v1/getAllBalances?roomId=${roomId}`)
	assert.deepEqual([held.AccountId, held.CurrencyId, held.Balance], [visitor.id, currency.CurrencyId, 40])
	assert.deepEqual((await get(visitor, '/api/roomcurrencies/v1/getAllBalances')).map((b) => b.Balance), [40])

	assert.equal((await post(owner, '/api/roomcurrencies/v1/deletePurchaseOffer', { PurchaseOfferId: offer.CurrencyPurchaseOfferId })).Success, true)
	assert.deepEqual((await get(visitor, `/api/roomcurrencies/v1/getPurchaseOffersBatch?ids=${currency.CurrencyId}`))[0].PurchaseOffers, [])
})

test('a room lists consumables, and players are given them', async () => {
	const put = (p, body) => p.call('PUT', '/svc/econ/api/roomconsumables/v1/roomConsumable', body)
	assert.equal((await put(visitor, { RoomId: roomId, Name: 'Potion' })).status, 403)
	const made = (await (await put(owner, { RoomId: roomId, Name: 'Potion', PriceAndCurrency: { Price: 5, CurrencyId: currency.CurrencyId } })).json()).Value
	assert.deepEqual([made.Price, made.PurchaseCurrencyId], [5, currency.CurrencyId])
	const renamed = (await (await put(owner, { RoomConsumableId: made.RoomConsumableId, Name: 'Elixir' })).json()).Value
	assert.equal(renamed.RoomConsumableId, made.RoomConsumableId)
	assert.deepEqual((await get(visitor, `/api/roomconsumables/v1/roomConsumable/room/${roomId}`)).map((c) => c.Name), ['Elixir'])

	const given = await (await visitor.call('POST', '/svc/econ/api/roomconsumables/v1/roomConsumable/awardBulk', { Requests: { [made.RoomConsumableId]: { Quantity: 2 }, nope: { Quantity: 1 } } })).json()
	assert.deepEqual(given.map((g) => g.Success), [true, false])
	assert.equal(given[0].Response.Quantity, 2)
	const mine = await get(visitor, `/api/roomconsumables/v1/roomConsumable/room/${roomId}/me`)
	assert.deepEqual(mine.map((c) => [c.ConsumableId, c.Quantity]), [[made.RoomConsumableId, 2]])
	assert.deepEqual(await get(owner, `/api/roomconsumables/v1/roomConsumable/room/${roomId}/me`), [])
})

test('room keys: tokens or room currency, once each, owners pay nothing', async () => {
	const tokenKey = (await post(owner, '/api/roomkeys/v1/create', { Type: 'Key', RoomId: roomId, Name: 'VIP', Price: 50 })).RoomKey
	assert.equal((await post(owner, '/api/roomkeys/v1/create', { RoomId: roomId, Name: 'Gold', Price: 5000 })).Status, 1) // over the token cap
	assert.deepEqual((await get(visitor, `/api/roomkeys/v1/room?roomId=${roomId}`)).map((k) => k.Name), ['VIP'])

	const before = { visitor: await tokens(visitor), owner: await tokens(owner) }
	const buy = (p, price) => get(p, `/api/storefronts/v1/buyRoomKey?RoomKeyId=${tokenKey.RoomKeyId}&RequestedPrice=${price}`)
	assert.equal((await buy(visitor, 1)).BalanceUpdateResponse.BalanceUpdates[0].UpdateResponse, 6)
	const bought = await buy(visitor, 50)
	assert.equal(bought.RoomKeyResponse.Status, 0)
	assert.equal(bought.BalanceUpdateResponse.Balance, before.visitor - 50)
	assert.equal(await tokens(owner), before.owner + 50)
	assert.equal((await buy(visitor, 50)).BalanceUpdateResponse.BalanceUpdates[0].UpdateResponse, 3) // already held
	assert.equal((await buy(owner, 50)).RoomKeyResponse.Status, 0)
	assert.equal(await tokens(owner), before.owner + 50) // the owner's own key was free

	// Price the second key in the room's currency.
	const coinKey = (await post(owner, '/api/roomkeys/v1/create', { RoomId: roomId, Name: 'Coin door', Price: 0 })).RoomKey
	const edited = await (await owner.call('PUT', '/svc/econ/api/roomkeys/v1/updateAll', form({ RoomKeyId: coinKey.RoomKeyId, Price: 25, PurchaseCurrencyId: currency.CurrencyId }), FORM)).json()
	assert.deepEqual([edited.RoomKey.Price, edited.RoomKey.PurchaseCurrencyId], [25, currency.CurrencyId])
	const pay = (price) => post(visitor, '/api/storefronts/v1/PurchaseRoomKeyWithCurrency', { RoomKeyId: coinKey.RoomKeyId, RequestedPrice: price, RequestedPurchaseCurrencyId: currency.CurrencyId })
	assert.equal((await pay(10)).RoomKeyResponse.Status, 1)
	const paid = await pay(25)
	assert.deepEqual([paid.RoomKeyResponse.Status, paid.Balance.Balance], [0, 15]) // 40 bought earlier
	assert.deepEqual((await get(visitor, '/api/roomkeys/v1/mine')).map((k) => k.Name), ['VIP', 'Coin door'])

	const owns = await (await owner.call('POST', '/svc/econ/api/roomkeys/v1/owns/bulk', [{ AccountId: visitor.id, RoomKeyId: coinKey.RoomKeyId }, { AccountId: owner.id, RoomKeyId: coinKey.RoomKeyId }])).json()
	assert.deepEqual(owns.map((o) => o.DoesPlayerOwnRoomKey), [true, false])
	const awarded = await (await owner.call('POST', '/svc/econ/api/roomkeys/v1/awardbulk', [{ RoomKeyId: coinKey.RoomKeyId, AccountId: owner.id }, { RoomKeyId: 999 }])).json()
	assert.deepEqual(awarded.map((a) => a.Success), [true, false])
})
