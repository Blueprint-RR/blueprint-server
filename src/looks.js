// Custom clothing looks: new looks ("swatches") for the game's own avatar items, made in the panel and drawn by
// the Blueprint patch. How the game's looks work is written up in Blueprint/kb/systems/avatar-items.md; in short:
//
//   an avatar item is "itemGuid,lookGuid": a prefab (the shape) and a look, and a look is one Material. That
//   material is a mask texture whose red, green and blue areas are filled with four colours (_Base_Col, _Red_Col,
//   _Green_Col, _Blue_Col), an optional logo (_DecalTex, tinted by _DecalColor), and cloth normal/gloss maps.
//
// So a custom look is a new lookGuid on an existing item:
//
//   recolour   the base look's material exactly as it is (mask, normal map, gloss, logo), with other colours
//   custom     the same, plus any of its textures replaced with your own (a new mask, a new logo, a normal map...)
//
//   here    a row + textures, listed in the avatar item catalogue (so it is gifted, sold, owned and worn as usual)
//   patch   reads GET /blueprint/looks/v1, tells the game the new lookGuid exists (pointing at the base look's
//           assets), and when an avatar wears it hands the game a copy of the base material with these changes
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { DATA_DIR, staticJson } from './config.js'
import { db } from './db.js'
import { catalog } from './recnet/catalog.js'
import { baseUrl } from './recnet/common.js'

/** slot -> the shader property the patch sets it on */
export const LOOK_SLOTS = { base: '_BaseMap', decal: '_DecalTex', normal: '_BumpMap', spec: '_SpecGlossMap', emission: '_EmissionMap' }
/** the colours a look has, in the order the builders show them */
export const LOOK_COLOURS = {
	_Base_Col: 'Base (where the mask is black)', _Red_Col: 'Red area', _Green_Col: 'Green area', _Blue_Col: 'Blue area',
	_DecalColor: 'Logo', _Emission_Col: 'Glow',
}
const dir = join(DATA_DIR, 'looks')
export const LOOK_TEMPLATE_DIR = join(DATA_DIR, 'look-templates') // the game's own masks and logos (tools/kb/export_look_bases.py --textures)
const MAX_TEXTURE = 16 * 1024 * 1024

// What every look in the game is made of (tools/kb/export_look_bases.py): desc -> { m, s, c, t, d, e }
const bases = staticJson('look-bases.json')
/** The game's own avatar items (everything in the catalogue that isn't one of ours). */
const builtIn = catalog.avatarItems.slice()
const builtInByDesc = new Map(builtIn.map((i) => [i.AvatarItemDesc, i]))
const itemOf = (desc) => desc.split(',')[0]
// the look half exactly as the game keys it (some end in a comma); '' when it is the item's default look
const lookOf = (desc) => {
	const look = desc.slice(desc.indexOf(',') + 1)
	return /^,*$/.test(look) ? '' : look
}
// A look whose assets the game can load in place of a default look's (which has none of its own): one of the same
// item if there is one, else any.
const loadable = builtIn.filter((i) => bases[i.AvatarItemDesc] && lookOf(i.AvatarItemDesc) !== '')
const loadableFor = (item) => lookOf((loadable.find((i) => itemOf(i.AvatarItemDesc) === item) ?? loadable[0]).AvatarItemDesc)

const hex = (rgb) => '#' + rgb.map((x) => Math.max(0, Math.min(255, Math.round(x * 255))).toString(16).padStart(2, '0')).join('')
const rgb = (h) => [1, 3, 5].map((i) => Math.round((parseInt(h.slice(i, i + 2), 16) / 255) * 10000) / 10000)

/** A base look as the builders see it: its name, its colours as #rrggbb, which textures it has. */
function baseView(item) {
	const b = bases[item.AvatarItemDesc]
	return {
		desc: item.AvatarItemDesc, item: itemOf(item.AvatarItemDesc), name: item.FriendlyName || '(unnamed)', rarity: item.Rarity ?? 0,
		material: b.m, shader: b.s, colors: Object.fromEntries(Object.entries(b.c).map(([k, v]) => [k, hex(v)])),
		textures: b.t, decal: b.d ?? null, glow: b.e ?? 0,
		templates: Object.fromEntries(Object.entries(b.t).filter(([, name]) => existsSync(join(LOOK_TEMPLATE_DIR, name + '.png')))),
	}
}

