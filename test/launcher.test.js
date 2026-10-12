// The launcher's update feed: published from the panel, read by every launcher with no sign-in.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game, panelOwner } = useServer('launcher')
const get = (path) => fetch(game + path)

test('files published in the panel are what launchers install', async () => {
	const panel = await panelOwner()

	// nothing published yet: a manifest with the Steam build and the tools, no files, no launcher
	let m = await (await get('/launcher/manifest')).json()
	assert.deepEqual(m.files, [])
	assert.equal(m.launcher, null)
	assert.equal(m.steam.app, 471710)
	assert.match(m.tools.bepinex, /^https:.*BepInEx.*\.zip$/)
	assert.equal(m.server, game) // the address the launcher writes into the game's config
	assert.equal((await get('/launcher/download')).status, 404)

	// the patch, and a launcher
	const patch = Buffer.from('MZ pretend patch dll'), exe = Buffer.from('MZ pretend launcher exe')
	let r = await panel.upload('/launcher/files?path=' + encodeURIComponent('BepInEx\\plugins\\BlueprintPatch.dll'), patch, 'application/octet-stream')
	assert.equal(r.status, 200)
	assert.equal(r.body.files[0].path, 'BepInEx/plugins/BlueprintPatch.dll') // backslashes tidied
	assert.equal((await panel.upload('/launcher/files?path=@launcher', exe, 'application/octet-stream')).status, 200)
	assert.equal((await panel.upload('/launcher/files?path=@launcher', Buffer.from('not an exe'), 'application/octet-stream')).status, 400)

	// nowhere outside the game folder
	for (const bad of ['../evil.dll', 'C:/Windows/evil.dll', 'BepInEx/../../evil.dll', '', 'folder/'])
		assert.equal((await panel.upload('/launcher/files?path=' + encodeURIComponent(bad), patch, 'application/octet-stream')).status, 400, bad)

	// a version and notes
	assert.equal((await panel('PATCH', '/launcher', { version: '' })).status, 400)
	r = await panel('PATCH', '/launcher', { version: '1.2.0', notes: 'RecCraft is in.' })
	assert.equal(r.body.version, '1.2.0')

	m = await (await get('/launcher/manifest')).json()
	assert.equal(m.version, '1.2.0')
	assert.equal(m.notes, 'RecCraft is in.')
	assert.equal(m.files.length, 1) // the launcher isn't a game file
	assert.equal(m.files[0].sha256, createHash('sha256').update(patch).digest('hex'))
	assert.equal(m.launcher.sha256, createHash('sha256').update(exe).digest('hex'))

	// the bytes come back exactly, and the installer link is the launcher
	const got = Buffer.from(await (await get('/launcher/file/' + m.files[0].sha256)).arrayBuffer())
	assert.deepEqual(got, patch)
	const dl = await get('/launcher/download')
	assert.match(dl.headers.get('content-disposition'), /BlueprintLauncher\.exe/)
	assert.deepEqual(Buffer.from(await dl.arrayBuffer()), exe)
	assert.equal((await get('/launcher/file/' + '0'.repeat(64))).status, 404)
	assert.equal((await get('/launcher/file/..%2Fmanifest.json')).status, 404)

	// a newer patch replaces the old one; taking it out removes it for everyone
	const patch2 = Buffer.from('MZ pretend patch dll, newer')
	await panel.upload('/launcher/files?path=BepInEx/plugins/BlueprintPatch.dll', patch2, 'application/octet-stream')
	m = await (await get('/launcher/manifest')).json()
	assert.equal(m.files[0].sha256, createHash('sha256').update(patch2).digest('hex'))
	assert.equal((await get('/launcher/file/' + createHash('sha256').update(patch).digest('hex'))).status, 404) // the old bytes are gone
	assert.equal((await panel('DELETE', '/launcher/files?path=BepInEx/plugins/BlueprintPatch.dll')).status, 200)
	assert.deepEqual((await (await get('/launcher/manifest')).json()).files, [])

	// the panel's own routes need the panel
	assert.equal((await fetch(game.replace('https', 'http') + '/admin/api/launcher', { headers: { 'x-blueprint-panel': '1' } })).status, 401)
})
