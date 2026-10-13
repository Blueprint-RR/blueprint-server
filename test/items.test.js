// The items database page: looking through the catalogue, taking an item out of the game and putting it back.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { player, panelOwner } = useServer('items')

test('an item can be taken out of the game and put back', async () => {
	const panel = await panelOwner()
	const p = await player('76561190000000401')
	const owned = async () => (await (await p.call('GET', '/svc/econ/api/equipment/v2/getUnlocked')).json()).map((e) => e.ModificationGuid)

	const first = (await panel('GET', '/items?kind=equipment')).body
	assert.equal(first.kind, 'equipment')
	assert.ok(first.total > 200 && first.items.length === 60)
	assert.ok(first.counts.avatar > 1000 && first.counts.consumable > 0)
	assert.deepEqual(first.removed, [])
	assert.equal((await panel('GET', '/items?kind=equipment&offset=60')).body.items[0].key !== first.items[0].key, true)

	// one the player owns
	const item = first.items[0]
	assert.equal((await panel('POST', '/players/' + p.id + '/gift', { kind: 'equipment', key: item.key })).status, 200)
	assert.ok((await owned()).includes(item.key))
	const found = (await panel('GET', '/items?kind=equipment&q=' + encodeURIComponent(item.key))).body
	assert.equal(found.total, 1)

	// deleted: out of the list, out of the gift search, out of what the player is told they own
	assert.equal((await panel('DELETE', '/items/equipment/nope')).status, 400)
	assert.equal((await panel('DELETE', '/items/equipment/' + encodeURIComponent(item.key))).status, 200)
	const after = (await panel('GET', '/items?kind=equipment&q=' + encodeURIComponent(item.key))).body
	assert.equal(after.total, 0)
	assert.deepEqual(after.removed.map((r) => [r.kind, r.key, r.name]), [['equipment', item.key, item.name]])
	assert.equal((await panel('GET', '/catalog?kind=equipment&q=' + encodeURIComponent(item.key))).body.length, 0)
	assert.equal((await owned()).includes(item.key), false)
	assert.equal((await panel('POST', '/players/' + p.id + '/gift', { kind: 'equipment', key: item.key })).status >= 400, true)

	// put back: everywhere again, and the player still has it
	assert.equal((await panel('POST', '/items/equipment/' + encodeURIComponent(item.key) + '/restore')).status, 200)
	assert.equal((await panel('POST', '/items/equipment/' + encodeURIComponent(item.key) + '/restore')).status, 400)
	const back = (await panel('GET', '/items?kind=equipment&q=' + encodeURIComponent(item.key))).body
	assert.equal(back.total, 1)
	assert.deepEqual(back.removed, [])
	assert.ok((await owned()).includes(item.key))
})