/** Looks a custom one can start from. text: part of a name; item: every look ("swatch") of that one item. */
export function searchLookBases({ text = '', item = '', limit = 60 } = {}) {
	const q = String(text).trim().toLowerCase()
	const out = []
	for (const i of builtIn) {
		if (!bases[i.AvatarItemDesc]) continue // from a later version of the game than this build
		if (item ? itemOf(i.AvatarItemDesc) !== item : q && !i.FriendlyName.toLowerCase().includes(q)) continue
		out.push(baseView(i))
		if (out.length >= limit) break
	}
	return out
}

const texturePath = (guid, slot) => join(dir, guid, slot + '.png')

function toLook(row) {
	const textures = {}
	for (const slot of Object.keys(LOOK_SLOTS)) {
		const path = texturePath(row.guid, slot)
		textures[slot] = existsSync(path) ? Math.round(statSync(path).mtimeMs) : null
	}
	const options = JSON.parse(row.options)
	const base = builtInByDesc.get(row.base_desc)
	return {
		guid: row.guid, desc: itemOf(row.base_desc) + ',' + row.guid, name: row.name, kind: row.kind, baseDesc: row.base_desc,
		base: base && bases[row.base_desc] ? baseView(base) : null, // null: the game item it was made from is gone from the catalogue
		colors: JSON.parse(row.colors), decal: options.decal ?? null, glow: options.glow ?? null,
		itemType: row.item_type, rarity: row.rarity, enabled: row.enabled === 1,
		createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, textures,
	}
}

export const listLooks = () => db.prepare('SELECT * FROM custom_looks ORDER BY created_at, guid').all().map(toLook)
export const getLook = (guid) => {
	const row = db.prepare('SELECT * FROM custom_looks WHERE guid = ?').get(String(guid))
	return row ? toLook(row) : null
}

/** Keeps the avatar item catalogue (what can be gifted, sold and owned) in step with the table. */
function syncCatalog() {
	catalog.avatarItems.length = 0
	catalog.avatarItems.push(...builtIn)
	for (const look of listLooks()) {
		if (!look.enabled) continue
		catalog.avatarItems.push({ AvatarItemDesc: look.desc, AvatarItemType: look.itemType, FriendlyName: look.name, Tooltip: '', Rarity: look.rarity })
	}
}
syncCatalog()

const isColour = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v)

function check({ name, colors, decal, glow, rarity }) {
	if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 60)) return 'Give the look a name (up to 60 characters).'
	if (colors !== undefined) {
		if (!colors || typeof colors !== 'object' || Array.isArray(colors)) return 'Colours are a list of name and #rrggbb.'
		for (const [k, v] of Object.entries(colors)) if (!(k in LOOK_COLOURS) || !isColour(v)) return 'A colour is #rrggbb, for one of: ' + Object.keys(LOOK_COLOURS).join(', ') + '.'
	}
	if (decal !== undefined && decal !== null && !(Array.isArray(decal) && decal.length === 4 && decal.every((x) => isNumber(x) && Math.abs(x) <= 100))) return "The logo's placement is four numbers: scale x, scale y, offset x, offset y."
	if (glow !== undefined && glow !== null && !(isNumber(glow) && glow >= 0 && glow <= 20)) return 'Glow strength is a number from 0 to 20.'
	if (rarity !== undefined && !Number.isInteger(rarity)) return 'Rarity is a whole number.'
	return null
}

