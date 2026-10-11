// Photos: what the share camera saves, the photo feeds on profiles and rooms, the watch slideshow,
// cheers, descriptions and who can see a photo. The files themselves live in data/images and are
// served by the Images service (img.js). Ported from RecFlare's api image routes and images-db
// (MIT, djdevin).
//
// A player's own photo lists include their private ones (Accessibility 0); everyone else sees public
// ones only. Only share-camera shots (type 1) count as photos in those lists.
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Router } from 'express'
import { getAccount, toAccountDto, toSelfAccountDto, updateAccount } from '../accounts.js'
import { db, now } from '../db.js'
import { getRoomById } from '../rooms.js'
import { field, multipart, optionalAccount, requireAccount } from './common.js'
import { IMAGE_DIR } from './img.js'
import { broadcast, notifyPlayer } from './notify.js'

export const images = Router()

export const IMAGE_TYPE = { None: 0, ShareCamera: 1, OutfitThumbnail: 2, RoomThumbnail: 3, ProfileThumbnail: 4, InventionThumbnail: 5 }
const FOLDER = { 0: 'none', 1: 'sharecamera', 2: 'outfit', 3: 'room', 4: 'profile', 5: 'invention' }
const EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']
const MAX_UPLOAD = 20 * 1024 * 1024
const SLIDESHOW_TAKE = 10
const SLIDESHOW_MAX = 100

// ---- storage ----

function toSaved(r) {
	return {
		Id: r.id, Type: r.type, Accessibility: r.accessibility, AccessibilityLocked: r.accessibility_locked === 1, ImageName: r.name,
		Description: r.description, PlayerId: r.player_id, TaggedPlayerIds: JSON.parse(r.tagged_player_ids), RoomId: r.room_id,
		PlayerEventId: r.player_event_id, CreatedAt: r.created_at, CheerCount: r.cheer_count, CommentCount: r.comment_count,
	}
}

/** The shape the per-player and per-room photo lists use. */
const toListed = (img) => ({
	Accessibility: img.Accessibility, AccessibilityLocked: img.AccessibilityLocked, CheerCount: img.CheerCount, CommentCount: img.CommentCount,
	CreatedAt: img.CreatedAt, Description: img.Description, ImageName: img.ImageName, PlayerEventId: img.PlayerEventId, PlayerId: img.PlayerId,
	RoomId: img.RoomId, SavedImageId: img.Id, SavedImageType: img.Type,
})

const byName = (name) => {
	const r = db.prepare('SELECT * FROM images WHERE name = ?').get(name)
	return r ? toSaved(r) : null
}
const byId = (id) => {
	const r = db.prepare('SELECT * FROM images WHERE id = ?').get(id)
	return r ? toSaved(r) : null
}

const newestFirst = (a, b) => b.CreatedAt.localeCompare(a.CreatedAt) || b.Id - a.Id
const mostCheered = (a, b) => b.CheerCount - a.CheerCount || newestFirst(a, b)
const isPhoto = (img) => img.Type === IMAGE_TYPE.ShareCamera

function page(req) {
	const skip = Number.parseInt(String(req.query.skip ?? '0'), 10) || 0
	const take = Number.parseInt(String(req.query.take ?? '100'), 10) || 100
	return { skip, take }
}

