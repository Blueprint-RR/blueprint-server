// Levels, XP and cheers: game rewards pay XP and level players up (with a gift per level), the
// pinned cheer badge sticks, and cheers count on the cheered player's profile.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { player } = useServer('progression')

const form = (fields) => new URLSearchParams(fields).toString()
const get = async (p, path) => (await p.call('GET', path)).json()
const reward = (p, fields) => p.call('POST', '/svc/econ/api/gamerewards/v1/request', form(fields), FORM)

let a, b

test('a game reward pays XP once an hour per activity, levels up and leaves a level gift', async () => {
	a = await player('76561190000000971')
	b = await player('76561190000000972')
	assert.deepEqual(await get(a, `/svc/api/api/players/v2/progression/bulk?id=${a.id}`), [{ PlayerId: a.id, Level: 1, XP: 0 }])

	await reward(a, { rewardType: 'GameEnd', giftContext: 'Dodgeball' })
	await reward(a, { rewardType: 'GameEnd', giftContext: 'Dodgeball' }) // same activity within the hour: nothing
	assert.deepEqual((await get(a, `/svc/api/api/players/v2/progression/bulk?id=${a.id}`))[0], { PlayerId: a.id, Level: 1, XP: 5 })

	await reward(a, { rewardType: 'GameEnd', giftContext: 'Paintball' })
	await wait()
	assert.deepEqual((await get(a, `/svc/api/api/players/v2/progression/bulk?id=${a.id}`))[0], { PlayerId: a.id, Level: 2, XP: 0 })
	assert.ok(a.notes.some((n) => n.Id === 'PlayerProgressionLevelUpdate' && n.Msg.Level === 2))
	const gifts = await get(a, '/svc/econ/api/avatar/v2/gifts')
	assert.ok(gifts.some((g) => g.Message === 'Level 2!'))
	assert.ok(gifts.some((g) => g.Message === 'New activity bonus!'))
})

test('the pinned cheer badge sticks and cheers count on the cheered profile', async () => {
	const pin = (p, category) => p.call('POST', '/svc/api/api/PlayerCheer/v1/SetSelectedCheer', form({ CheerCategory: category }), FORM)
	assert.equal((await (await pin(a, 'banana')).json()).Success, false)
	await pin(a, 50) // a badge past the five cheers, such as the developer's Rec Room logo
	assert.equal((await get(a, `/svc/api/api/playerReputation/v1/${a.id}`)).SelectedCheer, 50)
	await pin(a, 30)
	assert.equal((await get(b, `/svc/api/api/playerReputation/v2/bulk?id=${a.id}`))[0].SelectedCheer, 30)
	await pin(a, 'Creative') // by name works too
	assert.equal((await get(a, `/svc/api/api/playerReputation/v1/${a.id}`)).SelectedCheer, 40)
	await pin(a, -1)
	assert.equal((await get(a, `/svc/api/api/playerReputation/v1/${a.id}`)).SelectedCheer, 0)

	const cheer = (from, to, fields = {}) => from.call('POST', '/svc/api/api/PlayerCheer/v1/create', form({ PlayerIdTo: to.id, CheerCategory: 10, ...fields }), FORM)
	assert.equal((await (await cheer(a, a)).json()).Success, false)
	assert.equal((await (await cheer(a, b)).json()).Success, true)
	await wait()
	const rep = await get(a, `/svc/api/api/playerReputation/v1/${b.id}`)
	assert.equal(rep.CheerHelpful, 1)
	assert.equal((await get(a, `/svc/api/api/playerReputation/v1/${a.id}`)).CheerCredit, 19)
	assert.ok(b.notes.some((n) => n.Id === '2' && n.Msg.Type === 50))
})

test('a profile change reaches the game at once', async () => {
	await a.call('PUT', '/svc/accounts/account/me/displayname', form({ displayName: 'Fresh Name' }), FORM)
	await wait()
	assert.equal(a.notes.find((n) => n.Id === 'SelfAccountUpdate')?.Msg.displayName, 'Fresh Name')
	assert.equal(b.notes.find((n) => n.Id === 'AccountUpdate')?.Msg.displayName, 'Fresh Name')
})
