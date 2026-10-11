// Inventions (Maker Pen creations) and custom avatar items: saving, publishing, finding, cheering,
// editing and deleting, and who gets to see what.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { useServer } from './harness.js'

const { game: GAME, player } = useServer('creations')

const get = async (p, path) => (await (p ? p.call('GET', path) : fetch(GAME + path))).json()
const post = async (p, path, body) => (await p.call('POST', path, body)).json()

let maker, other, inventionId, blob

async function uploadInventionFile(p, bytes) {
	const body = new FormData()
	body.append('FileType', '5')
	body.append('file', new Blob([bytes]), 'invention.inv')
	const res = await fetch(GAME + '/svc/storage/upload', { method: 'POST', headers: { authorization: 'Bearer ' + p.token }, body })
	return (await res.json()).filename
}

test('an invention is saved against its uploaded file, with that file\'s hash, and starts private', async () => {
	maker = await player('76561190000000801')
	other = await player('76561190000000802')
	blob = Buffer.from('maker pen invention data')
	const filename = await uploadInventionFile(maker, blob)
	assert.match(filename, /\.inv$/)

	const save = (body) => maker.call('POST', '/svc/api/api/inventions/v6/save', body)
	assert.equal((await save({ name: 'Hook' })).status, 400) // no file named
	assert.equal((await save({ inventionDataFilename: filename, name: 'ab' })).status, 400) // too short
	assert.equal((await save({ inventionDataFilename: filename, name: 'Hook!' })).status, 400) // ! not allowed
	const saved = await (await save({ inventionDataFilename: filename, name: 'Grappling Hook', description: 'swing about', chipsCost: 3 })).json()
	assert.equal(saved.Status, 0)
	inventionId = saved.Invention.InventionId
	assert.equal(saved.InventionVersion.BlobName, filename)
	assert.equal(saved.InventionVersion.BlobHash, createHash('sha256').update(blob).digest('base64'))
	assert.equal(saved.InventionVersion.ChipsCost, 3)
	assert.equal(saved.Invention.IsPublished, false)

	// unpublished: the maker sees it in a batch read, nobody else does
	assert.equal((await get(maker, `/svc/api/api/inventions/v2/batch?id=${inventionId}`)).length, 1)
	assert.equal((await get(other, `/svc/api/api/inventions/v2/batch?id=${inventionId}`)).length, 0)
	assert.equal((await get(maker, '/svc/api/api/inventions/v2/mine'))[0].InventionId, inventionId)
	assert.equal((await get(null, `/svc/api/api/inventions/v1/version?inventionId=${inventionId}&version=0`)).BlobName, filename)
})

test('only the maker publishes; then it shows up in search and to everyone', async () => {
	const theirs = await post(other, '/svc/api/api/inventions/v4/publish', { InventionId: inventionId, Accessibility: 1 })
	assert.deepEqual([theirs.Success, theirs.Error], [false, 'Not your invention'])
	assert.equal((await post(maker, '/svc/api/api/inventions/v4/publish', { InventionId: inventionId, Price: 5000 })).Error, 'Price must be <= 1000')
	const published = await post(maker, '/svc/api/api/inventions/v4/publish', { InventionId: inventionId, Accessibility: 1, Price: 50 })
	assert.equal(published.Success, true)
	assert.equal(published.Value.Invention.Accessibility, 1)
	assert.equal(published.Value.Invention.Price, 50)
	assert.ok(published.Value.Invention.FirstPublishedAt)

	assert.deepEqual((await get(null, '/svc/api/api/inventions/v2/search?value=grappling')).map((i) => i.InventionId), [inventionId])
	const makerName = (await get(maker, '/svc/accounts/account/me')).username
	assert.deepEqual((await get(null, `/svc/api/api/inventions/v2/search?value=@${makerName}`)).map((i) => i.InventionId), [inventionId])
	assert.deepEqual(await get(null, '/svc/api/api/inventions/v2/search?value=@nobodyatall'), [])
	assert.equal((await get(other, `/svc/api/api/inventions/v2/batch?id=${inventionId}`)).length, 1)
	assert.equal((await get(null, `/svc/api/api/inventions/v1/fromcreators?id=${maker.id}`))[0].InventionId, inventionId)
})

