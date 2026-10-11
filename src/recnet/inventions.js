// Inventions: Maker Pen creations saved, published, shared, cheered and bought. Ported from RecFlare's
// api avatar routes and inventions-db (MIT, djdevin).
//
// The invention's data file is uploaded first through Storage (FileType 5, into the CDN's invention
// folder); saving then names that file. The record the client reads is kept whole in the data column.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { say } from '../log.js'
import { getAccountByUsername } from '../accounts.js'
import { db, now } from '../db.js'
import { optionalAccount, requireAccount } from './common.js'
import { CDN_DIR } from './files.js'

export const inventions = Router()

const PERMISSION = { unassigned: 0, limitedoneuseonly: 10, disallowkeylock: 15, useonly: 20, editandsave: 40, publish: 60, charge: 80, unlimited: 100 }
const ACCESSIBILITY = { private: 0, public: 1, unlisted: 2 }
const TAG_TYPE = { custom: 0, auto: 2 }
const TAG_RESULT = { success: 0, rejected: 1 }
const MAX_PRICE = 1000
const TOP_TODAY_MS = 24 * 60 * 60 * 1000

// ---- rules ----

const length = (s) => [...s].length
function nameProblem(name) {
	if (length(name) < 3) return 'Invention names must be at least 3 characters.'
	if (length(name) > 24) return 'Invention names can be at most 24 characters.'
	if (!/^[A-Za-z0-9 :-]+$/.test(name)) return 'Invention names can only contain letters, numbers, spaces, dashes and colons.'
	return null
}
const descriptionProblem = (d) => (length(d) > 512 ? 'Invention descriptions can be at most 512 characters.' : null)
const longDescriptionProblem = (d) => (length(d) > 4096 ? 'Invention long descriptions can be at most 4096 characters.' : null)
function tagProblem(tag) {
	if (tag.length > 15) return 'Invention tags can be at most 15 characters.'
	if (!/^[a-z]+$/.test(tag)) return 'Invention tags can only contain letters.'
	return null
}

function permissionLevel(value) {
	const key = String(value).trim().toLowerCase().replace(/_/g, '')
	if (key in PERMISSION) return PERMISSION[key]
	const n = Number.parseInt(String(value).trim(), 10)
	return Number.isNaN(n) ? undefined : n
}

/** Auto tags then custom ones, lower-cased and de-duplicated. */
function normalizeTags(autoTags, customTags) {
	const tags = []
	const seen = new Set()
	for (const [list, type] of [[autoTags, TAG_TYPE.auto], [customTags, TAG_TYPE.custom]]) {
		for (const raw of list) {
			const tag = raw.trim().toLowerCase()
			if (!tag || seen.has(tag)) continue
			seen.add(tag)
			tags.push({ Tag: tag, Type: type })
		}
	}
	return tags
}

const strings = (v) => (Array.isArray(v) ? v.filter((t) => typeof t === 'string') : [])

/** A tags request ({ AutoTags, CustomTags }) as tags, or rejected wholesale if any tag breaks the rules. */
function requestedTags(request) {
	if (typeof request !== 'object' || request === null) return null
	const autoTags = strings(request.AutoTags)
	const customTags = strings(request.CustomTags)
	const rejected = [...autoTags, ...customTags].some((raw) => {
		const tag = raw.trim().toLowerCase()
		return tag !== '' && tagProblem(tag) !== null
	})
	return rejected ? { tags: [], tagResult: TAG_RESULT.rejected } : { tags: normalizeTags(autoTags, customTags), tagResult: TAG_RESULT.success }
}

// ---- storage ----

const parse = (r) => JSON.parse(r.data)

export function getInvention(id) {
	const r = db.prepare('SELECT data FROM inventions WHERE id = ?').get(id)
	return r ? parse(r) : null
}

/** Writes the record and its searchable copies. */
function store(inv) {
	db.prepare(`INSERT INTO inventions (id, creator_id, is_published, is_featured, hide_from_player, accessibility, creation_room_id, created_at, data)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET is_published = excluded.is_published, is_featured = excluded.is_featured,
		hide_from_player = excluded.hide_from_player, accessibility = excluded.accessibility, data = excluded.data`).run(
		inv.InventionId, inv.CreatorPlayerId, inv.IsPublished ? 1 : 0, inv.IsFeatured ? 1 : 0, inv.HideFromPlayer ? 1 : 0, inv.Accessibility,
		inv.CreationRoomId, inv.CreatedAt, JSON.stringify(inv),
	)
	return inv
}
const write = (inv) => store({ ...inv, ModifiedAt: now() })

