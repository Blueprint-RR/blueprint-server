// Photos: uploading from the share camera, who sees what, feeds, cheers, edits, and profile pictures.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { game: GAME, player } = useServer('images')

// Bytes that are a PNG as far as anyone checking the header is concerned.
const png = (fill) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, fill)])

/** What the share camera sends: multipart, the file as `image`, the details as an `imgMeta` JSON string. */
async function upload(p, bytes, meta) {
	const body = new FormData()
	body.append('image', new Blob([bytes], { type: 'image/png' }), 'photo.png')
	body.append('imgMeta', JSON.stringify(meta))
	const res = await fetch(GAME + '/svc/api/api/images/v4/uploadsaved', { method: 'POST', headers: { authorization: 'Bearer ' + p.token }, body })
	return { status: res.status, body: await res.json() }
}

const json = async (p, path, init) => (await (p ? p.call('GET', path) : fetch(GAME + path, init))).json()

let a, b, roomId, publicName, privateName

test('a share camera photo is saved, served back byte for byte, and listed on the taker\'s profile', async () => {
	a = await player('76561190000000501')
	b = await player('76561190000000502')
	roomId = (await (await fetch(GAME + '/svc/rooms/rooms?name=RecCenter')).json()).RoomId
	const shot = await upload(a, png(1), { savedImageType: 1, roomId, accessibility: 1, playerIds: [b.id], description: 'at the rec center' })
	assert.equal(shot.status, 200)
	publicName = shot.body.ImageName
	assert.match(publicName, /^sharecamera\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]+\.png$/)
	const served = Buffer.from(await (await fetch(GAME + '/svc/img/' + publicName)).arrayBuffer())
	assert.ok(served.equals(png(1)))

	privateName = (await upload(a, png(2), { savedImageType: 1, accessibility: 0 })).body.ImageName
	assert.equal((await upload(a, Buffer.alloc(0), {})).status, 200) // an empty file is still a file
	const noFile = await fetch(GAME + '/svc/api/api/images/v4/uploadsaved', { method: 'POST', headers: { authorization: 'Bearer ' + a.token, 'content-type': FORM }, body: 'imgMeta={}' })
	assert.equal(noFile.status, 400)
})

test('the taker sees their private photos too; everyone else sees the public ones', async () => {
	const mine = await json(a, `/svc/api/api/images/v5/player/${a.id}`)
	assert.deepEqual(mine.map((i) => i.ImageName).sort(), [publicName, privateName].sort())
	const theirs = await json(b, `/svc/api/api/images/v5/player/${a.id}`)
	assert.deepEqual(theirs.map((i) => i.ImageName), [publicName])
	assert.deepEqual((await json(null, `/svc/api/api/images/v4/player/${a.id}`)).map((i) => i.ImageName), [publicName])
	assert.equal(theirs[0].SavedImageType, 1)
	assert.equal(theirs[0].Description, 'at the rec center')

	// b is tagged, so it is on b's feed; the room's wall has it too
	assert.deepEqual((await json(b, `/svc/api/api/images/v3/feed/player/${b.id}`)).map((i) => i.ImageName), [publicName])
	assert.deepEqual((await json(null, `/svc/api/api/images/v4/room/${roomId}`)).map((i) => i.ImageName), [publicName])

	// one photo by id: a private one only to its owner
	const privateId = mine.find((i) => i.ImageName === privateName).SavedImageId
	assert.equal((await b.call('GET', `/svc/api/api/images/v6/${privateId}`)).status, 404)
	assert.equal((await json(a, `/svc/api/api/images/v6/${privateId}`)).ImageName, privateName)
	assert.equal((await json(null, `/svc/api/api/images/v6?name=${encodeURIComponent(publicName)}`)).PlayerId, a.id)
	const publicId = theirs[0].SavedImageId
	assert.deepEqual((await json(null, `/svc/api/api/images/v5/bulk?ids=${publicId},${privateId}`)).map((i) => i.Id), [publicId])

	const slideshow = await json(null, '/svc/api/api/images/v1/slideshow')
	assert.equal(slideshow.Images[0].ImageName, publicName)
	assert.equal(slideshow.Images[0].RoomName, 'RecCenter')
	assert.ok(Date.parse(slideshow.ValidTill) > Date.now())
	a.publicId = publicId
})

