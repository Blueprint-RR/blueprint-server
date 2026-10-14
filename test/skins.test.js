// Custom equipment skins: made in the panel, listed for the patch, and owned like any other skin.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game, player, panelOwner } = useServer('skins')
// the smallest PNG there is (1 x 1), and something that isn't an image
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test('a skin made in the panel reaches the patch and can be owned', async () => {
	const panel = await panelOwner()
	const feed = async () => (await fetch(game + '/blueprint/skins/v1')).json()
	assert.deepEqual(await feed(), [])

	// modelled on one of the game's own Maker Pen skins
	const start = (await panel('GET', '/skins')).body
	const pen = start.tools.find((t) => t.prefabName === '[MakerPen]')
	assert.ok(pen.skins.length > 5)
	assert.equal(pen.skins[0].guid, '') // first: the default item, the pen with no skin on
	const builtIn = pen.skins[1]
	assert.equal((await panel('POST', '/skins', { name: '', baseGuid: builtIn.guid })).status, 400)
	assert.equal((await panel('POST', '/skins', { name: 'Blueprint Pen', baseGuid: 'not-a-skin' })).status, 400)
	// a skin from a later version of the game than this build can't be a base: the game has nothing to copy
	assert.equal(pen.skins.some((s) => s.guid === '4ec9b059-9625-4e05-a2f1-866e864daaf4'), false)
	assert.equal((await panel('POST', '/skins', { name: 'Puma Pen', baseGuid: '4ec9b059-9625-4e05-a2f1-866e864daaf4' })).status, 400)
	// from the default item: needs to be told the tool
	assert.equal((await panel('POST', '/skins', { name: 'Plain Pen', baseGuid: '' })).status, 400)
	const plain = await panel('POST', '/skins', { name: 'Plain Pen', baseGuid: '', prefabName: '[MakerPen]' })
	assert.equal(plain.status, 200, JSON.stringify(plain.body))
	assert.equal((await feed()).find((s) => s.Guid === plain.body.made).BaseGuid, '')
	assert.equal((await panel('DELETE', '/skins/' + plain.body.made)).status, 200)

	const made = await panel('POST', '/skins', { name: 'Blueprint Pen', baseGuid: builtIn.guid })
	assert.equal(made.status, 200)
	const guid = made.body.made
	const skin = made.body.skins.find((s) => s.guid === guid)
	assert.equal(skin.prefabName, '[MakerPen]') // the tool comes from the skin it is modelled on
	assert.deepEqual(skin.textures, { base: null, normal: null, spec: null, emission: null, tint: null })

	// textures: images only, known slots only
	assert.equal((await panel.upload('/skins/' + guid + '/textures/base', Buffer.from('not an image'), 'application/octet-stream')).status, 400)
	assert.equal((await panel.upload('/skins/' + guid + '/textures/shiny', PNG, 'image/png')).status, 400)
	assert.equal((await panel.upload('/skins/' + guid + '/textures/base', PNG, 'image/png')).status, 200)
	assert.equal((await panel.upload('/skins/' + guid + '/textures/normal', PNG, 'image/png')).status, 200)

	// the patch's list: the skin, what it is modelled on, and an address per texture it has (by shader property)
	const [listed] = await feed()
	assert.equal(listed.Guid, guid)
	assert.equal(listed.Name, 'Blueprint Pen')
	assert.equal(listed.PrefabName, '[MakerPen]')
	assert.equal(listed.BaseGuid, builtIn.guid)
	// (plus, where the game's textures have been exported, the team colour area of the skin it starts from)
	assert.deepEqual(Object.keys(listed.Textures).filter((k) => k !== '_BlueprintTint').sort(), ['_BaseMap', '_BumpMap'])
	// a team colour area of its own: listed for the patch under its own name, not as a shader texture
	assert.equal((await panel.upload('/skins/' + guid + '/textures/tint', PNG, 'image/png')).status, 200)
	assert.ok((await feed())[0].Textures._BlueprintTint.includes('/' + guid + '/tint?v='))
	assert.equal((await panel('DELETE', '/skins/' + guid + '/textures/tint')).status, 200)
	assert.ok(listed.Textures._BaseMap.startsWith(game + '/blueprint/skins/v1/' + guid + '/base?v='))
	assert.deepEqual(Buffer.from(await (await fetch(listed.Textures._BaseMap)).arrayBuffer()), PNG)
	assert.equal((await fetch(game + '/blueprint/skins/v1/' + guid + '/spec')).status, 404)
	assert.equal((await fetch(game + '/blueprint/skins/v1/..%2F..%2Fconfig.json/base')).status, 404)

	// its own model: an OBJ for one of the tool's parts (the Maker Pen has one, "MakerPen")
	const OBJ = Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n')
	const parts = (await panel('GET', '/skins')).body.skins.find((s) => s.guid === guid).parts
	assert.deepEqual(parts.map((p) => p.name), ['MakerPen'])
	const rigged = parts[0].rig !== null // (the pen is animated; its rig is there once the export tool has run on this PC)
	assert.equal((await panel.upload('/skins/' + guid + '/models/Handle', OBJ, 'application/octet-stream')).status, 400) // no such part
	assert.equal((await panel.upload('/skins/' + guid + '/models/MakerPen', PNG, 'application/octet-stream')).status, 400) // not a model
	// (the pen is animated, so this needs the game's rig: there only where the export tool has been run)
	if (!rigged) assert.equal((await panel.upload('/skins/' + guid + '/models/MakerPen', OBJ, 'application/octet-stream')).status, 400)
	else {
		const withModel = await panel.upload('/skins/' + guid + '/models/MakerPen?lods=1', OBJ, 'application/octet-stream')
		assert.equal(withModel.status, 200, JSON.stringify(withModel.body))
		// the pen is animated: the model was given the game's rig, four bones and four weights per point
		const rig = await (await fetch((await feed())[0].Rigs.MakerPen)).json()
		assert.equal(rig.bindposes.length, 3)
		assert.equal(rig.bones.length, 12)
		assert.equal(rig.weights.length, 12)
		assert.ok(withModel.body.skins.find((s) => s.guid === guid).models.MakerPen > 0)
		const modelUrl = (await feed())[0].Models.MakerPen
		assert.ok(modelUrl.startsWith(game + '/blueprint/skins/v1/' + guid + '/model/MakerPen?v='))
		assert.deepEqual(Buffer.from(await (await fetch(modelUrl)).arrayBuffer()), OBJ)
		assert.equal((await panel('DELETE', '/skins/' + guid + '/models/MakerPen')).status, 200)
		assert.deepEqual((await feed())[0].Models, {})
	}

	// its scene: an extra model of its own, placed on the tool, and one of the pen's own attachment sets switched on
	const CUBE = Buffer.from('v 0 0 0\nv 0.01 0 0\nv 0 0.01 0\nf 1 2 3\n')
	assert.equal((await panel.upload('/skins/' + guid + '/attachments?name=star.obj', PNG, 'application/octet-stream')).status, 400) // not a model
	const added = await panel.upload('/skins/' + guid + '/attachments?name=star.obj', CUBE, 'application/octet-stream')
	assert.equal(added.status, 200, JSON.stringify(added.body))
	const att = added.body.made
	assert.equal(added.body.skins.find((s) => s.guid === guid).attachments[0].name, 'star')
	assert.equal((await panel('PATCH', '/skins/' + guid + '/scene', { attachments: [{ id: att, position: [0, 'up', 0] }] })).status, 400)
	assert.equal((await panel('PATCH', '/skins/' + guid + '/scene', { attachments: [{ id: att, scale: [1, 0, 1] }] })).status, 400)
	assert.equal((await panel('PATCH', '/skins/' + guid + '/scene', { objects: { NoSuchThing: 'on' } })).status, 400)
	const placed = await panel('PATCH', '/skins/' + guid + '/scene', { attachments: [{ id: att, name: 'Star', position: [0.01, 0.05, -0.02], rotation: [0, 90, 0], scale: [2, 2, 2], look: 'color', color: '#ff8800' }], objects: { SteampunkGears: 'on', Carnival_Bits: 'off', Folklore_Bits: '' } })
	assert.equal(placed.status, 200, JSON.stringify(placed.body))
	let scene = (await feed())[0]
	assert.deepEqual(scene.Objects, { SteampunkGears: 1 })
	assert.equal(scene.Attachments.length, 1)
	assert.deepEqual({ ...scene.Attachments[0], Model: null }, { Id: att, Name: 'Star', Model: null, Look: 'color', Texture: null, Color: [1, 0.5333, 0], Position: [0.01, 0.05, -0.02], Rotation: [0, 90, 0], Scale: [2, 2, 2] })
	assert.deepEqual(Buffer.from(await (await fetch(scene.Attachments[0].Model)).arrayBuffer()), CUBE)
	// a copy of it: its own model, a little to the side
	const dup = await panel('POST', '/skins/' + guid + '/attachments/' + att + '/duplicate')
	assert.equal(dup.status, 200, JSON.stringify(dup.body))
	const copies = dup.body.skins.find((s) => s.guid === guid).attachments
	assert.deepEqual(copies.map((a) => a.name), ['Star', 'Star copy'])
	assert.ok(copies[1].position[0] > copies[0].position[0] && copies[1].model !== null)
	assert.equal((await panel('DELETE', '/skins/' + guid + '/attachments/' + dup.body.made)).status, 200)
	// its own picture: worn at once
	assert.equal((await panel.upload('/skins/' + guid + '/attachments/' + att + '/texture', PNG, 'image/png')).status, 200)
	scene = (await feed())[0]
	assert.equal(scene.Attachments[0].Look, 'own')
	assert.deepEqual(Buffer.from(await (await fetch(scene.Attachments[0].Texture)).arrayBuffer()), PNG)
	// hidden: not sent; deleted: gone
	await panel('PATCH', '/skins/' + guid + '/scene', { attachments: [{ id: att, visible: false }] })
	assert.deepEqual((await feed())[0].Attachments, [])
	assert.equal((await panel('DELETE', '/skins/' + guid + '/attachments/' + att)).status, 200)
	assert.equal((await panel('DELETE', '/skins/' + guid + '/attachments/' + att)).status, 404)

	// it is in the equipment catalogue: gift it from the panel, and the game is told the player owns it
	const p = await player('76561190000000301')
	const found = (await panel('GET', '/catalog?kind=equipment&q=' + encodeURIComponent('Blueprint Pen'))).body
	assert.ok(JSON.stringify(found).includes(guid))
	const gift = await panel('POST', '/players/' + p.id + '/gift', { kind: 'equipment', key: guid, message: 'a pen' })
	assert.equal(gift.status, 200, JSON.stringify(gift.body)) // a gift box with the custom skin in it

	// the item it is for can be changed: it then starts from that item's default look
	assert.equal((await panel('PATCH', '/skins/' + guid, { prefabName: '[NoSuchTool]' })).status, 400)
	assert.equal((await panel('PATCH', '/skins/' + guid, { prefabName: '[Bucket]' })).status, 200)
	assert.deepEqual({ tool: (await feed())[0].PrefabName, base: (await feed())[0].BaseGuid }, { tool: '[Bucket]', base: '' })
	// whoever already owns it has it as it is now (the game files a skin under its item, by name), not as it was when gifted
	await panel('PATCH', '/skins/' + guid, { name: 'Blueprint Bucket' })
	const mine = (await (await p.call('GET', '/svc/econ/api/equipment/v2/getUnlocked')).json()).find((e) => e.ModificationGuid === guid)
	assert.deepEqual({ tool: mine.PrefabName, name: mine.FriendlyName }, { tool: '[Bucket]', name: 'Blueprint Bucket' })
	assert.equal((await panel('PATCH', '/skins/' + guid, { prefabName: '[MakerPen]', baseGuid: builtIn.guid })).status, 200)
	assert.equal((await feed())[0].BaseGuid, builtIn.guid)
	// renamed, switched off (gone from the patch's list and the catalogue), deleted
	assert.equal((await panel('PATCH', '/skins/' + guid, { name: 'Blueprint Pen 2' })).status, 200)
	assert.equal((await feed())[0].Name, 'Blueprint Pen 2')
	await panel('PATCH', '/skins/' + guid, { enabled: false })
	assert.deepEqual(await feed(), [])
	await panel('PATCH', '/skins/' + guid, { enabled: true })
	assert.equal((await panel('DELETE', '/skins/' + guid + '/textures/normal')).status, 200)
	assert.deepEqual(Object.keys((await feed())[0].Textures).filter((k) => k !== '_BlueprintTint'), ['_BaseMap'])
	// a model put on the skin stays through everything else that can be done to it: renamed, saved, another base,
	// another item and back, the scene saved, the server's list read again
	const kept = (await panel.upload('/skins/' + guid + '/attachments?name=keep.obj', CUBE, 'application/octet-stream')).body.made
	const stillThere = async (when) => assert.deepEqual((await feed())[0].Attachments.map((a) => a.Id), [kept], when)
	await stillThere('just added')
	for (const [what, body] of [['renamed', { name: 'Pen with a model' }], ['saved as the form saves', { name: 'Pen with a model', enabled: true, baseGuid: builtIn.guid }], ['base changed', { baseGuid: '' }],
		['item changed', { prefabName: '[Bucket]' }], ['item changed back', { prefabName: '[MakerPen]' }], ['switched off and on', { enabled: false }]]) {
		assert.equal((await panel('PATCH', '/skins/' + guid, body)).status, 200, what)
		if (body.enabled === false) await panel('PATCH', '/skins/' + guid, { enabled: true })
		await stillThere(what)
	}
	assert.equal((await panel('PATCH', '/skins/' + guid + '/scene', { attachments: [{ id: kept, position: [0.01, 0, 0] }], objects: {} })).status, 200)
	await stillThere('scene saved')
	// the tool's own extras: only what really changes from how the tool starts is sent to the game (it undoes a skin's
	// switches when the skin comes off: "off" for something already off would switch it ON then)
	await panel('PATCH', '/skins/' + guid, { prefabName: '[Basketball]' })
	assert.equal((await panel('PATCH', '/skins/' + guid + '/scene', { objects: { Basketball: 'on', Basketball01: 'off', CuteCat: 'off', Logoman_NBA: 'on' } })).status, 200)
	assert.deepEqual((await feed())[0].Objects, { Basketball01: 2, Logoman_NBA: 1 })
	await panel('PATCH', '/skins/' + guid, { prefabName: '[MakerPen]' })
	await stillThere('to a ball and back')
	assert.equal((await panel.upload('/skins/' + guid + '/textures/base', PNG, 'image/png')).status, 200)
	assert.equal((await panel('DELETE', '/skins/' + guid + '/textures/base')).status, 200)
	await stillThere('a texture set and removed')
	assert.equal((await panel('DELETE', '/skins/' + guid)).status, 200)
	assert.deepEqual(await feed(), [])
	assert.equal((await fetch(game + '/blueprint/skins/v1/' + guid + '/base')).status, 404)
})
