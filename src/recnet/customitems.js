// Custom avatar items: player-made clothing (a design on a base item, like a custom shirt). Making,
// editing, deleting, search, the creator's list and reports. Ported from RecFlare's api avatar routes and
// custom-avatar-items-db (MIT, djdevin). Accessibility 0 is private: only the creator sees those.
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Router } from 'express'
import { COACH_ID } from '../accounts.js'
import { db, now } from '../db.js'
import { multipart, optionalAccount, requireAccount } from './common.js'
import { IMAGE_DIR } from './img.js'

export const customItems = Router()

const CUSTOM_SHIRT = 105 // outfit type
const MAX_PRICE = 1000
const MAX_UPLOAD = 20 * 1024 * 1024
const SEARCH_MAX_TAKE = 200
const BULK_CAP = 100

/**
 * How a custom item is bought, as /api/items/purchaseInfos answers it: by its guid, in tokens. Ported from RecFlare's
 * toItemPurchaseInfo (MIT, djdevin).
 */
export const purchaseInfoOf = (item) => ({
	ItemId: { itemType: 3, itemId: item.CustomAvatarItemId },
	PurchaseMethodId: { Type: 1, NumberId: null, Guid: item.CustomAvatarItemId },
	Prices: [{ CurrencyType: 2, Price: item.Price, StorefrontSaleData: { SalePercent: 0, SaleStartDate: null, SaleEndDate: null } }],
	NewUntil: null, AvailableAt: item.CreatedAt, AvailableUntil: null, CanBeGifted: true, CanApplySubscriberDiscount: false, SubscribersOnly: false,
	IsFeatured: item.IsFeatured === true,
})

/**
 * A stored item as the game reads it. A published one carries its PurchaseInfo: the store's search asks for it
 * (includePurchaseInfos) and buys from it, and with it null (as RecFlare leaves it) a shirt on sale couldn't be bought.
 */
export function toCustomItem(r) {
	const item = { CurrentSaves: [], Tags: [], CustomBadgeMetadata: null, ...JSON.parse(r.data), RankingContext: null }
	item.PurchaseInfo = item.Accessibility !== 0 ? purchaseInfoOf(item) : null
	return item
}
const parse = toCustomItem

export function getCustomItem(id) {
	const r = db.prepare('SELECT data FROM custom_avatar_items WHERE id = ?').get(id)
	return r ? parse(r) : null
}

function store(item) {
	const { PurchaseInfo: _p, ...stored } = item
	db.prepare(`INSERT INTO custom_avatar_items (id, creator_id, accessibility, outfit_type, price, is_featured, name_lower, description_lower, created_at, data)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET accessibility = excluded.accessibility, price = excluded.price,
		is_featured = excluded.is_featured, name_lower = excluded.name_lower, description_lower = excluded.description_lower, data = excluded.data`).run(
		item.CustomAvatarItemId, item.CreatorAccountId, item.Accessibility, item.OutfitType, item.Price, item.IsFeatured ? 1 : 0,
		(item.Name ?? '').toLowerCase(), (item.Description ?? '').toLowerCase(), item.CreatedAt, JSON.stringify(stored),
	)
	return getCustomItem(item.CustomAvatarItemId)
}

const fail = (res, status, message) => res.status(status).json({ Value: null, Success: false, Error: message, error_id: null })
const done = (res, item) => res.json({ Value: item, Success: true, Error: null, error_id: null })

/** Quest builds load a separate asset bundle, under quest/. */
function forTarget(items, target) {
	if (String(target ?? '').trim() !== '2') return items
	const quest = (name) => (name === null || !name.endsWith('.assetbundle') ? name : name.startsWith('quest/') ? name : 'quest/' + name)
	return items.map((item) => ({ ...item, CurrentSaves: item.CurrentSaves.map((s) => ({ ...s, UnityAsset: quest(s.UnityAsset), UnityAsset2: quest(s.UnityAsset2) })) }))
}

// ---- feature switches ----

customItems.get('/api/customAvatarItems/v1/isCreationAllowedForAccount', (_req, res) => res.json({ success: true, value: null }))
customItems.get(['/api/customAvatarItems/v1/isCreationEnabled', '/api/customAvatarItems/v1/isRenderingEnabled'], (_req, res) => res.json(true))
customItems.get('/api/customAvatarItems/v1/minPriceForPublicItem', (_req, res) => res.json(100))
customItems.post('/api/customAvatarItems/GetCustomAvatarItemCurrentSavesForLegacyAvatarItems', (_req, res) => res.json({ customAvatarItemSavesByAvatarItemDesc: {} }))

// ---- making, editing, deleting ----