test('tags follow the rules, cheers count once, and lineage ownership is checked', async () => {
	assert.equal((await maker.call('POST', '/svc/api/api/inventions/v1/settags', { InventionId: inventionId, CustomTags: ['ab1'] })).status, 400)
	const tagged = await post(maker, '/svc/api/api/inventions/v1/settags', { InventionId: inventionId, AutoTags: ['Tools'], CustomTags: ['tools', 'movement'] })
	assert.deepEqual(tagged.Tags, ['tools', 'movement'])
	assert.deepEqual((await get(null, `/svc/api/api/inventions/v1/details?inventionId=${inventionId}`)).Tags, [{ Tag: 'tools', Type: 2 }, { Tag: 'movement', Type: 0 }])
	assert.ok((await get(null, '/svc/api/api/inventions/v1/tagfilters')).PopularFilters.includes('movement'))

	await post(other, '/svc/api/api/inventions/v1/cheer', { InventionId: inventionId, Cheer: true })
	await post(other, '/svc/api/api/inventions/v2/cheer', { InventionId: inventionId, Cheer: true })
	assert.equal((await get(null, `/svc/api/api/inventions/v1?inventionId=${inventionId}`)).CheerCount, 1)
	assert.deepEqual(await get(other, `/svc/api/api/inventions/v1/personaldetails/${inventionId}`), { IsCheering: true })
	assert.deepEqual(await get(maker, `/svc/api/api/inventions/v1/personaldetails/${inventionId}`), { IsCheering: false })

	assert.equal(await get(maker, `/svc/api/api/inventions/v1/fulllineageowner?id=${inventionId}`), true)
	assert.equal(await get(other, `/svc/api/api/inventions/v1/fulllineageowner?id=${inventionId}`), false)
	assert.deepEqual(await post(other, '/svc/api/api/inventions/v1/report', { InventionId: inventionId, ReportCategory: 6 }), { success: true, error: '' })
})

test('editing, unpublishing and deleting are the maker\'s alone', async () => {
	const meta = await (await maker.call('PUT', '/svc/api/api/inventions/v2/metadata', { InventionId: inventionId, Name: 'Grapple Hook v2', LongDescription: 'better' })).json()
	assert.equal(meta.Value.Invention.Name, 'Grapple Hook v2')
	assert.equal((await (await other.call('PUT', '/svc/api/api/inventions/v2/metadata', { InventionId: inventionId, Name: 'Mine' })).json()).Success, false)
	const update = await post(maker, '/svc/api/api/inventions/v2/update', { InventionId: inventionId, Permission: 'editandsave', AllowTrial: false })
	assert.deepEqual([update.Value.Invention.GeneralPermission, update.Value.Invention.AllowTrial], [40, false])

	const unpublished = await post(maker, '/svc/api/api/inventions/v2/unpublish', { InventionId: inventionId })
	assert.equal(unpublished.Value.Invention.Accessibility, 0)
	assert.deepEqual(await get(null, '/svc/api/api/inventions/v2/search?value=grapple'), [])

	assert.deepEqual(await post(other, '/svc/api/api/inventions/v2/delete', { InventionId: inventionId }), { Value: null, Success: false, Error: 'Not your invention', error_id: null })
	assert.equal((await post(maker, '/svc/api/api/inventions/v2/delete', { InventionId: inventionId })).Success, true)
	assert.equal((await fetch(GAME + `/svc/api/api/inventions/v1?inventionId=${inventionId}`)).status, 404)

	// the v9 save answers in its own envelope
	const filename = await uploadInventionFile(maker, Buffer.from('second'))
	const v9 = await post(maker, '/svc/api/api/inventions/v9/save', { inventionDataFilename: filename, name: 'Door Opener', tagsRequest: { CustomTags: ['doors'] } })
	assert.equal(v9.Success, true)
	assert.deepEqual(v9.Value.TagsResponse, { Result: 0, Tags: ['doors'] })
	assert.equal((await post(maker, '/svc/api/api/inventions/v9/save', { name: 'No File' })).Error, 'inventionDataFilename is required')
})

