// Costumes: a game says who it is with its live hub connection and wears a costume; it's kept on the server, shows up
// for whoever asks about that player, and comes off again.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import WebSocket from 'ws'
import { useServer } from './harness.js'

const { game, player } = useServer('costumes')

test('a costume is worn, seen by others, kept, and taken off', async () => {
	const p = await player('76561190000000991')
	const id = (await (await p.call('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()).connectionToken
	const hub = new WebSocket(game.replace('https', 'wss') + '/svc/notify/hub/v1?&id=' + id, { headers: { authorization: 'Bearer ' + p.token }, rejectUnauthorized: false })
	await new Promise((resolve, reject) => { hub.on('open', resolve); hub.on('error', reject) })
	const url = (q) => game + '/blueprint/costumes/v1' + q
	const json = { 'content-type': 'application/json' }
	try {
		// unknown game: refused; nothing worn yet
		assert.equal((await fetch(url('?hub=nope-nope-nope-nope'), { method: 'PUT', headers: json, body: '{}' })).status, 401)
		assert.equal((await (await fetch(url('?hub=' + id))).json()).mine, null)
		// not a costume: refused
		assert.equal((await fetch(url('?hub=' + id), { method: 'PUT', headers: json, body: JSON.stringify({ game: 'tf2', costume: 'pyro' }) })).status, 400)
		// worn, cleaned (team red unless blu)
		const put = await fetch(url('?hub=' + id), { method: 'PUT', headers: json, body: JSON.stringify({ game: 'tf2', costume: 'soldier', options: { team: 'blu', uber: true, rocketJumper: true, junk: 1 } }) })
		assert.equal(put.status, 200)
		const mine = (await (await fetch(url('?hub=' + id))).json()).mine
		assert.deepEqual(mine, { game: 'tf2', costume: 'soldier', options: { team: 'blu', uber: true, rocketJumper: true } })
		// anyone asking about that player sees it
		const seen = await (await fetch(url('?accounts=' + p.id + ',999999'))).json()
		assert.deepEqual(seen.costumes[p.id], mine)
		assert.equal(seen.costumes[999999], undefined)
		assert.ok(seen.games.tf2.costumes.includes('spy'))
		// off again
		assert.equal((await fetch(url('?hub=' + id), { method: 'DELETE' })).status, 200)
		assert.equal((await (await fetch(url('?accounts=' + p.id))).json()).costumes[p.id], undefined)
	} finally { hub.close() }
})