/** Saves an uploaded image file and its record. Returns the record. */
export function saveImage({ bytes, extension, playerId, type = IMAGE_TYPE.None, accessibility = 1, roomId = null, description = null, taggedPlayerIds = [], playerEventId = null }) {
	const name = (FOLDER[type] ?? FOLDER[0]) + '/' + new Date().toISOString().slice(0, 10) + '/' + randomUUID() + extension
	const path = join(IMAGE_DIR, name)
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, bytes)
	db.prepare(`INSERT INTO images (name, player_id, type, accessibility, description, tagged_player_ids, room_id, player_event_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, playerId, type, accessibility === 0 ? 0 : 1, description, JSON.stringify(taggedPlayerIds), roomId, playerEventId, now())
	return byName(name)
}

/** Tells a player's game (and everyone else's) that their profile changed. */
function pushProfile(accountId) {
	const account = getAccount(accountId)
	if (!account) return
	notifyPlayer(account.id, 'SelfAccountUpdate', toSelfAccountDto(account))
	broadcast('AccountUpdate', toAccountDto(account))
}

/** Ids from ?id= / ?ids= and the same in a form body, as numbers. */
function idsOf(req, name) {
	const raw = [req.query[name], req.body?.[name], req.body?.[name.toUpperCase()], req.body?.[name[0].toUpperCase() + name.slice(1)]].flat().filter((v) => v !== undefined)
	return raw.flatMap((v) => String(v).split(',')).map((v) => Number.parseInt(v.trim(), 10)).filter((n) => !Number.isNaN(n))
}

// ---- uploading and changing your own photos ----

// The share camera (and the outfit, room and profile thumbnail makers) upload here: multipart with the
// file as `image` and the details as an `imgMeta` JSON string.
images.post('/api/images/v4/uploadsaved', requireAccount, async (req, res) => {
	const form = await multipart(req)
	if (!form?.file) return res.status(400).json({ error: 'No file found in request' })
	if (form.file.size > MAX_UPLOAD) return res.status(413).json({ error: `image exceeds the ${MAX_UPLOAD}-byte upload limit` })
	let meta = {}
	try {
		const parsed = JSON.parse(form.text('imgMeta') || '{}')
		if (parsed && typeof parsed === 'object') meta = parsed
	} catch {
		// unreadable details: the photo is still saved, with the defaults
	}
	const num = (v) => (typeof v === 'number' ? v : undefined)
	const type = num(meta.savedImageType) ?? IMAGE_TYPE.None
	const dot = (form.file.name ?? '').lastIndexOf('.')
	const ext = dot >= 0 ? form.file.name.slice(dot).toLowerCase() : ''
	const image = saveImage({
		bytes: Buffer.from(await form.file.arrayBuffer()),
		extension: EXTENSIONS.includes(ext) ? ext : '.jpg',
		playerId: req.accountId,
		type,
		accessibility: num(meta.accessibility) ?? 1,
		roomId: num(meta.roomId) > 0 ? meta.roomId : null,
		description: typeof meta.description === 'string' ? meta.description : null,
		taggedPlayerIds: Array.isArray(meta.playerIds) ? meta.playerIds.filter((v) => typeof v === 'number') : [],
		playerEventId: num(meta.playerEventId) > 0 ? meta.playerEventId : null,
	})
	// A profile picture taken in game becomes the player's profile picture straight away.
	if (type === IMAGE_TYPE.ProfileThumbnail) {
		updateAccount(req.accountId, { profileImage: image.ImageName })
		pushProfile(req.accountId)
	}
	res.json({ ImageName: image.ImageName })
})

/** The image named in a JSON body, if it is the caller's; otherwise answers for it and returns null. */
function ownImage(req, res) {
	const name = typeof req.body?.ImageName === 'string' ? req.body.ImageName : ''
	if (!name) {
		res.status(400).json({ error: 'ImageName is required' })
		return null
	}
	const image = byName(name)
	if (!image) {
		res.status(404).end()
		return null
	}
	if (image.PlayerId !== req.accountId) {
		res.status(403).json({ error: 'Not your image' })
		return null
	}
	return image
}

/** Removes a photo: its record, its cheers and its file. */
export function deleteImage(image) {
	db.prepare('DELETE FROM images WHERE id = ?').run(image.Id)
	db.prepare('DELETE FROM image_cheers WHERE image_id = ?').run(image.Id)
	rmSync(join(IMAGE_DIR, image.ImageName), { force: true })
}

export const imageById = (id) => byId(id)

/** Makes a photo public (1) or private (0). */
export function setImageAccessibility(image, accessibility) {
	db.prepare('UPDATE images SET accessibility = ? WHERE id = ?').run(accessibility, image.Id)
}

/** '.png' or '.jpg' for the bytes of a PNG or JPEG, else null. The game (Unity) can show only those two. */
export function gameImageExtension(bytes) {
	if (!Buffer.isBuffer(bytes) || bytes.length < 4) return null
	if (bytes.readUInt32BE(0) === 0x89504e47) return '.png'
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg'
	return null
}

images.post('/api/images/v1/deletesaved', requireAccount, (req, res) => {
	const image = ownImage(req, res)
	if (!image) return
	deleteImage(image)
	res.json({ success: true })
})

images.post('/api/images/v2/modifyaccessibility', requireAccount, (req, res) => {
	const accessibility = req.body?.Accessibility
	if (accessibility !== 0 && accessibility !== 1) return res.status(400).json({ error: 'Accessibility must be 0 or 1' })
	const image = ownImage(req, res)
	if (!image) return
	if (image.AccessibilityLocked) return res.status(403).json({ error: 'Accessibility is locked' })
	db.prepare('UPDATE images SET accessibility = ? WHERE id = ?').run(accessibility, image.Id)
	res.json({ success: true })
})

images.post('/api/images/v1/modifydescription', requireAccount, (req, res) => {
	const raw = req.body?.Description ?? null
	if (raw !== null && typeof raw !== 'string') return res.status(400).json({ error: 'Description must be a string' })
	const image = ownImage(req, res)
	if (!image) return
	db.prepare('UPDATE images SET description = ? WHERE id = ?').run(raw === null || raw.trim() === '' ? null : raw, image.Id)
	res.json({ success: true })
})

// ---- the photo feeds ----

images.get('/api/images/v2/named', (_req, res) => res.json([]))

// A room's photo wall: public photos taken there. sort=1 is most cheered; filter is an image type.
images.get('/api/images/v4/room/:roomId(\\d+)', (req, res) => {
	const sort = Number.parseInt(String(req.query.sort ?? '0'), 10) || 0
	const filter = Number.parseInt(String(req.query.filter ?? '0'), 10) || 0
	const { skip, take } = page(req)
	let list = db.prepare('SELECT * FROM images WHERE room_id = ? AND accessibility = 1').all(Number(req.params.roomId)).map(toSaved)
	if (filter > 0) list = list.filter((img) => img.Type === filter)
	res.json(list.sort(sort === 1 ? mostCheered : newestFirst).slice(skip, skip + take))
})

/** A player's photos: their private ones too when they are the one asking. */
function photosOf(req, playerId, sort) {
	const own = req.accountId === playerId
	const { skip, take } = page(req)
	return db.prepare('SELECT * FROM images WHERE player_id = ?').all(playerId).map(toSaved)
		.filter((img) => isPhoto(img) && (own || img.Accessibility === 1))
		.sort(sort === 1 ? mostCheered : newestFirst)
		.slice(skip, skip + take)
		.map(toListed)
}

images.get('/api/images/v4/player/:playerId(\\d+)', optionalAccount, (req, res) => res.json(photosOf(req, Number(req.params.playerId), 0)))
images.get('/api/images/v5/player/:playerId(\\d+)', optionalAccount, (req, res) =>
	res.json(photosOf(req, Number(req.params.playerId), Number.parseInt(String(req.query.sort ?? '0'), 10) || 0)))

// A profile's feed: photos the player took, and public ones they are tagged in.
images.get('/api/images/v3/feed/player/:playerId(\\d+)', optionalAccount, (req, res) => {
	const playerId = Number(req.params.playerId)
	const own = req.accountId === playerId
	const { skip, take } = page(req)
	const list = db.prepare(`SELECT * FROM images WHERE player_id = ? OR EXISTS (SELECT 1 FROM json_each(images.tagged_player_ids) WHERE value = ?)`)
		.all(playerId, playerId).map(toSaved)
		.filter((img) => isPhoto(img) && (img.Accessibility === 1 || (own && img.PlayerId === playerId)))
		.sort(newestFirst)
	res.json(list.slice(skip, skip + take).map(toListed))
})

// The watch's slideshow of recent public photos.
images.get('/api/images/v1/slideshow', (req, res) => {
	const asked = Number.parseInt(String(req.query.take ?? ''), 10)
	const take = asked > 0 ? Math.min(asked, SLIDESHOW_MAX) : SLIDESHOW_TAKE
	const list = db.prepare('SELECT * FROM images WHERE accessibility = 1 AND type = ? ORDER BY id DESC LIMIT ?').all(IMAGE_TYPE.ShareCamera, take).map(toSaved)
	res.json({
		Images: list.map((img) => ({
			SavedImageId: img.Id, ImageName: img.ImageName, Username: getAccount(img.PlayerId)?.username ?? `Player${img.PlayerId}`,
			RoomName: img.RoomId != null ? getRoomById(img.RoomId)?.Name ?? null : null, RoomId: img.RoomId, SavedImageType: img.Type,
			PlayerEventId: img.PlayerEventId, Accessibility: img.Accessibility, PlayerIds: img.TaggedPlayerIds,
		})),
		ValidTill: new Date(Date.now() + 2 * 60_000).toISOString(),
	})
})

// Public photos by id, in the order asked.
images.get('/api/images/v5/bulk', (req, res) => {
	const ids = idsOf(req, 'ids')
	const found = new Map(ids.length
		? db.prepare(`SELECT * FROM images WHERE accessibility = 1 AND id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => [r.id, toSaved(r)])
		: [])
	res.json(ids.map((id) => found.get(id)).filter(Boolean))
})

