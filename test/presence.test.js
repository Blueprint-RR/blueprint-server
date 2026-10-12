// Presence as friends see it, and the one connection that must never get it: the player's own. The game
// subscribes to its friends on the hub, so an update about you that is meant for a friend reaches you too
// unless the server holds it back, and a private room hidden from friends then reads as "in no room".
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer, wait } from './harness.js'

const { player, panelOwner } = useServer('presence')

test('going to a private instance never sends you your own hidden presence', async () => {
	const me = await player('76561190000000971')
	const friend = await player('76561190000000972')
	await me.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + friend.id)
	await friend.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + me.id)
	me.hub('SubscribeToPlayers', [[friend.id]])
	friend.hub('SubscribeToPlayers', [[me.id]])
	await wait()

	const rec = await (await me.call('GET', '/svc/rooms/rooms?name=RecCenter')).json()
	me.notes.length = 0
	friend.notes.length = 0
	const alone = (await (await me.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=2', 'application/x-www-form-urlencoded')).json()).roomInstance
	assert.equal(alone.isPrivate, true)
	await wait()

	const aboutMe = (notes) => notes.filter((n) => n.Id === 'PresenceUpdate' && n.Msg.playerId === me.id)
	assert.deepEqual(aboutMe(me.notes), [], 'my own game hears nothing that says I am in no room')
	const seen = aboutMe(friend.notes)
	assert.equal(seen.length, 1)
	assert.equal(seen[0].Msg.roomInstance ?? null, null) // (nulls are dropped) the friend sees me online, the private room hidden
	assert.equal(seen[0].Msg.isOnline, true)
})

test('the instance browser lists live public instances, and a private one only to whoever is in it', async () => {
	const a = await player('76561190000000973')
	const b = await player('76561190000000974')
	const rec = await (await a.call('GET', '/svc/rooms/rooms?name=RecCenter')).json()
	const shared = (await (await a.call('POST', '/svc/match/matchmake/room/' + rec.RoomId)).json()).roomInstance
	const list = async (p) => (await (await p.call('GET', `/svc/match/room/${rec.RoomId}/instances`)).json()).map((i) => i.RoomInstanceId)
	assert.ok((await list(b)).includes(shared.roomInstanceId))
	const alone = (await (await b.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=2', 'application/x-www-form-urlencoded')).json()).roomInstance
	assert.ok((await list(b)).includes(alone.roomInstanceId))
	assert.ok(!(await list(a)).includes(alone.roomInstanceId))
	const row = (await (await a.call('GET', `/svc/match/room/${rec.RoomId}/instances`)).json()).find((i) => i.RoomInstanceId === shared.roomInstanceId)
	assert.deepEqual(Object.keys(row).sort(), ['CreatedAt', 'IsFull', 'PlayerIds', 'RoomId', 'RoomInstanceId', 'SubRoomId'])
	assert.deepEqual(row.PlayerIds, [a.id])
})

test("a player's own notifications never reach friends who follow them", async () => {
	const a = await player('76561190000000975')
	const b = await player('76561190000000976')
	const c = await player('76561190000000977')
	c.hub('SubscribeToPlayers', [[a.id]]) // c follows a, the way the game follows friends
	await wait()
	c.notes.length = 0
	await b.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + a.id)
	await wait()
	assert.ok(a.notes.some((n) => n.Id === '1'), 'a hears about the request')
	assert.ok(!c.notes.some((n) => n.Id === '1' || n.Id === '2'), "c doesn't get a's friend request")
})

test("gift boxes, purchases and kicks reach only the player they are for, never friends following them", async () => {
	const panel = await panelOwner()
	const a = await player('76561190000000978')
	const friend = await player('76561190000000979')
	friend.hub('SubscribeToPlayers', [[a.id]]) // the game follows its friends like this
	a.hub('SubscribeToPlayers', [[friend.id]])
	await wait()
	a.notes.length = 0
	friend.notes.length = 0

	// a panel gift to a alone
	const gift = await panel('POST', `/players/${a.id}/gift`, { kind: 'tokens', amount: 50 })
	assert.equal(gift.status, 200)
	// a buys something
	const sf = await (await a.call('GET', '/svc/econ/api/storefronts/v3/giftdropstore/3')).json()
	const item = sf.StoreItems.find((i) => i.Prices.some((p) => p.CurrencyType === 2 && p.Price > 0))
	const price = item.Prices.find((p) => p.CurrencyType === 2).Price
	const bought = await (await a.call('POST', '/svc/econ/api/storefronts/v2/buyItem', { StorefrontType: 3, PurchasableItemId: item.PurchasableItemId, CurrencyType: 2, RequestedPrice: price })).json()
	assert.equal(bought.BalanceUpdates[0].UpdateResponse, 0)
	await wait()

	assert.ok(a.notes.some((n) => n.Id === '31'), 'a sees the gift box')
	assert.ok(a.notes.some((n) => n.Id === '62'), 'a sees the purchase')
	const personal = ['31', '61', '62', '70', '22', '2']
	assert.deepEqual(friend.notes.filter((n) => personal.includes(n.Id)), [], "the friend gets none of a's boxes, balances or purchases")
})
