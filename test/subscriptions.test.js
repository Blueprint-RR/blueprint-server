// Following creators: subscribing to someone (and unsubscribing), their inventions on their profile,
// and getting one, free or paid, into your own inventions.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer } from './harness.js'

const { game: GAME, player, panelOwner } = useServer('subscriptions')
const body = (fields) => new URLSearchParams(fields).toString()
const get = async (p, path) => (await p.call('GET', path)).json()

let fan, creator

test('subscribing to a creator counts, lists them as yours, and leaving undoes it', async () => {
	fan = await player('76561190000000611')
	creator = await player('76561190000000612')
	const details = await get(fan, `/svc/clubs/subscription/details/${creator.id}`)
	assert.equal(details.accountId, creator.id)
	assert.equal(details.subscriberCount, 0)
	const sub = await (await fan.call('POST', `/svc/clubs/subscription/${creator.id}`)).json()
	assert.equal(sub.success, true)
	assert.equal(await get(fan, `/svc/clubs/subscription/subscriberCount/${creator.id}`), 1)
	assert.ok((await get(fan, '/svc/clubs/subscription/mine/member')).some((s) => s.AccountId === creator.id && s.SubscriberCount === 1))
	assert.equal((await (await creator.call('POST', `/svc/clubs/subscription/${creator.id}`)).json()).success, false) // not yourself
	// unsubscribing is leaving their subscription club
	await fan.call('POST', `/svc/clubs/club/${details.clubId}/leave`)
	assert.equal(await get(fan, `/svc/clubs/subscription/subscriberCount/${creator.id}`), 0)
	assert.ok(!(await get(fan, '/svc/clubs/subscription/mine/member')).some((s) => s.AccountId === creator.id))
})

test("a creator's published inventions show on their profile, and anyone can get one", async () => {
	const make = async (name, price) => {
		const upload = new FormData()
		upload.append('FileType', '5')
		upload.append('file', new Blob([Buffer.from('invention ' + name)]), 'x.inv')
		const filename = (await (await fetch(GAME + '/svc/storage/upload', { method: 'POST', headers: { authorization: 'Bearer ' + creator.token }, body: upload })).json()).filename
		const id = (await (await creator.call('POST', '/svc/api/api/inventions/v6/save', { inventionDataFilename: filename, name })).json()).Invention.InventionId
		await creator.call('POST', '/svc/api/api/inventions/v4/publish', { InventionId: id, Accessibility: 1, Price: price })
		return id
	}
	const free = await make('Free Hat', 0)
	const paid = await make('Fancy Hat', 50)
	const listed = await get(fan, `/svc/api/api/inventions/v1/fromcreators?id=${creator.id}`)
	assert.deepEqual(listed.map((i) => i.InventionId).sort(), [free, paid].sort())

	const buy = (id, price) => fan.call('POST', '/svc/econ/api/storefronts/v3/buyInvention', { InventionId: id, RequestedPrice: price })
	assert.equal((await (await buy(free, 0)).json()).InventionResponse.Success, true)
	assert.equal((await (await buy(paid, 50)).json()).InventionResponse.Success, true)
	const mine = (await get(fan, '/svc/api/api/inventions/v2/mine')).map((i) => i.InventionId)
	assert.ok(mine.includes(free) && mine.includes(paid), 'both are in my inventions')
})

test('subscribing to Coach, or to anyone the panel gave extra subscribers, still counts', async () => {
	const panel = await panelOwner()
	const someone = await player('76561190000000613')
	await panel('PATCH', '/players/1', { fakeSubscribers: 500 })
	assert.equal(await get(someone, '/svc/clubs/subscription/subscriberCount/1'), 500)
	assert.equal((await (await someone.call('POST', '/svc/clubs/subscription/1')).json()).success, true)
	assert.equal(await get(someone, '/svc/clubs/subscription/subscriberCount/1'), 501)
	assert.equal((await get(someone, '/svc/api/api/playerReputation/v1/1')).SubscriberCount, 501)
	assert.ok((await get(someone, '/svc/clubs/subscription/mine/member')).some((s) => s.AccountId === 1 && s.SubscriberCount === 501))
	assert.equal((await get(someone, `/svc/api/api/playerReputation/v1/${someone.id}`)).SubscribedCount, 1)
})

test("unsubscribing works by the creator's id or by the club id subscribing answered, and a miss isn't a fake success", async () => {
	const fan2 = await player('76561190000000614')
	const star = await player('76561190000000615')
	const sub = await (await fan2.call('POST', `/svc/clubs/subscription/${star.id}`)).json()
	const details = await get(fan2, `/svc/clubs/subscription/details/${star.id}`)
	assert.equal(sub.value, details.clubId) // the club's id, as the real service answers
	assert.deepEqual(await get(fan2, '/svc/clubs/subscription/my/subscriptions'), [star.id])
	assert.deepEqual(await get(star, '/svc/clubs/subscription/my/subscribers'), [fan2.id])
	assert.ok((await get(fan2, '/svc/clubs/subscription/top/creators')).some((c) => c.accountId === star.id && c.subscriberCount === 1))
	// by the club id
	assert.equal((await (await fan2.call('DELETE', `/svc/clubs/subscription/${sub.value}`)).json()).success, true)
	assert.deepEqual(await get(fan2, '/svc/clubs/subscription/my/subscriptions'), [])
	assert.equal(await get(fan2, `/svc/clubs/subscription/subscriberCount/${star.id}`), 0)
	// asked again: already done; an id that's nobody's isn't
	assert.equal((await (await fan2.call('DELETE', `/svc/clubs/subscription/${star.id}`)).json()).success, true)
	assert.equal((await (await fan2.call('DELETE', '/svc/clubs/subscription/987654')).json()).success, false)
	// and by the creator's own id
	await fan2.call('POST', `/svc/clubs/subscription/${star.id}`)
	assert.equal((await (await fan2.call('DELETE', `/svc/clubs/subscription/${star.id}`)).json()).success, true)
	assert.equal(await get(fan2, `/svc/clubs/subscription/subscriberCount/${star.id}`), 0)
	// Coach too
	await fan2.call('POST', '/svc/clubs/subscription/1')
	assert.equal((await (await fan2.call('DELETE', '/svc/clubs/subscription/1')).json()).success, true)
	assert.ok(!(await get(fan2, '/svc/clubs/subscription/my/subscriptions')).includes(1))
})