/** A new look for the item baseDesc belongs to, starting as a copy of that look. Returns { look } or { error }. */
export function createLook({ name, kind = 'recolor', baseDesc, colors, createdBy = '' }) {
	const error = check({ name, colors })
	if (error) return { error }
	if (kind !== 'recolor' && kind !== 'custom') return { error: 'A look is either a recolour or a custom one.' }
	const base = builtInByDesc.get(baseDesc)
	if (!base || !bases[baseDesc]) return { error: "Pick one of the game's own looks to start from." }
	const guid = randomUUID()
	const now = new Date().toISOString()
	// it starts with the base look's own colours, so nothing changes until a colour is changed
	const start = { ...baseView(base).colors, ...(colors ?? {}) }
	db.prepare('INSERT INTO custom_looks (guid, name, kind, base_desc, colors, options, item_type, rarity, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
		.run(guid, name.trim(), kind, baseDesc, JSON.stringify(start), '{}', base.AvatarItemType ?? 0, base.Rarity ?? 0, createdBy, now, now)
	syncCatalog()
	return { look: getLook(guid) }
}

export function updateLook(guid, { name, colors, decal, glow, rarity, enabled }) {
	const look = getLook(guid)
	if (!look) return { error: 'No such look.' }
	const error = check({ name, colors, decal, glow, rarity })
	if (error) return { error }
	const options = {}
	const nextDecal = decal === undefined ? look.decal : decal
	const nextGlow = glow === undefined ? look.glow : glow
	if (nextDecal) options.decal = nextDecal
	if (nextGlow !== null) options.glow = nextGlow
	db.prepare('UPDATE custom_looks SET name = ?, colors = ?, options = ?, rarity = ?, enabled = ?, updated_at = ? WHERE guid = ?').run(
		name === undefined ? look.name : name.trim(), JSON.stringify(colors === undefined ? look.colors : { ...look.colors, ...colors }), JSON.stringify(options),
		rarity ?? look.rarity, enabled === undefined ? (look.enabled ? 1 : 0) : enabled ? 1 : 0, new Date().toISOString(), guid)
	syncCatalog()
	return { look: getLook(guid) }
}

/** Removes the look and its textures. Players who own it keep the row; the game falls back to the item's default look. */
export function deleteLook(guid) {
	if (!getLook(guid)) return false
	db.prepare('DELETE FROM custom_looks WHERE guid = ?').run(guid)
	rmSync(join(dir, guid), { recursive: true, force: true })
	syncCatalog()
	return true
}

const isPng = (bytes) => bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47
const isJpeg = (bytes) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8

/** Stores one texture (PNG or JPEG) of a custom look. A recolour keeps the base look's textures, so it takes none. */
export function saveLookTexture(guid, slot, bytes) {
	const look = getLook(guid)
	if (!look) return 'No such look.'
	if (!(slot in LOOK_SLOTS)) return 'There is no texture slot called that.'
	if (look.kind !== 'custom') return "A recolour keeps the item's own textures. Make a custom look to change them."
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'Choose an image first.'
	if (bytes.length > MAX_TEXTURE) return 'That image is over 16 MB.'
	if (!isPng(bytes) && !isJpeg(bytes)) return 'That has to be a PNG or JPEG image.'
	mkdirSync(join(dir, guid), { recursive: true })
	writeFileSync(texturePath(guid, slot), bytes)
	db.prepare('UPDATE custom_looks SET updated_at = ? WHERE guid = ?').run(new Date().toISOString(), guid)
	return null
}

export function deleteLookTexture(guid, slot) {
	if (!getLook(guid) || !(slot in LOOK_SLOTS)) return false
	try { unlinkSync(texturePath(guid, slot)) } catch { return false }
	db.prepare('UPDATE custom_looks SET updated_at = ? WHERE guid = ?').run(new Date().toISOString(), guid)
	return true
}

export function sendLookTexture(res, guid, slot) {
	const path = texturePath(String(guid), String(slot))
	if (!/^[0-9a-f-]{36}$/.test(String(guid)) || !(slot in LOOK_SLOTS) || !existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', 'image/png')
	res.setHeader('Content-Length', statSync(path).size)
	res.setHeader('Cache-Control', 'no-store')
	createReadStream(path).pipe(res)
}

// ---- what the patch reads. No sign-in: nothing here is secret, and the patch asks before the game has logged in ----

export const looksFeed = Router()

looksFeed.get('/v1', (req, res) => {
	const root = baseUrl(req) + '/blueprint/looks/v1/'
	res.setHeader('Cache-Control', 'no-store')
	res.json(listLooks().filter((l) => l.enabled).map((l) => ({
		Guid: l.guid, Name: l.name, ItemGuid: itemOf(l.baseDesc), BaseGuid: lookOf(l.baseDesc), // BaseGuid '' = the item's default look
		LoadGuid: lookOf(l.baseDesc) || loadableFor(itemOf(l.baseDesc)), // the look whose assets stand in while ours is built
		Colors: Object.fromEntries(Object.entries(l.colors).map(([k, v]) => [k, rgb(v)])),
		Decal: l.decal, Glow: l.glow,
		Textures: Object.fromEntries(Object.entries(LOOK_SLOTS).filter(([slot]) => l.textures[slot] !== null)
			.map(([slot, property]) => [property, root + l.guid + '/' + slot + '?v=' + l.textures[slot]])),
	})))
})

looksFeed.get('/v1/:guid/:slot', (req, res) => sendLookTexture(res, req.params.guid, req.params.slot))