images.get('/api/images/v6', (req, res) => {
	const name = String(req.query.name ?? '')
	if (!name) return res.status(400).json({ error: 'name is required' })
	const image = byName(name)
	if (!image) return res.status(404).end()
	res.json(image)
})

// One photo by id: public ones to anyone, private ones to their owner.
images.get('/api/images/v6/:id(\\d+)', optionalAccount, (req, res) => {
	const image = byId(Number(req.params.id))
	if (!image || (image.Accessibility !== 1 && image.PlayerId !== req.accountId)) return res.status(404).end()
	res.json(image)
})

// ---- cheers and reports ----

images.post('/api/images/v1/cheer', requireAccount, (req, res) => {
	const imageId = req.body?.SavedImageId
	if (typeof imageId === 'number') {
		db.prepare(`INSERT INTO image_cheers (player_id, image_id, cheered, created_at) VALUES (?, ?, ?, ?)
			ON CONFLICT(player_id, image_id) DO UPDATE SET cheered = excluded.cheered`).run(req.accountId, imageId, req.body.Cheer === true ? 1 : 0, now())
		const count = db.prepare('SELECT COUNT(*) AS n FROM image_cheers WHERE image_id = ? AND cheered = 1').get(imageId).n
		db.prepare('UPDATE images SET cheer_count = ? WHERE id = ?').run(count, imageId)
	}
	res.json({ success: true })
})