const blobName = (filename) => (filename.toLowerCase().endsWith('.inv') ? filename : `${filename}.inv`)

/** The SHA-256 (base64) of the uploaded invention file, or null if it isn't here. */
function blobHash(name) {
	const path = join(CDN_DIR, 'invention', name)
	if (!path.startsWith(join(CDN_DIR, 'invention')) || !existsSync(path)) return null
	return createHash('sha256').update(readFileSync(path)).digest('base64')
}

function createInvention(creatorId, input) {
	const id = (db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM inventions').get().next)
	const at = now()
	const blob = blobName(input.inventionDataFilename)
	const inv = {
		InventionId: id, ReplicationId: randomUUID(), CreatorPlayerId: creatorId, Name: input.name?.trim() || 'Untitled',
		Description: input.description?.trim() || 'No description yet', ImageName: input.imageName ?? '', CurrentVersionNumber: 1,
		CurrentVersion: {
			InventionId: id, ReplicationId: randomUUID(), VersionNumber: 1, BlobName: blob, BlobHash: blobHash(blob),
			InstantiationCost: input.instantiationCost ?? 0, LightsCost: input.lightsCost ?? 0, ChipsCost: input.chipsCost ?? 0,
			CloudVariablesCost: input.cloudVariablesCost ?? 0, AICost: input.aiCost ?? 0,
			...(input.hasBetaContent === undefined ? {} : { HasBetaContent: input.hasBetaContent }),
		},
		Accessibility: ACCESSIBILITY.private, IsPublished: false, IsFeatured: false, ModifiedAt: at, CreatedAt: at, FirstPublishedAt: null,
		CreationRoomId: input.creationRoomId ?? 0, NumPlayersHaveUsedInRoom: 0, NumDownloads: 0, CheerCount: 0,
		CreatorPermission: PERMISSION.unlimited, GeneralPermission: PERMISSION.unlimited, IsAGInvention: false, IsCertifiedInvention: false,
		Price: 0, AllowTrial: true, HideFromPlayer: false, ReferencedInventions: input.referencedInventions ?? [],
		...(input.referencedUnityAssetIds === undefined ? {} : { ReferencedUnityAssetIds: input.referencedUnityAssetIds }),
		...(input.ugcVersion === undefined ? {} : { UgcVersion: input.ugcVersion }),
		...(input.longDescription ? { LongDescription: input.longDescription } : {}),
		...(input.displayMetadataJson ? { DisplayMetadataJson: input.displayMetadataJson } : {}),
		...(typeof input.convertedFromInventionId === 'number' ? { ConvertedFromInventionId: input.convertedFromInventionId } : {}),
		...(input.tags?.length ? { Tags: input.tags } : {}),
	}
	return store(inv)
}

const newestFirst = (a, b) => b.CreatedAt.localeCompare(a.CreatedAt) || b.InventionId - a.InventionId
// Published, not hidden, not unlisted: what feeds and search show.
const VISIBLE = 'is_published = 1 AND hide_from_player = 0 AND accessibility <> 2'

function byIds(ids) {
	if (!ids.length) return []
	const found = new Map(db.prepare(`SELECT data FROM inventions WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(parse).map((i) => [i.InventionId, i]))
	return ids.map((id) => found.get(id)).filter(Boolean)
}

const ownedIds = (accountId) => db.prepare('SELECT invention_id FROM owned_inventions WHERE account_id = ? ORDER BY acquired_at, invention_id').all(accountId).map((r) => r.invention_id)

/** What v9 clients (and the "mine" list) read: published-and-private reads as public, plus a few extra fields. */
function v9(inv) {
	return {
		InventionId: inv.InventionId, ReplicationId: inv.ReplicationId, CreatorPlayerId: inv.CreatorPlayerId, Name: inv.Name, Description: inv.Description,
		ImageName: inv.ImageName, UgcVersion: inv.UgcVersion ?? 1, CurrentVersionNumber: inv.CurrentVersionNumber, LatestVersionNumber: inv.CurrentVersionNumber,
		Accessibility: inv.IsPublished && inv.Accessibility === ACCESSIBILITY.private ? ACCESSIBILITY.public : inv.Accessibility, ForceCannotPublish: false,
		ModifiedAt: inv.ModifiedAt, CreatedAt: inv.CreatedAt, FirstPublishedAt: inv.FirstPublishedAt, CreationRoomId: inv.CreationRoomId,
		NumPlayersHaveUsedInRoom: inv.NumPlayersHaveUsedInRoom, NumDownloads: inv.NumDownloads, CheerCount: inv.CheerCount,
		CreatorPermission: inv.CreatorPermission, GeneralPermission: inv.GeneralPermission, IsAGInvention: inv.IsAGInvention,
		IsCertifiedInvention: inv.IsCertifiedInvention, IsRecRoomApproved: false, AllowTrial: inv.AllowTrial, Price: inv.Price,
		HideFromPlayer: inv.HideFromPlayer, DisplayMetadataJson: inv.DisplayMetadataJson ?? null,
	}
}

const saveResult = (inv) => ({ Status: 0, Invention: inv, InventionVersion: inv.CurrentVersion })

function saveResultV9(inv, tags, tagResult = TAG_RESULT.success) {
	const v = inv.CurrentVersion
	return {
		Value: {
			Status: 0, Invention: v9(inv),
			InventionVersion: {
				InventionId: v.InventionId, ReplicationId: v.ReplicationId, VersionNumber: v.VersionNumber, HasBetaContent: v.HasBetaContent ?? false,
				InstantiationCost: v.InstantiationCost, LightsCost: v.LightsCost, ChipsCost: v.ChipsCost, CloudVariablesCost: v.CloudVariablesCost,
				BlobName: v.BlobName, BlobHash: v.BlobHash, CreatedAt: inv.CreatedAt, UgcAccessibility: null, ReferencedInventions: inv.ReferencedInventions,
				ReferencedUnityAssetIds: inv.ReferencedUnityAssetIds ?? [],
			},
			TagsResponse: { Result: tagResult, Tags: tags.map((t) => t.Tag) },
		},
		Success: true, Error: null, error_id: null,
	}
}
const failV9 = (message) => ({ Value: null, Success: false, Error: message, error_id: null })
const deleteResult = (error = null) => ({ Value: null, Success: error === null, Error: error, error_id: null })

function setCheer(playerId, inventionId, cheer) {
	db.prepare(`INSERT INTO invention_cheers (player_id, invention_id, cheered, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(player_id, invention_id) DO UPDATE SET cheered = excluded.cheered`).run(playerId, inventionId, cheer ? 1 : 0, now())
	const count = db.prepare('SELECT COUNT(*) AS n FROM invention_cheers WHERE invention_id = ? AND cheered = 1').get(inventionId).n
	store({ ...getInvention(inventionId), CheerCount: count })
}

// ---- request helpers ----

const page = (req, take = 100) => [Number.parseInt(String(req.query.skip ?? '0'), 10) || 0, Number.parseInt(String(req.query.take ?? take), 10) || take]
const idsOf = (req) => [req.query.id].flat().filter((v) => v !== undefined).flatMap((v) => String(v).split(','))
	.map((v) => Number.parseInt(v.trim(), 10)).filter((n) => !Number.isNaN(n))

/**
 * The invention, if the caller made it. Otherwise answers in the given style ('error' JSON or the v9
 * envelope) and returns null.
 */
function own(req, res, id, style = 'error') {
	const reject = (status, message) => {
		if (style === 'v9') res.status(status === 401 ? 401 : 200).json(failV9(message))
		else if (style === 'delete') res.status(status === 401 ? 401 : 200).json(deleteResult(message))
		else if (status === 404) res.status(404).end()
		else res.status(status).json({ error: message })
		return null
	}
	if (req.accountId == null) return reject(401, 'Unauthorized')
	if (!Number.isInteger(id)) return reject(400, 'inventionId is required')
	const inv = getInvention(id)
	if (!inv) return reject(404, 'No such invention')
	if (inv.CreatorPlayerId !== req.accountId) return reject(403, 'Not your invention')
	return inv
}

/** Builds and stores a new invention from a save body; { rejection } if it can't be saved. */
function saveFromBody(creatorId, body) {
	const str = (v) => (typeof v === 'string' ? v : undefined)
	const num = (v) => (typeof v === 'number' ? v : undefined)
	const filename = str(body.inventionDataFilename)?.trim()
	if (!filename) return { rejection: 'inventionDataFilename is required' }
	// A name the rules don't allow is tidied rather than refused: the game has already uploaded the
	// invention, and failing the save loses it (a holotar save was refused this way).
	let name = str(body.name)?.trim()
	if (name && nameProblem(name)) {
		name = Array.from(name.replace(/[^A-Za-z0-9 :-]/g, '').replace(/\s+/g, ' ').trim()).slice(0, 24).join('').trim()
		if (Array.from(name).length < 3) name = 'Invention'
	}
	const problem = str(body.description) === undefined ? null : descriptionProblem(body.description)
	if (problem) return { rejection: problem }
	const requested = requestedTags(body.tagsRequest) ?? { tags: [], tagResult: TAG_RESULT.success }
	const invention = createInvention(creatorId, {
		inventionDataFilename: filename, name, description: str(body.description), imageName: str(body.imageName),
		instantiationCost: num(body.instantiationCost), lightsCost: num(body.lightsCost), chipsCost: num(body.chipsCost),
		cloudVariablesCost: num(body.cloudVariablesCost), aiCost: num(body.aiCost), creationRoomId: num(body.creationRoomId),
		referencedInventions: Array.isArray(body.referencedInventions) ? body.referencedInventions.filter((v) => typeof v === 'number') : undefined,
		ugcVersion: num(body.ugcVersion), hasBetaContent: typeof body.hasBetaContent === 'boolean' ? body.hasBetaContent : undefined,
		referencedUnityAssetIds: Array.isArray(body.referencedUnityAssetIds) ? body.referencedUnityAssetIds.filter((v) => typeof v === 'string') : undefined,
		longDescription: str(body.longDescription), displayMetadataJson: str(body.displayMetadataJson), convertedFromInventionId: num(body.convertedFromInventionId),
		tags: requested.tags,
	})
	return { invention, ...requested }
}

// ---- reading ----

inventions.get('/api/inventions/v1', (req, res) => {
	const id = Number.parseInt(String(req.query.inventionId ?? ''), 10)
	if (Number.isNaN(id)) return res.status(400).json({ error: 'inventionId is required' })
	const inv = getInvention(id)
	if (!inv) return res.status(404).end()
	res.json(inv)
})

// The most-used tags on public inventions: the first five pinned, twenty in all.
inventions.get('/api/inventions/v1/tagfilters', (_req, res) => {
	const counts = new Map()
	for (const inv of db.prepare(`SELECT data FROM inventions WHERE ${VISIBLE}`).all().map(parse)) {
		for (const tag of inv.Tags ?? []) counts.set(tag.Tag, (counts.get(tag.Tag) ?? 0) + 1)
	}
	const popular = [...counts.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 20).map(([tag]) => tag)
	res.json({ PinnedFilters: popular.slice(0, 5), PopularFilters: popular, TrendingFilters: null })
})

// Several by id: published ones, and the caller's own unpublished ones.
inventions.get('/api/inventions/v2/batch', optionalAccount, (req, res) =>
	res.json(byIds(idsOf(req)).filter((i) => i.IsPublished || (req.accountId != null && i.CreatorPlayerId === req.accountId))))

// Does the caller own every invention named (made or bought)? Needed before reusing them in another.
inventions.get('/api/inventions/v1/fulllineageowner', requireAccount, (req, res) => {
	const ids = [...new Set(idsOf(req))]
	const bought = new Set(ownedIds(req.accountId))
	const creators = new Map(byIds(ids).map((i) => [i.InventionId, i.CreatorPlayerId]))
	res.json(ids.every((id) => creators.get(id) === req.accountId || (creators.has(id) && bought.has(id))))
})

inventions.get('/api/inventions/v1/room', (req, res) => {
	const roomId = Number.parseInt(String(req.query.id ?? ''), 10)
	if (Number.isNaN(roomId)) return res.status(400).json({ error: 'id is required' })
	const [skip, take] = page(req)
	res.json(db.prepare(`SELECT data FROM inventions WHERE creation_room_id = ? AND ${VISIBLE}`).all(roomId).map(parse).sort(newestFirst).slice(skip, skip + take))
})

inventions.get('/api/inventions/v1/personaldetails/:inventionId(\\d+)', optionalAccount, (req, res) => {
	if (req.accountId == null) return res.json({ IsCheering: false })
	res.json({ IsCheering: !!db.prepare('SELECT 1 FROM invention_cheers WHERE player_id = ? AND invention_id = ? AND cheered = 1').get(req.accountId, Number(req.params.inventionId)) })
})

// A version's file details. Version 0 means the current one; the hash is filled in if the file arrived late.
inventions.get('/api/inventions/v1/version', (req, res) => {
	const id = Number.parseInt(String(req.query.inventionId ?? ''), 10)
	if (Number.isNaN(id)) return res.status(400).json({ error: 'inventionId is required' })
	const version = Number.parseInt(String(req.query.version ?? ''), 10)
	if (Number.isNaN(version)) return res.status(400).json({ error: 'version is required' })
	const inv = getInvention(id)
	if (!inv || (version !== 0 && inv.CurrentVersionNumber !== version)) return res.status(404).end()
	if (inv.CurrentVersion.BlobHash === null) {
		const hash = blobHash(inv.CurrentVersion.BlobName)
		if (hash !== null) store({ ...inv, CurrentVersion: { ...inv.CurrentVersion, BlobHash: hash } })
	}
	res.json(getInvention(id).CurrentVersion)
})

inventions.get('/api/inventions/v1/details', (req, res) => {
	const id = Number.parseInt(String(req.query.inventionId ?? ''), 10)
	if (Number.isNaN(id)) return res.status(400).json({ error: 'inventionId is required' })
	const inv = getInvention(id)
	if (!inv) return res.status(404).end()
	res.json({ Tags: inv.Tags ?? [] })
})

// The most bought in the last day.
inventions.get('/api/inventions/v1/toptoday', (req, res) => {
	const [skip, take] = page(req, 50)
	const counts = db.prepare('SELECT invention_id FROM owned_inventions WHERE acquired_at >= ? GROUP BY invention_id ORDER BY COUNT(*) DESC, invention_id DESC')
		.all(new Date(Date.now() - TOP_TODAY_MS).toISOString()).map((r) => r.invention_id)
	res.json(byIds(counts).filter((i) => i.IsPublished && !i.HideFromPlayer).slice(skip, skip + take))
})

inventions.get('/api/inventions/v1/featured', (req, res) => {
	const [skip, take] = page(req, 50)
	res.json(db.prepare(`SELECT data FROM inventions WHERE ${VISIBLE} AND is_featured = 1`).all().map(parse).sort(newestFirst).slice(skip, skip + take))
})

inventions.get('/api/inventions/v1/featureddormskins', (_req, res) => res.json([]))

// Published inventions by these creators (?id= is a creator here), newest first.
inventions.get('/api/inventions/v1/fromcreators', (req, res) => {
	const creators = [...new Set(idsOf(req))].slice(0, 50)
	const [skip, take] = page(req)
	if (!creators.length) return res.json([])
	res.json(db.prepare(`SELECT data FROM inventions WHERE creator_id IN (${creators.map(() => '?').join(',')}) AND is_published = 1 AND hide_from_player = 0
		ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...creators, Math.max(take, 0), Math.max(skip, 0)).map(parse).map((i) => ({ ...i, ...v9(i) })))
})

// Words match name or description; a leading @username limits it to that creator.
inventions.get('/api/inventions/v2/search', (req, res) => {
	const [skip, take] = page(req)
	const terms = String(req.query.value ?? '').trim().toLowerCase().split(/[\s+]+/).filter(Boolean)
	const where = [VISIBLE]
	const args = []
	if (terms[0]?.startsWith('@')) {
		const creator = getAccountByUsername(terms.shift().slice(1))
		if (!creator) return res.json([])
		where.push('creator_id = ?')
		args.push(creator.id)
	}
	for (const term of terms) {
		const like = '%' + term.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%'
		where.push("(lower(json_extract(data, '$.Name')) LIKE ? ESCAPE '\\' OR lower(json_extract(data, '$.Description')) LIKE ? ESCAPE '\\')")
		args.push(like, like)
	}
	res.json(db.prepare(`SELECT data FROM inventions WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
		.all(...args, Math.max(take, 0), Math.max(skip, 0)).map(parse))
})

// The caller's inventions: ones they made and ones they bought.
inventions.get('/api/inventions/v2/mine', requireAccount, (req, res) => {
	const made = db.prepare('SELECT data FROM inventions WHERE creator_id = ?').all(req.accountId).map(parse)
	const byId = new Map([...made, ...byIds(ownedIds(req.accountId))].map((i) => [i.InventionId, i]))
	res.json([...byId.values()].sort(newestFirst).map((i) => ({ ...i, ...v9(i) })))
})

// ---- saving and changing ----

/** The save body, as JSON whatever content type it came with; null if it isn't an object. */
function saveBody(req) {
	let body = req.body
	if (Buffer.isBuffer(body)) body = body.toString('utf8')
	if (typeof body === 'string') {
		try { body = JSON.parse(body) } catch { return null }
	}
	return body && typeof body === 'object' && !Array.isArray(body) ? body : null
}

function refusedSave(req, reason) {
	say('inventions', `save refused for account ${req.accountId}: ${reason} (name ${JSON.stringify(req.body?.name ?? null)})`)
	return reason
}

inventions.post('/api/inventions/v6/save', requireAccount, (req, res) => {
	const body = saveBody(req)
	if (!body) return res.status(400).json({ error: refusedSave(req, 'Invalid request body') })
	const outcome = saveFromBody(req.accountId, body)
	if (outcome.rejection) return res.status(400).json({ error: refusedSave(req, outcome.rejection) })
	res.json(saveResult(outcome.invention))
})

inventions.post('/api/inventions/v9/save', requireAccount, (req, res) => {
	const body = saveBody(req)
	if (!body) return res.json(failV9(refusedSave(req, 'Invalid request body')))
	const outcome = saveFromBody(req.accountId, body)
	res.json(outcome.rejection ? failV9(refusedSave(req, outcome.rejection)) : saveResultV9(outcome.invention, outcome.tags, outcome.tagResult))
})

// The older edit: everything in the query string.
inventions.all('/api/inventions/v1/update', optionalAccount, (req, res) => {
	const inv = own(req, res, Number.parseInt(String(req.query.inventionId ?? ''), 10))
	if (!inv) return
	const nonEmpty = (name) => {
		const v = req.query[name] === undefined ? undefined : String(req.query[name]).trim()
		return v ? v : undefined
	}
	const name = nonEmpty('name')
	const description = req.query.description === undefined ? undefined : String(req.query.description)
	const problem = (name ? nameProblem(name) : null) ?? (description === undefined ? null : descriptionProblem(description))
	if (problem) return res.status(400).json({ error: problem })
	const allowTrial = req.query.allowTrial === undefined ? undefined : /^(true|1)$/i.test(String(req.query.allowTrial))
	const permission = req.query.permission === undefined ? undefined : permissionLevel(req.query.permission)
	res.json(saveResult(write({
		...inv, Name: name ?? inv.Name, Description: description ?? inv.Description, ImageName: nonEmpty('imageName') ?? inv.ImageName,
		AllowTrial: allowTrial ?? inv.AllowTrial, GeneralPermission: permission ?? inv.GeneralPermission,
	})))
})

function publish(inv, { permissionLevel: level, accessibility, price } = {}) {
	return write({
		...inv, IsPublished: true, GeneralPermission: level ?? PERMISSION.useonly, Accessibility: accessibility ?? inv.Accessibility,
		Price: price ?? inv.Price, FirstPublishedAt: inv.FirstPublishedAt ?? now(),
	})
}

inventions.get('/api/inventions/v3/publish', optionalAccount, (req, res) => {
	const inv = own(req, res, Number.parseInt(String(req.query.inventionId ?? ''), 10))
	if (!inv) return
	const price = Number.parseInt(String(req.query.price ?? ''), 10)
	if (price > MAX_PRICE) return res.status(400).json({ error: `Price must be <= ${MAX_PRICE}` })
	res.json(saveResult(publish(inv, {
		permissionLevel: req.query.permissionLevel === undefined ? undefined : permissionLevel(req.query.permissionLevel),
		price: Number.isNaN(price) || price < 0 ? undefined : price,
	})))
})

inventions.post('/api/inventions/v1/updateprice', optionalAccount, (req, res) => {
	const inv = own(req, res, typeof req.body?.InventionId === 'number' ? req.body.InventionId : NaN)
	if (!inv) return
	const price = typeof req.body.Price === 'number' ? req.body.Price : NaN
	if (Number.isNaN(price) || price < 0) return res.status(400).json({ error: 'Price must be >= 0' })
	if (price > MAX_PRICE) return res.status(400).json({ error: `Price must be <= ${MAX_PRICE}` })
	res.json(saveResult(write({ ...inv, Price: price })))
})

inventions.post('/api/inventions/v1/settags', optionalAccount, (req, res) => {
	const inv = own(req, res, typeof req.body?.InventionId === 'number' ? req.body.InventionId : NaN)
	if (!inv) return
	const autoTags = strings(req.body.AutoTags)
	const customTags = strings(req.body.CustomTags)
	for (const raw of [...autoTags, ...customTags]) {
		const tag = raw.trim().toLowerCase()
		const problem = tag ? tagProblem(tag) : null
		if (problem) return res.status(400).json({ error: `${problem} (“${tag}”)` })
	}
	const tags = normalizeTags(autoTags, customTags)
	write({ ...inv, Tags: tags })
	res.json({ Result: 0, Tags: tags.map((t) => t.Tag) })
})

/** Name, description and long description rules for the v2 edits; the first problem, or null. */
function v2Problems(body) {
	const edited = (key) => (typeof body[key] === 'string' ? body[key] : undefined)
	const name = edited('Name')?.trim()
	return [
		name === undefined ? null : nameProblem(name),
		edited('Description') === undefined ? null : descriptionProblem(edited('Description')),
		edited('LongDescription') === undefined ? null : longDescriptionProblem(edited('LongDescription')),
	].find((p) => p !== null) ?? null
}

inventions.put('/api/inventions/v2/metadata', optionalAccount, (req, res) => {
	const body = req.body && typeof req.body === 'object' ? req.body : null
	if (!body) return res.json(failV9('Invalid request body'))
	const inv = own(req, res, typeof body.InventionId === 'number' ? body.InventionId : NaN, 'v9')
	if (!inv) return
	const problem = v2Problems(body)
	if (problem) return res.json(failV9(problem))
	const edited = (key) => (typeof body[key] === 'string' ? body[key] : undefined)
	const requested = requestedTags(body.TagsRequest)
	const updated = write({
		...inv, Name: edited('Name')?.trim() ?? inv.Name, Description: edited('Description') ?? inv.Description,
		LongDescription: edited('LongDescription') ?? inv.LongDescription, ImageName: edited('ImageName') ?? inv.ImageName, Tags: requested?.tags ?? inv.Tags,
	})
	res.json(saveResultV9(updated, updated.Tags ?? [], requested?.tagResult ?? TAG_RESULT.success))
})

inventions.post('/api/inventions/v2/update', optionalAccount, (req, res) => {
	const body = req.body && typeof req.body === 'object' ? req.body : null
	if (!body) return res.json(failV9('Invalid request body'))
	const inv = own(req, res, typeof body.InventionId === 'number' ? body.InventionId : NaN, 'v9')
	if (!inv) return
	const problem = v2Problems(body)
	if (problem) return res.json(failV9(problem))
	const edited = (key) => (typeof body[key] === 'string' ? body[key] : undefined)
	const permission = typeof body.Permission === 'number' ? body.Permission : typeof body.Permission === 'string' ? permissionLevel(body.Permission) : undefined
	const updated = write({
		...inv, GeneralPermission: permission ?? inv.GeneralPermission, AllowTrial: typeof body.AllowTrial === 'boolean' ? body.AllowTrial : inv.AllowTrial,
		Name: edited('Name')?.trim() ?? inv.Name, Description: edited('Description') ?? inv.Description,
		LongDescription: edited('LongDescription') ?? inv.LongDescription, ImageName: edited('ImageName') ?? inv.ImageName,
	})
	res.json(saveResultV9(updated, updated.Tags ?? []))
})

inventions.post('/api/inventions/v4/publish', optionalAccount, (req, res) => {
	const body = req.body && typeof req.body === 'object' ? req.body : null
	if (!body) return res.json(failV9('Invalid request body'))
	const inv = own(req, res, typeof body.InventionId === 'number' ? body.InventionId : NaN, 'v9')
	if (!inv) return
	const int = (key) => (Number.isInteger(body[key]) ? body[key] : undefined)
	const price = int('Price')
	if (price !== undefined && price > MAX_PRICE) return res.json(failV9(`Price must be <= ${MAX_PRICE}`))
	const published = publish(inv, { permissionLevel: int('Permission'), accessibility: int('Accessibility'), price: price !== undefined && price < 0 ? undefined : price })
	res.json(saveResultV9(published, published.Tags ?? []))
})

inventions.post('/api/inventions/v2/unpublish', optionalAccount, (req, res) => {
	const body = req.body && typeof req.body === 'object' ? req.body : null
	if (!body) return res.json(failV9('Invalid request body'))
	const inv = own(req, res, typeof body.InventionId === 'number' ? body.InventionId : NaN, 'v9')
	if (!inv) return
	const unpublished = write({ ...inv, IsPublished: false, Accessibility: ACCESSIBILITY.private })
	res.json(saveResultV9(unpublished, unpublished.Tags ?? []))
})

inventions.post('/api/inventions/v2/delete', optionalAccount, (req, res) => {
	const body = req.body && typeof req.body === 'object' ? req.body : null
	if (!body) return res.json(deleteResult('Invalid request body'))
	const inv = own(req, res, typeof body.InventionId === 'number' ? body.InventionId : NaN, 'delete')
	if (!inv) return
	db.prepare('DELETE FROM inventions WHERE id = ?').run(inv.InventionId)
	db.prepare('DELETE FROM invention_cheers WHERE invention_id = ?').run(inv.InventionId)
	res.json(deleteResult())
})

// ---- cheers and reports ----

inventions.post('/api/inventions/v1/cheer', requireAccount, (req, res) => {
	const id = Number(req.body?.InventionId)
	if (!Number.isInteger(id) || typeof req.body?.Cheer !== 'boolean') return res.status(400).json({ success: false, error: 'InventionId and Cheer are required' })
	if (!getInvention(id)) return res.status(404).json({ success: false, error: 'No such invention' })
	setCheer(req.accountId, id, req.body.Cheer)
	res.json({ success: true, error: '' })
})

inventions.post('/api/inventions/v2/cheer', optionalAccount, (req, res) => {
	if (req.accountId == null) return res.status(401).json(deleteResult('Unauthorized'))
	const id = req.body?.InventionId
	if (!Number.isInteger(id) || typeof req.body?.Cheer !== 'boolean') return res.json(deleteResult('InventionId and Cheer are required'))
	if (!getInvention(id)) return res.json(deleteResult('No such invention'))
	setCheer(req.accountId, id, req.body.Cheer)
	res.json(deleteResult())
})

inventions.post('/api/inventions/v1/report', requireAccount, (req, res) => {
	const id = Number(req.body?.InventionId)
	if (!Number.isInteger(id)) return res.status(400).json({ success: false, error: 'InventionId is required' })
	const inv = getInvention(id)
	if (!inv) return res.status(404).json({ success: false, error: 'No such invention' })
	const category = Number(req.body.ReportCategory)
	db.prepare('INSERT INTO reports (reporter_id, reported_id, invention_id, category, details, created_at) VALUES (?, ?, ?, ?, ?, ?)')
		.run(req.accountId, inv.CreatorPlayerId, id, Number.isInteger(category) ? category : 0, typeof req.body.Details === 'string' ? req.body.Details : null, now())
	res.json({ success: true, error: '' })
})

/** Gives a player an invention (a purchase); counts it as a download. */
export function grantInvention(accountId, inventionId) {
	db.prepare('INSERT OR IGNORE INTO owned_inventions (account_id, invention_id, acquired_at) VALUES (?, ?, ?)').run(accountId, inventionId, now())
	const downloads = db.prepare('SELECT COUNT(*) AS n FROM owned_inventions WHERE invention_id = ?').get(inventionId).n
	const inv = getInvention(inventionId)
	if (inv) store({ ...inv, NumDownloads: downloads })
}
