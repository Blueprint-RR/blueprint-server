// lunar's name tag badge: only an Owner of the panel can change it, it has to be a square PNG, and the game only
// hears of it for the account @lunar.
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game, player, panelOwner } = useServer('badge')

// a w x h PNG of one colour
function png(w, h) {
	const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
	const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]) }
	const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6
	const rows = Buffer.alloc((w * 4 + 1) * h, 0x80); for (let y = 0; y < h; y++) rows[y * (w * 4 + 1)] = 0
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

test('only an Owner can set the badge, and only a square PNG', async () => {
	const panel = await panelOwner()
	const feed = async () => (await fetch(game + '/blueprint/badge/v1')).json()
	assert.deepEqual(await feed(), { accountId: null, category: 9064, version: null })
	assert.equal((await panel('GET', '/badge')).body.canChange, true)

	assert.equal((await panel.upload('/badge', png(40, 30), 'image/png')).status, 400)            // not square
	assert.equal((await panel.upload('/badge', Buffer.from('GIF89a....'), 'image/png')).status, 400) // not a PNG
	const set = await panel.upload('/badge', png(32, 32), 'image/png')
	assert.equal(set.status, 200)
	assert.ok(set.body.version)
	assert.equal((await fetch(game + '/blueprint/badge/v1/image')).status, 200)
	// no account called lunar on this server: the game is told nobody wears it
	assert.equal((await feed()).accountId, null)

	// an Admin (anyone but an Owner) is turned away
	const made = await panel('POST', '/logins', { username: 'faith', role: 'Admin' })
	const signIn = await fetch(game + '/admin/api/session', { method: 'POST', headers: { 'content-type': 'application/json', 'x-blueprint-panel': '1' }, body: JSON.stringify({ username: 'faith', password: made.body.password }) })
	assert.equal(signIn.status, 200)
	const cookie = signIn.headers.get('set-cookie').split(';')[0]
	const asAdmin = (method, body, type) => fetch(game + '/admin/api/badge', { method, headers: { 'content-type': type ?? 'application/json', 'x-blueprint-panel': '1', cookie }, body })
	assert.equal((await (await asAdmin('GET')).json()).canChange, false)
	assert.equal((await asAdmin('POST', png(32, 32), 'image/png')).status, 403)
	assert.equal((await asAdmin('DELETE')).status, 403)

	// the badge number: only @lunar may pin it
	const pin = (p) => p.call('POST', '/svc/api/api/PlayerCheer/v1/SetSelectedCheer', 'CheerCategory=9064', 'application/x-www-form-urlencoded').then((r) => r.json())
	const someone = await player('76561190000000801')
	assert.equal((await pin(someone)).Success, false)
	const lunar = await player('76561190000000802')
	assert.equal((await panel('PATCH', '/players/' + lunar.id, { username: 'lunar' })).status, 200)
	assert.equal((await pin(lunar)).Success, true)
	assert.equal((await feed()).accountId, lunar.id)
	assert.equal((await (await fetch(game + '/svc/api/api/playerReputation/v1/' + lunar.id)).json()).SelectedCheer, 9064)

	assert.equal((await panel('DELETE', '/badge')).status, 200)
	assert.equal((await pin(lunar)).Success, false)   // no picture: nobody wears it
	assert.equal((await fetch(game + '/blueprint/badge/v1/image')).status, 404)
})