test('cheers count once per player and can be taken back', async () => {
	const cheer = (p, on) => p.call('POST', '/svc/api/api/images/v1/cheer', { SavedImageId: a.publicId, Cheer: on })
	await cheer(b, true)
	await cheer(b, true)
	assert.equal((await json(null, `/svc/api/api/images/v6/${a.publicId}`)).CheerCount, 1)
	const checked = await (await b.call('POST', '/svc/api/api/images/v5/cheered/bulk', `id=${a.publicId}&id=999`, FORM)).json()
	assert.deepEqual(checked, [{ SavedImageId: a.publicId, IsCheered: true }, { SavedImageId: 999, IsCheered: false }])
	await cheer(b, false)
	assert.equal((await json(null, `/svc/api/api/images/v6/${a.publicId}`)).CheerCount, 0)
})

test('only the taker can describe, hide or delete a photo; deleting removes the file', async () => {
	assert.equal((await b.call('POST', '/svc/api/api/images/v1/modifydescription', { ImageName: publicName, Description: 'mine now' })).status, 403)
	assert.equal((await a.call('POST', '/svc/api/api/images/v1/modifydescription', { ImageName: publicName, Description: 'new words' })).status, 200)
	assert.equal((await json(null, `/svc/api/api/images/v6/${a.publicId}`)).Description, 'new words')

	assert.equal((await a.call('POST', '/svc/api/api/images/v2/modifyaccessibility', { ImageName: publicName, Accessibility: 5 })).status, 400)
	assert.equal((await a.call('POST', '/svc/api/api/images/v2/modifyaccessibility', { ImageName: publicName, Accessibility: 0 })).status, 200)
	assert.deepEqual(await json(b, `/svc/api/api/images/v5/player/${a.id}`), [])

	assert.equal((await b.call('POST', '/svc/api/api/images/v1/deletesaved', { ImageName: privateName })).status, 403)
	assert.equal((await a.call('POST', '/svc/api/api/images/v1/deletesaved', { ImageName: privateName })).status, 200)
	const after = Buffer.from(await (await fetch(GAME + '/svc/img/' + privateName)).arrayBuffer())
	assert.ok(!after.equals(png(2))) // the default picture, not the deleted photo
	assert.equal((await a.call('POST', '/svc/api/api/images/v1/deletesaved', { ImageName: privateName })).status, 404)
})

test('a profile picture taken in game becomes the profile picture, live', async () => {
	a.notes.length = 0
	const pic = await upload(a, png(3), { savedImageType: 4 })
	assert.match(pic.body.ImageName, /^profile\//)
	assert.equal((await json(a, '/svc/accounts/account/me')).profileImage, pic.body.ImageName)
	await wait()
	assert.ok(a.notes.some((n) => n.Id === 'SelfAccountUpdate' && n.Msg.profileImage === pic.body.ImageName))
	// profile pictures are not photos: they stay off the photo lists
	assert.ok(!(await json(a, `/svc/api/api/images/v5/player/${a.id}`)).some((i) => i.ImageName === pic.body.ImageName))
})

test('a photo can be reported, and photo tagging is a per-player setting', async () => {
	assert.deepEqual(await (await b.call('POST', `/svc/api/api/images/v1/${a.publicId}/report`)).json(), { success: true, error: '' })
	assert.equal((await b.call('POST', '/svc/api/api/images/v1/999999/report')).status, 404)
	assert.equal(await json(a, '/svc/api/api/players/v1/playerPhotoTaggingSetting'), 0)
	assert.equal(await (await a.call('PUT', '/svc/api/api/players/v1/playerPhotoTaggingSetting', 'Setting=2', FORM)).json(), 2)
	assert.equal(await json(a, '/svc/api/api/players/v1/playerPhotoTaggingSetting'), 2)
})
