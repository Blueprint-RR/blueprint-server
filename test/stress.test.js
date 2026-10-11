// The panel's stress test: a swarm of made-up players works every area of the server at once, the
// panel reads the results, and afterwards nothing the swarm made is left behind.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer, wait } from './harness.js'

const { player, panelOwner } = useServer('stress')

test('a short stress test runs every area without a server error, then cleans up after itself', { timeout: 120_000 }, async () => {
	const me = await player('76561190000000621')
	const panel = await panelOwner()
	const visitsBefore = (await (await me.call('GET', '/svc/rooms/rooms/2')).json()).Stats.VisitCount
	const { body: info } = await panel('GET', '/stress')
	assert.ok(info.areas.length >= 10)
	assert.equal((await panel('POST', '/stress', { players: 0, seconds: 10 })).status, 409)

	const started = await panel('POST', '/stress', { players: 6, seconds: 6, areas: info.areas.map((a) => a.key) })
	assert.equal(started.status, 200)
	assert.equal((await panel('POST', '/stress', { players: 2, seconds: 5 })).status, 409) // one at a time
	let run
	for (let i = 0; i < 100; i++) {
		run = (await panel('GET', '/stress')).body.run
		if (['done', 'stopped', 'failed'].includes(run.phase)) break
		await wait(500)
	}
	assert.equal(run.phase, 'done', run.error ?? '')
	assert.ok(run.total.count > 50, 'it did a fair amount of work')
	const failing = run.actions.filter((a) => a.errors).map((a) => `${a.name}: ${a.errors} (${a.lastError})`)
	assert.deepEqual(failing, [], 'no server errors')
	if (process.env.STRESS_SHOW) console.log(JSON.stringify(run.actions.map((a) => [a.name, a.count, a.refused, a.p95])))
	assert.equal(run.hub.connected, 6)
	assert.ok(run.timeline.length >= 5 && run.timeline.every((t) => t.rssMB > 0))
	assert.equal(run.cleanup.players, 6)

	// nothing left behind, and real rooms' visit counts untouched
	const players = (await panel('GET', '/state')).body.players
	assert.ok(!players.some((p) => p.username.startsWith('Stress_')))
	assert.equal((await (await me.call('GET', '/svc/rooms/rooms/2')).json()).Stats.VisitCount, visitsBefore)
	assert.ok(!(await (await me.call('GET', '/svc/rooms/rooms/search?query=Stress')).json()).some?.((r) => r.Name.startsWith('Stress')))
	// no photos either: BlueNet has none from them, and none from any player who's gone
	const photos = (await panel('GET', '/bluenet?all=1&limit=200')).body.photos
	assert.ok(photos.every((p) => p.player.username && !p.player.username.startsWith('Stress_')), 'no stress photos left')
})

test('a run is rated: clean and fast is good, errors and slow answers pull it down', async () => {
	// loaded here, so it gets a throwaway data folder rather than the real one
	process.env.BLUEPRINT_DATA = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'blueprint-rate-'))
	const { rateRun } = await import('../src/stress.js')
	const fast = rateRun({ total: { count: 1000, errors: 0 }, actions: [{ p95: 20, count: 1000 }], eventLoopDelay: { p99Ms: 10 }, hub: { sockets: 10, connected: 10 } })
	assert.deepEqual([fast.score, fast.stars, fast.word], [100, 5, 'good'])
	const awful = rateRun({ total: { count: 1000, errors: 200 }, actions: [{ p95: 3000, count: 1000 }], eventLoopDelay: { p99Ms: 2000 }, hub: { sockets: 10, connected: 2 } })
	assert.equal(awful.word, 'shitty')
	assert.equal(awful.stars, 1)
	assert.equal(rateRun({ total: { count: 0, errors: 0 }, actions: [] }), null)
})