// Multipart: a `metadata` JSON string (Name, BaseAvatarItemId, BaseAvatarItemColor, and optionally
// Description, Price, Accessibility), a `thumbnailImage` file and a `design` file.
customItems.post('/api/customAvatarItems/v1', requireAccount, async (req, res) => {
	const form = await multipart(req)
	if (!form) return fail(res, 400, 'metadata is required')
	let meta
	try {
		meta = JSON.parse(form.text('metadata'))
	} catch {
		return fail(res, 400, form.text('metadata') ? 'metadata is not valid JSON' : 'metadata is required')
	}
	if (!meta || typeof meta !== 'object') return fail(res, 400, 'metadata must be a JSON object')
	if (typeof meta.Name !== 'string' || !meta.Name.trim()) return fail(res, 400, 'Name is required')
	if (typeof meta.BaseAvatarItemId !== 'number') return fail(res, 400, 'BaseAvatarItemId is required')
	if (typeof meta.BaseAvatarItemColor !== 'string') return fail(res, 400, 'BaseAvatarItemColor is required')
	if (meta.Price !== undefined && meta.Price !== null) {
		if (!Number.isInteger(meta.Price)) return fail(res, 400, 'Price must be an integer')
		if (meta.Price < 0) return fail(res, 400, 'Price must be >= 0')
		if (meta.Price > MAX_PRICE) return fail(res, 400, `Price must be <= ${MAX_PRICE}`)
	}
	const thumb = form.fileNamed('thumbnailImage')
	const design = form.fileNamed('design')
	if (!thumb) return fail(res, 400, 'thumbnailImage is required')
	if (!design) return fail(res, 400, 'design is required')
	if (thumb.size > MAX_UPLOAD) return fail(res, 413, `thumbnailImage exceeds the ${MAX_UPLOAD}-byte upload limit`)
	if (design.size > MAX_UPLOAD) return fail(res, 413, `design exceeds the ${MAX_UPLOAD}-byte upload limit`)

	const id = randomUUID()
	const prefix = `avatar-item/${new Date().toISOString().slice(0, 10)}/${id}`
	const files = { [`${prefix}-thumb.png`]: thumb, [`${prefix}-design.png`]: design }
	for (const [name, file] of Object.entries(files)) {
		const path = join(IMAGE_DIR, name)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, Buffer.from(await file.arrayBuffer()))
	}
	const at = now()
	done(res, store({
		CustomAvatarItemId: id, CreatorAccountId: req.accountId, Name: meta.Name, Description: typeof meta.Description === 'string' ? meta.Description : '',
		Price: typeof meta.Price === 'number' ? meta.Price : 0, Accessibility: typeof meta.Accessibility === 'number' ? meta.Accessibility : 0,
		ForceCannotPublish: false, IsFeatured: false, IsRecRoomApproved: false, BaseAvatarItemId: meta.BaseAvatarItemId,
		BaseAvatarItemColor: meta.BaseAvatarItemColor, DesignFilename: `${prefix}-design.png`, ThumbnailImageFilename: `${prefix}-thumb.png`,
		CreatedAt: at, ModifiedAt: at, PreviewOrientation: 0, OutfitType: CUSTOM_SHIRT, CurrentSaves: [], Tags: [], CustomBadgeMetadata: null,
		RankedEntityId: id, RankingContext: null,
	}))
})

/** The item, if the caller made it; otherwise answers for it and returns null. */
function ownItem(req, res) {
	const item = getCustomItem(req.params.id)
	if (!item) {
		fail(res, 404, 'No such item')
		return null
	}
	if (item.CreatorAccountId !== req.accountId) {
		fail(res, 403, 'Not your item')
		return null
	}
	return item
}

const ID = ':id([0-9a-fA-F-]{36})'

customItems.put(`/api/customAvatarItems/v1/${ID}`, requireAccount, (req, res) => {
	const item = ownItem(req, res)
	if (!item) return
	const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : null
	if (!body) return fail(res, 400, 'A JSON body is required')
	const patch = {}
	for (const [key, kind] of [['Name', 'string'], ['Description', 'string'], ['Price', 'integer'], ['Accessibility', 'integer']]) {
		const v = body[key]
		if (v === null || v === undefined) continue
		if (kind === 'string' ? typeof v !== 'string' : !Number.isInteger(v)) return fail(res, 400, `${key} must be ${kind === 'string' ? 'a string' : 'an integer'}`)
		patch[key] = v
	}
	if (patch.Name !== undefined && !patch.Name.trim()) return fail(res, 400, 'Name must not be blank')
	if (patch.Price !== undefined && patch.Price < 0) return fail(res, 400, 'Price must be >= 0')
	if (patch.Price !== undefined && patch.Price > MAX_PRICE) return fail(res, 400, `Price must be <= ${MAX_PRICE}`)
	done(res, store({ ...item, ...patch, ModifiedAt: now() }))
})

customItems.delete(`/api/customAvatarItems/v1/${ID}`, requireAccount, (req, res) => {
	const item = ownItem(req, res)
	if (!item) return
	db.prepare('DELETE FROM custom_avatar_items WHERE id = ?').run(item.CustomAvatarItemId)
	for (const name of [item.ThumbnailImageFilename, item.DesignFilename]) if (name) rmSync(join(IMAGE_DIR, name), { force: true })
	done(res, item)
})

