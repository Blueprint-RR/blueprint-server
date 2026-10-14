// Redline (the developers' menu in the game): the server says who is offered it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import WebSocket from 'ws'
import { useServer } from './harness.js'

const { game, player } = useServer('redline')

test('only a developer account is offered Redline', async () => {
	const ask = async (hub) => (await fetch(game + '/blueprint/redline/v1' + (hub ? '?hub=' + hub : ''))).json()
	// a game the server doesn't know: no
	assert.deepEqual(await ask(''), { signedIn: false, allowed: false, username: null })
	assert.equal((await ask('not-a-connection')).allowed, false)

	// a game is known by its live-updates connection
	const connect = async (p) => {
		const id = (await (await p.call('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()).connectionToken
		const hub = new WebSocket(game.replace('https', 'wss') + '/svc/notify/hub/v1?&id=' + id, { headers: { authorization: 'Bearer ' + p.token }, rejectUnauthorized: false })
		await new Promise((resolve, reject) => { hub.on('open', resolve); hub.on('error', reject) })
		return { id, hub }
	}
	const first = await player('76561190000000601') // the first account on a server is its developer
	const second = await player('76561190000000602')
	const a = await connect(first), b = await connect(second)
	const one = await ask(a.id), two = await ask(b.id)
	assert.deepEqual({ signedIn: one.signedIn, allowed: one.allowed }, { signedIn: true, allowed: true })
	assert.deepEqual({ signedIn: two.signedIn, allowed: two.allowed }, { signedIn: true, allowed: false })
	a.hub.close(); b.hub.close()
})