// Which of these photos the caller has cheered.
images.all('/api/images/v5/cheered/bulk', requireAccount, (req, res) => {
	const ids = idsOf(req, 'id')
	const cheered = new Set(ids.length
		? db.prepare(`SELECT image_id FROM image_cheers WHERE player_id = ? AND cheered = 1 AND image_id IN (${ids.map(() => '?').join(',')})`)
			.all(req.accountId, ...ids).map((r) => r.image_id)
		: [])
	res.json(ids.map((id) => ({ SavedImageId: id, IsCheered: cheered.has(id) })))
})

images.post('/api/images/v1/:id(\\d+)/report', requireAccount, (req, res) => {
	const image = byId(Number(req.params.id))
	if (!image) return res.status(404).json({ success: false, error: 'No such image' })
	db.prepare('INSERT INTO reports (reporter_id, reported_id, image_id, created_at) VALUES (?, ?, ?, ?)').run(req.accountId, image.PlayerId, image.Id, now())
	res.json({ success: true, error: '' })
})

// ---- photo tagging: whether others can tag you in photos (a bare number) ----

const TAGGING_KEY = 'playerPhotoTaggingSetting'
const taggingOf = (playerId) => {
	const n = Number.parseInt(String(db.prepare('SELECT value FROM player_settings WHERE account_id = ? AND key = ?').get(playerId, TAGGING_KEY)?.value ?? ''), 10)
	return Number.isNaN(n) ? 0 : n
}

images.get('/api/players/v1/playerPhotoTaggingSetting', requireAccount, (req, res) => res.json(taggingOf(req.accountId)))
images.put('/api/players/v1/playerPhotoTaggingSetting', requireAccount, (req, res) => {
	const raw = req.body?.Setting ?? req.body?.setting ?? field(req, 'Setting')
	const n = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw ?? '').trim(), 10)
	if (Number.isNaN(n)) return res.json(taggingOf(req.accountId))
	db.prepare('INSERT INTO player_settings (account_id, key, value) VALUES (?, ?, ?) ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value')
		.run(req.accountId, TAGGING_KEY, String(n))
	res.json(n)
})