/** What the shirt maker sends: metadata JSON plus the thumbnail and the design. */
async function makeItem(p, meta) {
	const body = new FormData()
	body.append('metadata', JSON.stringify(meta))
	body.append('thumbnailImage', new Blob([Buffer.from('thumb')], { type: 'image/png' }), 'thumb.png')
	body.append('design', new Blob([Buffer.from('design')], { type: 'image/png' }), 'design.png')
	const res = await fetch(GAME + '/svc/api/api/customAvatarItems/v1', { method: 'POST', headers: { authorization: 'Bearer ' + p.token }, body })
	return { status: res.status, body: await res.json() }
}

test('a custom shirt starts private to its maker, and goes public when they say so', async () => {
	assert.equal((await makeItem(maker, { BaseAvatarItemId: 3, BaseAvatarItemColor: 'red' })).body.Error, 'Name is required')
	assert.equal((await makeItem(maker, { Name: 'Tee', BaseAvatarItemId: 3, BaseAvatarItemColor: 'red', Price: 5000 })).status, 400)
	const made = await makeItem(maker, { Name: 'Blueprint Tee', Description: 'the logo', BaseAvatarItemId: 3, BaseAvatarItemColor: 'blue' })
	assert.equal(made.body.Success, true)
	const item = made.body.Value
	assert.equal(item.OutfitType, 105)
	assert.equal(item.Accessibility, 0)
	const thumb = Buffer.from(await (await fetch(GAME + '/svc/img/' + item.ThumbnailImageFilename)).arrayBuffer())
	assert.equal(thumb.toString(), 'thumb')

	const search = async (q) => (await get(null, '/svc/api/api/customAvatarItems/v1/search?' + q)).map((i) => i.CustomAvatarItemId)
	assert.deepEqual(await search('searchQuery=blueprint'), [])
	assert.equal((await get(maker, `/svc/api/api/customAvatarItems/v2/fromCreator/${maker.id}`)).TotalResults, 1)
	assert.equal((await get(other, `/svc/api/api/customAvatarItems/v2/fromCreator/${maker.id}`)).TotalResults, 0)

	assert.equal((await other.call('PUT', `/svc/api/api/customAvatarItems/v1/${item.CustomAvatarItemId}`, { Accessibility: 1 })).status, 403)
	assert.equal((await maker.call('PUT', `/svc/api/api/customAvatarItems/v1/${item.CustomAvatarItemId}`, { Price: 'free' })).status, 400)
	const updated = await (await maker.call('PUT', `/svc/api/api/customAvatarItems/v1/${item.CustomAvatarItemId}`, { Accessibility: 1, Price: 150 })).json()
	assert.deepEqual([updated.Value.Accessibility, updated.Value.Price], [1, 150])
	assert.deepEqual(await search('searchQuery=blueprint'), [item.CustomAvatarItemId])
	assert.deepEqual(await search('maxPrice=100'), [])
	assert.deepEqual(await search('outfitTypes=105'), [item.CustomAvatarItemId])
	const bulk = await (await other.call('POST', '/svc/api/api/customAvatarItems/v1/bulk', `customAvatarItemIds=${item.CustomAvatarItemId}`, 'application/x-www-form-urlencoded')).json()
	assert.equal(bulk.length, 1)
	assert.ok((await get(null, '/svc/api/api/customAvatarItems/v1/hot')).some((i) => i.CustomAvatarItemId === item.CustomAvatarItemId))
	assert.equal(await get(null, '/svc/api/api/customAvatarItems/v1/isCreationEnabled'), true)

	assert.deepEqual(await post(other, `/svc/api/api/customAvatarItems/v1/${item.CustomAvatarItemId}/report`, { ReportCategory: 104 }), { success: true, error: '' })
	assert.equal((await maker.call('DELETE', `/svc/api/api/customAvatarItems/v1/${item.CustomAvatarItemId}`)).status, 200)
	assert.deepEqual(await search('searchQuery=blueprint'), [])
	const gone = Buffer.from(await (await fetch(GAME + '/svc/img/' + item.ThumbnailImageFilename)).arrayBuffer())
	assert.notEqual(gone.toString(), 'thumb') // the default picture now
})
