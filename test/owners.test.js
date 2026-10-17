// The Owner role: which accounts may show the "Owner of Blueprint" tag (the patch asks this list).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game } = useServer('owners')

test('the owner list is Coach and lunar by default', async () => {
	const res = await fetch(game + '/svc/match/blueprint/owners')
	assert.equal(res.status, 200)
	assert.deepEqual(await res.json(), [1, 2])
})
