// The weekly challenge: five challenges a week, progress kept per player, the reward handed over once
// for finishing enough of them, and the reward (clothing or a skin) set from the panel.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer, wait } from './harness.js'

const { player, panelOwner } = useServer('challenge')

let me, panel, week
const getWeek = async (p) => (await p.call('GET', '/svc/econ/api/challenge/v2/getCurrent')).json()
const report = (p, challengeId, complete, config = null) =>
	p.call('POST', '/svc/econ/api/challenge/v2/updateProgress', { ChallengeMapId: week.ChallengeMapId, ChallengeId: challengeId, Complete: complete, ...(config ? { Config: config } : {}) })

test('the week has five challenges with rule trees, this week\'s dates, and a reward', async () => {
	me = await player('76561190000000801')
	panel = await panelOwner()
	week = await getWeek(me)
	assert.equal(week.Challenges.length, 5)
	assert.equal(new Set(week.Challenges.map((c) => c.ChallengeId)).size, 5)
	for (const c of week.Challenges) {
		assert.equal(typeof JSON.parse(c.Config).ct, 'number')
		assert.equal(c.Complete, false)
	}
	const start = Date.parse(week.StartAt + 'Z'), end = Date.parse(week.EndAt + 'Z')
	assert.ok(start <= Date.now() && Date.now() < end, 'the window is the current week')
	assert.equal(new Date(start).getUTCDay(), 3) // Wednesday
	assert.ok(week.Gift.EquipmentModificationGuid, 'a random skin by default')
	assert.equal(week.ChallengeThemeString.length > 0, true)
	assert.deepEqual((await getWeek(await player('76561190000000802'))).Challenges.map((c) => c.ChallengeId), week.Challenges.map((c) => c.ChallengeId))
})

test('progress is kept and served back; finishing three of five hands over the reward, once', async () => {
	const [a, b, c, d] = week.Challenges
	const tree = JSON.stringify({ ...JSON.parse(a.Config), cc: 2 })
	const r = await (await report(me, a.ChallengeId, false, tree)).json()
	assert.deepEqual(r, { ChallengeMapId: week.ChallengeMapId, ChallengeId: a.ChallengeId, Config: tree, Complete: false })
	const again = await getWeek(me)
	assert.equal(again.Challenges.find((x) => x.ChallengeId === a.ChallengeId).Config, tree, 'running counts survive')

	await report(me, a.ChallengeId, true)
	await report(me, b.ChallengeId, true)
	assert.equal((await (await me.call('GET', '/svc/api/api/avatar/v2/gifts')).json()).length, 0, 'two isn\'t enough')
	// completion sticks: reporting it not done doesn't undo it
	assert.equal((await (await report(me, a.ChallengeId, false)).json()).Complete, true)
	me.notes.length = 0
	await report(me, c.ChallengeId, true)
	await wait()
	const gifts = await (await me.call('GET', '/svc/api/api/avatar/v2/gifts')).json()
	assert.equal(gifts.length, 1)
	assert.equal(gifts[0].EquipmentModificationGuid, week.Gift.EquipmentModificationGuid)
	assert.equal(gifts[0].Message, 'Weekly challenge complete!')
	assert.ok(me.notes.some((n) => n.Id === '31'), 'the gift box arrives live')
	await report(me, d.ChallengeId, true)
	assert.equal((await (await me.call('GET', '/svc/api/api/avatar/v2/gifts')).json()).length, 1, 'only once a week')
	assert.equal((await panel('GET', '/challenge')).body.finished[0].id, me.id)
})

test('the panel sets the reward to clothing or a skin, and how many challenges earn it', async () => {
	const shirt = (await panel('GET', '/catalog?kind=avatar&q=shirt')).body[0]
	assert.equal((await panel('PUT', '/challenge', { reward: { kind: 'avatar', key: 'not-an-item' } })).status, 400)
	assert.equal((await panel('PUT', '/challenge', { required: 9 })).status, 400)
	const saved = await panel('PUT', '/challenge', { reward: { kind: 'avatar', key: shirt.key }, required: 1 })
	assert.equal(saved.status, 200)
	assert.deepEqual([saved.body.reward.name, saved.body.reward.random, saved.body.required], [shirt.name, false, 1])
	const shown = await getWeek(me)
	assert.equal(shown.Gift.AvatarItemDesc, shirt.key)
	assert.equal(shown.Gift.EquipmentModificationGuid, '')
	assert.equal(shown.ChallengeThemeString, shirt.name)

	// one challenge earns it now: a new player gets the shirt...
	const fresh = await player('76561190000000803')
	await report(fresh, week.Challenges[0].ChallengeId, true)
	const got = await (await fresh.call('GET', '/svc/api/api/avatar/v2/gifts')).json()
	assert.equal(got[0].AvatarItemDesc, shirt.key)
	// ...and someone who already owns it gets a box instead
	const owner = await player('76561190000000804')
	await panel('POST', `/players/${owner.id}/gift`, { kind: 'avatar', key: shirt.key })
	await (await owner.call('GET', '/svc/api/api/avatar/v2/gifts')).json()
	await report(owner, week.Challenges[0].ChallengeId, true)
	const boxes = await (await owner.call('GET', '/svc/api/api/avatar/v2/gifts')).json()
	const box = boxes.find((g) => g.Message === 'Weekly challenge complete!')
	assert.ok(box && box.AvatarItemDesc !== shirt.key, 'not the shirt they have')

	const back = await panel('PUT', '/challenge', { reward: null })
	assert.equal(back.body.reward.random, true)
	assert.ok((await getWeek(me)).Gift.EquipmentModificationGuid)
})