customItems.post(`/api/customAvatarItems/v1/${ID}/report`, requireAccount, (req, res) => {
	const item = getCustomItem(req.params.id)
	if (!item) return res.status(404).json({ success: false, error: 'No such item' })
	const category = Number(req.body?.ReportCategory)
	db.prepare('INSERT INTO reports (reporter_id, reported_id, custom_avatar_item_id, category, details, created_at) VALUES (?, ?, ?, ?, ?, ?)')
		.run(req.accountId, item.CreatorAccountId, item.CustomAvatarItemId, Number.isInteger(category) ? category : 0, typeof req.body?.Details === 'string' ? req.body.Details : null, now())
	res.json({ success: true, error: '' })
})

// ---- browsing ----

const publicList = (extra = '', args = [], limit = 50) =>
	db.prepare(`SELECT data FROM custom_avatar_items WHERE accessibility != 0 ${extra} ORDER BY created_at DESC, id LIMIT ?`).all(...args, limit).map(parse)

customItems.get('/api/customAvatarItems/v1/featured', (_req, res) => res.json(publicList('AND is_featured = 1')))
customItems.get('/api/customAvatarItems/v1/hot', (_req, res) => res.json(publicList()))

// Words match name, description or the exact id; filters by outfit type, Coach's items, creator and price.
customItems.get('/api/customAvatarItems/v1/search', (req, res) => {
	const int = (name) => {
		const n = Number.parseInt(String(req.query[name] ?? ''), 10)
		return Number.isInteger(n) ? n : undefined
	}
	const take = Math.min(Math.max(int('take') ?? 50, 0), SEARCH_MAX_TAKE)
	const skip = Math.max(int('skip') ?? 0, 0)
	if (take === 0) return res.json([])
	const where = ['accessibility != 0']
	const args = []
	const needle = String(req.query.searchQuery ?? '').trim()
	if (needle) {
		const like = '%' + needle.toLowerCase().replace(/[\\%_]/g, (ch) => '\\' + ch) + '%'
		where.push("(name_lower LIKE ? ESCAPE '\\' OR description_lower LIKE ? ESCAPE '\\' OR lower(id) = ?)")
		args.push(like, like, needle.toLowerCase())
	}
	const types = [req.query.outfitTypes].flat().filter((v) => v !== undefined).map((v) => Number.parseInt(v, 10)).filter(Number.isInteger)
	if (types.length) {
		where.push(`outfit_type IN (${types.map(() => '?').join(',')})`)
		args.push(...types)
	}
	const coach = String(req.query.includeCoachItems ?? '').toLowerCase()
	if (coach === 'true' || coach === 'false') {
		where.push(coach === 'true' ? 'creator_id = ?' : 'creator_id != ?')
		args.push(COACH_ID)
	}
	if (int('creatorAccountId') !== undefined) {
		where.push('creator_id = ?')
		args.push(int('creatorAccountId'))
	}
	if (int('minPrice') !== undefined) {
		where.push('price >= ?')
		args.push(int('minPrice'))
	}
	if (int('maxPrice') !== undefined) {
		where.push('price <= ?')
		args.push(int('maxPrice'))
	}
	const items = db.prepare(`SELECT data FROM custom_avatar_items WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`).all(...args, take, skip).map(parse)
	res.json(forTarget(items, req.query.unityAssetTarget))
})

// Several by id: public ones, and the caller's own private ones.
customItems.post('/api/customAvatarItems/v1/bulk', requireAccount, (req, res) => {
	const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}
	const key = Object.keys(body).find((k) => k.toLowerCase() === 'customavataritemids')
	const ids = [req.query.customAvatarItemIds, key === undefined ? undefined : body[key]].flat().filter((v) => typeof v === 'string')
		.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean)
	if (ids.length > BULK_CAP) return res.json([])
	const found = new Map(ids.length ? db.prepare(`SELECT data FROM custom_avatar_items WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(parse).map((i) => [i.CustomAvatarItemId, i]) : [])
	const visible = ids.map((id) => found.get(id)).filter((i) => i && (i.Accessibility !== 0 || i.CreatorAccountId === req.accountId))
	const targetKey = Object.keys(body).find((k) => k.toLowerCase() === 'unityassettarget')
	res.json(forTarget(visible, req.query.unityAssetTarget ?? (targetKey ? body[targetKey] : undefined)))
})

// A creator's items: their private ones too when they are the one asking.
customItems.get('/api/customAvatarItems/v2/fromCreator/:accountId(\\d+)', optionalAccount, (req, res) => {
	const creator = Number(req.params.accountId)
	const items = db.prepare('SELECT data FROM custom_avatar_items WHERE creator_id = ? AND (accessibility != 0 OR ?) ORDER BY created_at DESC, id')
		.all(creator, req.accountId === creator ? 1 : 0).map(parse)
	res.json({ Results: items, TotalResults: items.length })
})
