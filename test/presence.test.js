// Presence as friends see it, and the one connection that must never get it: the player's own. The game
// subscribes to its friends on the hub, so an update about you that is meant for a friend reaches you too
// unless the server holds it back. A friend in a private room is shown as in a private room (the room marked private,
// nothing to join it with): sent as "in no room", friends' games kept showing the last room they knew of.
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
	const shown = seen[0].Msg.roomInstance
	assert.equal(shown.isPrivate, true, 'the friend sees me in a private room')
	assert.equal(shown.roomInstanceId, alone.roomInstanceId)
	assert.equal(shown.photonRoomId ?? '', '', 'and nothing that would let them into it')
	assert.equal(seen[0].Msg.isOnline, true)
	// the same from a presence lookup, and following me in is still refused
	const looked = (await (await friend.call('GET', '/svc/match/player?id=' + me.id)).json())[0].roomInstance
	assert.equal(looked.isPrivate, true)
	assert.equal(looked.photonRoomId, '')
	const follow = await (await friend.call('POST', '/svc/match/matchmake/player/' + me.id)).json()
	assert.notEqual(follow.errorCode, 0)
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

test('an invite from a private room reaches the friend, and taking it joins them there', async () => {
	const host = await player('76561190000000981')
	const guest = await player('76561190000000982')
	await host.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + guest.id)
	await guest.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + host.id)
	const rec = await (await host.call('GET', '/svc/rooms/rooms?name=RecCenter')).json()
	const room = (await (await host.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=2', 'application/x-www-form-urlencoded')).json()).roomInstance
	assert.equal(room.isPrivate, true)
	guest.notes.length = 0
	const sent = await host.call('POST', '/svc/match/invite', `playerId=${guest.id}&roomInstanceId=${room.roomInstanceId}`, 'application/x-www-form-urlencoded')
	assert.equal(sent.status, 200)
	const invite = await sent.json()
	await wait()
	const message = guest.notes.find((n) => n.Id === 'MessageReceived' || n.Id === 2 || n.Msg?.Type === 6)
	assert.ok(message, 'the guest is told: ' + JSON.stringify(guest.notes.map((n) => n.Id)))
	const joined = await (await guest.call('POST', '/svc/match/matchmake/invite/' + invite.RoomInviteId)).json()
	assert.equal(joined.ErrorCode, 0)
	assert.equal(joined.RoomInstance.RoomInstanceId, room.roomInstanceId)
})

test('a party invite in chat is taken up through matchmaking: joins the inviter and their party', async () => {
	const host = await player('76561190000000991')
	const guest = await player('76561190000000992')
	await host.call('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + guest.id)
	await guest.call('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + host.id)
	const rec = await (await host.call('GET', '/svc/rooms/rooms?name=RecCenter')).json()
	const room = (await (await host.call('POST', '/svc/match/matchmake/room/' + rec.RoomId, 'JoinMode=2', 'application/x-www-form-urlencoded')).json()).roomInstance
	const party = (await (await host.call('POST', '/svc/chat/thread/party')).json()).ChatThread
	const dm = (await (await host.call('POST', '/svc/chat/thread/withmembers', 'ids=' + guest.id, 'application/x-www-form-urlencoded')).json())
	const dmId = dm.ChatThread?.ChatThreadId ?? dm.chatThreadId ?? dm.ChatThreadId
	assert.ok(dmId, 'a chat with the guest: ' + JSON.stringify(dm).slice(0, 200))
	guest.notes.length = 0
	const invite = JSON.stringify({ Type: 1, Version: 1, Data: JSON.stringify({ PartyChatThreadId: party.ChatThreadId }) })
	const posted = await (await host.call('POST', `/svc/chat/thread/${dmId}/message`, 'messageContents=' + encodeURIComponent(invite), 'application/x-www-form-urlencoded')).json()
	const messageId = posted.ChatMessage.ChatMessageId ?? posted.ChatMessage.chatMessageId
	await wait()
	assert.ok(guest.notes.some((n) => n.Id === 'ChatMessageReceived'), 'the guest hears of the invite')
	const take = (path) => guest.call('POST', path).then((r) => r.json())
	assert.equal((await take(`/svc/match/matchmake/chatinvite/${dmId}/999999`)).ErrorCode, 78)
	const joined = await take(`/svc/match/matchmake/chatinvite/${dmId}/${messageId}`)
	assert.equal(joined.ErrorCode, 0)
	assert.equal(joined.RoomInstance.RoomInstanceId, room.roomInstanceId, 'into the private room they were invited to')
	const theirParty = await (await guest.call('GET', '/svc/chat/thread/party')).json()
	assert.equal(theirParty.ChatThreadId ?? theirParty.ChatThread?.ChatThreadId, party.ChatThreadId, 'and into the party')
})
