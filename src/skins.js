// Custom equipment skins: skins that don't exist in Rec Room, made in the panel and drawn by the Blueprint
// patch. How the game's own skins work is written up in Blueprint/kb/systems/equipment-skins.md; in short, a skin
// is an id plus materials for a tool's named parts, the watch lists whatever skins the server says a player
// owns, and the game finds a skin's object by its id. So a custom skin is:
//
// What it starts from is either one of the game's own skins for that tool, or the tool as it is with NO skin on
// (base_guid ''): the default item. The catalogue also lists a few skins from later versions of the game that
// this build doesn't have; those can't be a base (the game has nothing to copy), and a skin that was made from
// one is treated as starting from the default item.
//
//   here    a row (id, name, which tool, which built-in skin it is modelled on) and up to four textures,
//           listed in the equipment catalogue like any other skin (so it can be gifted, sold, owned, favourited)
//   patch   reads GET /blueprint/skins/v1, and when the game asks for one of these ids builds the skin from the
//           built-in one it is modelled on (same meshes and attachments) with these textures on its materials
//
// A skin can also bring its own MODELS: a tool takes meshes by part name ("MakerPen", "Bucket_LOD0"...), so an OBJ
// uploaded for a part replaces that part's mesh. static/skin-tools.json (tools/kb/export_skin_bases.py) lists every
// tool's parts; the game's own models are under data/skin-templates/meshes, to edit or to preview.
//
// The textures are the ones Rec Room's tool shader takes: colour (_BaseMap), normal map (_BumpMap),
// specular + gloss (_SpecGlossMap) and, optionally, glow (_EmissionMap). A slot left empty keeps the base skin's.
// One more is not a shader texture of its own: the TEAM COLOUR AREA (tint). The tool shader reads the colour
// texture's transparency as "how much of the holder's team colour goes here" (the default Maker Pen's orange parts),
// so a plain picture, opaque everywhere, turns the whole tool team-coloured the moment it is picked up. The area is
// kept as its own grey picture (white = tinted) and the patch puts it into the colour texture's transparency. A skin
// with its own colour texture and no area of its own gets the one of what it starts from.
import { randomUUID } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { DATA_DIR, staticJson } from './config.js'
import { db } from './db.js'
import { catalog } from './recnet/catalog.js'
import { baseUrl } from './recnet/common.js'

/** slot -> the shader property the patch sets it on */
export const SKIN_SLOTS = { base: '_BaseMap', normal: '_BumpMap', spec: '_SpecGlossMap', emission: '_EmissionMap', tint: '_BlueprintTint' }
const TEMPLATE_DIR = join(DATA_DIR, 'skin-templates')
const dir = join(DATA_DIR, 'skins')
const MAX_TEXTURE = 16 * 1024 * 1024
const MAX_MODEL = 12 * 1024 * 1024
const MAX_VERTICES = 200000
export const SKIN_MODEL_DIR = join(DATA_DIR, 'skin-templates', 'meshes')
// { tools: { prefabName: [{ name, skinned, mesh, materials }] }, skins: { builtInGuid: { partName: mesh } },
//   known: [guids this build has], defaults: { prefabName: { key, slots } } }
const skinTools = staticJson('skin-tools.json')
const inBuild = new Set(skinTools.known ?? [])

/** The built-in skins (everything in the catalogue that isn't one of ours). */
const builtIn = catalog.equipment.slice()
const builtInByGuid = new Map(builtIn.map((e) => [e.ModificationGuid, e]))
/** The game's skins a custom one can start from: the ones this build of the game actually has. */
const usable = (guid) => builtInByGuid.has(guid) && (inBuild.size === 0 || inBuild.has(guid))
export const builtInSkins = () => builtIn.filter((e) => usable(e.ModificationGuid))
const toolNames = new Set(builtIn.map((e) => e.PrefabName))
/** Where a base's own textures are under data/skin-templates: the skin's guid, or the tool's folder for the default item. */
export const skinTemplateKey = (prefabName, baseGuid) => (baseGuid ? baseGuid : skinTools.defaults?.[prefabName]?.key ?? null)

const texturePath = (guid, slot) => join(dir, guid, slot + '.png')
const modelPath = (guid, index) => join(dir, guid, 'mesh-' + index + '.obj')
// (these two are used while the module is still loading, by the catalogue sync below: they have to be up here)
const attachmentModelPath = (guid, id) => join(dir, guid, 'att-' + id + '.obj')
const attachmentTexturePath = (guid, id) => join(dir, guid, 'att-' + id + '.png')
const rigPath = (guid, index) => join(dir, guid, 'mesh-' + index + '.rig.json')
const rigOf = (mesh) => (mesh && existsSync(join(SKIN_MODEL_DIR, mesh.slice(0, -4) + '.rig.json')) ? mesh.slice(0, -4) + '.rig.json' : null)

/** The parts of the tool a skin is for: name, whether it is animated (skinned), how many materials it has, and
 *  the game's own model for it under this base skin (a file in SKIN_MODEL_DIR, or null). */
export function skinParts(prefabName, baseGuid) {
	const own = skinTools.skins[baseGuid] ?? {}
	return (skinTools.tools[prefabName] ?? []).map((p, index) => {
		const mesh = own[p.name] ?? p.mesh
		// an animated part's rig (which bone each point follows): the base skin's model's, else the tool's own
		return { index, name: p.name, skinned: p.skinned, materials: p.materials, model: mesh && existsSync(join(SKIN_MODEL_DIR, mesh)) ? mesh : null,
			rig: p.skinned ? rigOf(mesh) ?? rigOf(p.mesh) : null,
			matrix: p.matrix ?? null, under: p.under ?? null } // where it sits on the tool, and the attachment set it belongs to (if any)
	})
}

/** The tool's own attachment sets (a ball's cat ears, a pen's gears) as the builder draws them: which are on under
 *  this base skin, and each one's models with where they sit. */
export function skinExtras(prefabName, baseGuid) {
	const actions = skinTools.actions?.[baseGuid] ?? {}
	return Object.entries(skinTools.extras?.[prefabName] ?? {}).map(([name, set]) => ({
		name,
		on: actions[name] === 1 ? true : actions[name] === 2 ? false : set.active !== false,
		meshes: (set.meshes ?? []).filter((m) => m.mesh && existsSync(join(SKIN_MODEL_DIR, m.mesh))).map((m) => ({ model: m.mesh, matrix: m.matrix ?? null })),
	}))
}

function toSkin(row) {
	const textures = {}
	for (const slot of Object.keys(SKIN_SLOTS)) {
		const path = texturePath(row.guid, slot)
		textures[slot] = existsSync(path) ? Math.round(statSync(path).mtimeMs) : null // when it was last changed, or null
	}
	// its own models, by part name: when each was last changed
	const models = {}
	const rigs = []
	;(skinTools.tools[row.prefab_name] ?? []).forEach((part, index) => {
		const path = modelPath(row.guid, index)
		if (!existsSync(path)) return
		models[part.name] = Math.round(statSync(path).mtimeMs)
		if (existsSync(rigPath(row.guid, index))) rigs.push(part.name)
	})
	return {
		// '' = the default item (also when the skin it was made from isn't in this build of the game)
		guid: row.guid, name: row.name, prefabName: row.prefab_name, baseGuid: usable(row.base_guid) ? row.base_guid : '', rarity: row.rarity,
		enabled: row.enabled === 1, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, textures, models, rigs,
		attachments: attachmentsView(row.guid, JSON.parse(row.attachments ?? '[]')), objects: JSON.parse(row.objects ?? '{}'),
	}
}

export const listSkins = () => db.prepare('SELECT * FROM custom_skins ORDER BY created_at, guid').all().map(toSkin)
export const getSkin = (guid) => {
	const row = db.prepare('SELECT * FROM custom_skins WHERE guid = ?').get(String(guid))
	return row ? toSkin(row) : null
}

/** Keeps the equipment catalogue (what can be gifted, sold and owned) in step with the table. */
function syncCatalog() {
	catalog.equipment.length = 0
	catalog.equipment.push(...builtIn)
	for (const skin of listSkins()) {
		if (!skin.enabled) continue
		catalog.equipment.push({ PrefabName: skin.prefabName, ModificationGuid: skin.guid, FriendlyName: skin.name, Tooltip: '', Rarity: skin.rarity })
	}
}
syncCatalog()

export const isCustomSkin = (guid) => !builtInByGuid.has(guid) && getSkin(guid) !== null

function check({ name, baseGuid }) {
	if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 60)) return 'Give the skin a name (up to 60 characters).'
	if (baseGuid !== undefined && baseGuid !== '' && !usable(baseGuid)) return builtInByGuid.has(baseGuid) ? "That skin is from a later version of Rec Room than this build, so there is nothing to start from. Pick another, or the default item." : "Pick the default item or one of the game's own skins to start from."
	return null
}

/** A new skin for a tool, starting from one of the game's skins (which says what tool it is for) or, with baseGuid ''
 *  and the tool's prefabName, from the default item. Returns { skin } or { error }. */
export function createSkin({ name, baseGuid = '', prefabName, createdBy = '' }) {
	const error = check({ name, baseGuid })
	if (error) return { error }
	if (baseGuid === '' && !toolNames.has(prefabName)) return { error: 'Pick the tool the skin is for.' }
	const base = baseGuid === '' ? { PrefabName: prefabName, Rarity: 0 } : builtInByGuid.get(baseGuid)
	const guid = randomUUID()
	const now = new Date().toISOString()
	db.prepare('INSERT INTO custom_skins (guid, name, prefab_name, base_guid, rarity, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)')
		.run(guid, name.trim(), base.PrefabName, baseGuid, base.Rarity ?? 0, createdBy, now, now)
	syncCatalog()
	return { skin: getSkin(guid) }
}

/** prefabName: the item the skin is for. Changing it starts the skin from that item's default look (its textures and
 *  attachments stay; a replacement of the old item's own model goes, since it was for that shape). */
export function updateSkin(guid, { name, baseGuid, rarity, enabled, prefabName }) {
	let skin = getSkin(guid)
	if (!skin) return { error: 'No such skin.' }
	const error = check({ name, baseGuid })
	if (error) return { error }
	if (prefabName !== undefined && prefabName !== skin.prefabName) {
		if (!toolNames.has(prefabName)) return { error: 'Pick the item the skin is for.' }
		;(skinTools.tools[skin.prefabName] ?? []).forEach((_, index) => { rmSync(modelPath(guid, index), { force: true }); rmSync(rigPath(guid, index), { force: true }) })
		db.prepare("UPDATE custom_skins SET prefab_name = ?, base_guid = '', objects = '{}', updated_at = ? WHERE guid = ?").run(prefabName, new Date().toISOString(), guid)
		skin = getSkin(guid)
		if (baseGuid !== undefined && baseGuid !== '' && builtInByGuid.get(baseGuid)?.PrefabName !== prefabName) baseGuid = ''
	}
	if (baseGuid && builtInByGuid.get(baseGuid).PrefabName !== skin.prefabName) return { error: 'That skin is for a different tool.' }
	if (rarity !== undefined && !Number.isInteger(rarity)) return { error: 'Rarity is a whole number.' }
	db.prepare('UPDATE custom_skins SET name = ?, base_guid = ?, rarity = ?, enabled = ?, updated_at = ? WHERE guid = ?').run(
		name === undefined ? skin.name : name.trim(), baseGuid ?? skin.baseGuid, rarity ?? skin.rarity,
		enabled === undefined ? (skin.enabled ? 1 : 0) : enabled ? 1 : 0, new Date().toISOString(), guid)
	syncCatalog()
	return { skin: getSkin(guid) }
}

/** Removes the skin and its textures. Players who own it keep the row; the game just has nothing to draw for it. */
export function deleteSkin(guid) {
	if (!getSkin(guid)) return false
	db.prepare('DELETE FROM custom_skins WHERE guid = ?').run(guid)
	rmSync(join(dir, guid), { recursive: true, force: true })
	syncCatalog()
	return true
}

const isPng = (bytes) => bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47
const isJpeg = (bytes) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8

/** Stores one texture. PNG or JPEG (Unity loads either from the bytes; the file is kept as sent). */
export function saveSkinTexture(guid, slot, bytes) {
	if (!getSkin(guid)) return 'No such skin.'
	if (!(slot in SKIN_SLOTS)) return 'There is no texture slot called that.'
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'Choose an image first.'
	if (bytes.length > MAX_TEXTURE) return 'That image is over 16 MB.'
	if (!isPng(bytes) && !isJpeg(bytes)) return 'That has to be a PNG or JPEG image.'
	mkdirSync(join(dir, guid), { recursive: true })
	writeFileSync(texturePath(guid, slot), bytes)
	db.prepare('UPDATE custom_skins SET updated_at = ? WHERE guid = ?').run(new Date().toISOString(), guid)
	return null
}

export function deleteSkinTexture(guid, slot) {
	if (!getSkin(guid) || !(slot in SKIN_SLOTS)) return false
	try { unlinkSync(texturePath(guid, slot)) } catch { return false }
	db.prepare('UPDATE custom_skins SET updated_at = ? WHERE guid = ?').run(new Date().toISOString(), guid)
	return true
}

/** How many corners and faces an OBJ has, or null when it isn't one. */
function objCounts(text) {
	let vertices = 0, faces = 0
	for (const line of text.split('\n')) {
		if (line.startsWith('v ')) vertices++
		else if (line.startsWith('f ')) faces++
	}
	return vertices >= 3 && faces >= 1 ? { vertices, faces } : null
}

/** Gives an uploaded model the rig of the game's own: every point follows the bone(s) the nearest old point followed.
 *  So a model made by editing the game's keeps its moving parts (a Maker Pen's trigger), and a new shape moves with
 *  whatever it sits closest to. -> { bindposes, bones: 4 per point, weights: 4 per point } for the OBJ's points in order. */
function transferRig(objText, rig) {
	const old = rig.positions, count = old.length / 3
	const bones = [], weights = []
	for (const line of objText.split('\n')) {
		if (!line.startsWith('v ')) continue
		const [x, y, z] = line.trim().split(/\s+/).slice(1, 4).map(Number)
		let best = 0, bestDistance = Infinity
		for (let i = 0; i < count; i++) {
			const dx = old[i * 3] - x, dy = old[i * 3 + 1] - y, dz = old[i * 3 + 2] - z, d = dx * dx + dy * dy + dz * dz
			if (d < bestDistance) { bestDistance = d; best = i }
		}
		bones.push(...rig.bones.slice(best * 4, best * 4 + 4))
		weights.push(...(rig.weights ? rig.weights.slice(best * 4, best * 4 + 4) : [1, 0, 0, 0]))
	}
	return { bindposes: rig.bindposes, bones, weights }
}

/** The box a model fills: { min, max, size } of its "v" lines, or null. */
function objBox(text) {
	const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
	for (const line of text.split('\n')) {
		if (!line.startsWith('v ')) continue
		const p = line.trim().split(/\s+/).slice(1, 4).map(Number)
		for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k] }
	}
	return Number.isFinite(min[0]) ? { min, max, size: max.map((x, k) => x - min[k]) } : null
}

/** A model made to sit where the game's does: turned in quarter turns so its longest side runs along the game model's
 *  longest side (and so on), sized so it is as long as the game's, and moved so the two share a middle. Models come at
 *  any size (a shipping container is metres long, a Maker Pen a hand's length); unfitted, one is drawn at its own. */
function fitObj(text, target) {
	const own = objBox(text)
	if (!own || !target) return text
	const order = (size) => [0, 1, 2].sort((a, b) => size[b] - size[a]) // axes, longest first
	const from = order(own.size), to = order(target.size)
	// which of the model's axes each of ours takes, and with what sign: a rotation, never a mirror image
	const source = [0, 0, 0], sign = [1, 1, 1]
	for (let i = 0; i < 3; i++) source[to[i]] = from[i]
	const parity = (p) => ((p[0] > p[1]) + (p[0] > p[2]) + (p[1] > p[2])) % 2
	if (parity(source) === 1) sign[to[2]] = -1 // an odd swap alone would mirror it: flip its shortest side to make it a turn
	const turn = (p) => [0, 1, 2].map((k) => p[source[k]] * sign[k])
	const longest = Math.max(...own.size) || 1
	const scale = Math.max(...target.size) / longest
	const centre = turn(own.min.map((x, k) => (x + own.max[k]) / 2)), goal = target.min.map((x, k) => (x + target.max[k]) / 2)
	const num = (x) => String(Math.round(x * 1e6) / 1e6)
	return text.split('\n').map((line) => {
		if (line.startsWith('v ')) {
			const parts = line.trim().split(/\s+/), p = turn(parts.slice(1, 4).map(Number))
			return 'v ' + p.map((x, k) => num((x - centre[k]) * scale + goal[k])).join(' ')
		}
		if (line.startsWith('vn ')) return 'vn ' + turn(line.trim().split(/\s+/).slice(1, 4).map(Number)).map(num).join(' ')
		return line
	}).join('\n')
}

const gameModelBox = (file) => {
	try { return file ? objBox(readFileSync(join(SKIN_MODEL_DIR, file), 'utf8')) : null } catch { return null }
}

/** Stores a model (Wavefront OBJ) for one part of the skin's tool. allLods: also for the part's other detail levels
 *  ("Bucket_LOD0" -> LOD1, LOD2), so the tool doesn't turn back into the old shape from a distance. fit: turn, size and
 *  place it like the game's own model of that part. Returns an error or null. */
export function saveSkinModel(guid, partName, bytes, { allLods = false, fit = false } = {}) {
	const skin = getSkin(guid)
	if (!skin) return 'No such skin.'
	const parts = skinParts(skin.prefabName, skin.baseGuid)
	const part = parts.find((p) => p.name === partName)
	if (!part) return parts.length ? 'That tool has no part called that.' : "This tool's shape can't be changed: the game only lets its skins change materials."
	if (part.skinned && !part.rig) return "That part is animated, and its rig hasn't been exported on the server's PC (tools/kb/export_skin_bases.py)."
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'Choose a model first.'
	if (bytes.length > MAX_MODEL) return 'That model is over 12 MB.'
	const counts = bytes.includes(0) ? null : objCounts(bytes.toString('utf8'))
	if (!counts) return 'That has to be a Wavefront OBJ model (export it as .obj from Blender or any modelling program).'
	if (counts.vertices > MAX_VERTICES) return 'That model has ' + counts.vertices + ' points; keep it under ' + MAX_VERTICES + '.'
	if (fit) {
		const target = gameModelBox(part.model)
		if (!target) return "The game's model of that part hasn't been exported on the server's PC, so there is nothing to fit yours to. Import it without fitting."
		bytes = Buffer.from(fitObj(bytes.toString('utf8'), target), 'utf8')
	}
	const stem = (name) => name.replace(/_?LOD\d+$/i, '')
	const targets = allLods ? parts.filter((p) => (!p.skinned || p.rig) && stem(p.name) === stem(part.name) && (p === part || /LOD\d+$/i.test(p.name))) : [part]
	mkdirSync(join(dir, guid), { recursive: true })
	for (const t of targets) {
		writeFileSync(modelPath(guid, t.index), bytes)
		if (t.skinned) writeFileSync(rigPath(guid, t.index), JSON.stringify(transferRig(bytes.toString('utf8'), JSON.parse(readFileSync(join(SKIN_MODEL_DIR, t.rig), 'utf8')))))
		else rmSync(rigPath(guid, t.index), { force: true })
	}
	db.prepare('UPDATE custom_skins SET updated_at = ? WHERE guid = ?').run(new Date().toISOString(), guid)
	return null
}

export function deleteSkinModel(guid, partName) {
	const skin = getSkin(guid)
	const part = skin && skinParts(skin.prefabName, skin.baseGuid).find((p) => p.name === partName)
	if (!part) return false
	try { unlinkSync(modelPath(guid, part.index)) } catch { return false }
	rmSync(rigPath(guid, part.index), { force: true })
	db.prepare('UPDATE custom_skins SET updated_at = ? WHERE guid = ?').run(new Date().toISOString(), guid)
	return true
}

export function sendSkinModel(res, guid, partName, { rig = false } = {}) {
	const skin = /^[0-9a-f-]{36}$/.test(String(guid)) ? getSkin(guid) : null
	const part = skin && skinParts(skin.prefabName, skin.baseGuid).find((p) => p.name === String(partName))
	const path = part ? (rig ? rigPath : modelPath)(skin.guid, part.index) : ''
	if (!part || !existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', 'text/plain; charset=utf-8')
	res.setHeader('Content-Length', statSync(path).size)
	res.setHeader('Cache-Control', 'no-store')
	createReadStream(path).pipe(res)
}

/** The team colour area of what a skin starts from (data/skin-templates, where the export tool has been run), or null. */
function baseTintPath(skin) {
	const key = skinTemplateKey(skin.prefabName, skin.baseGuid)
	const path = key ? join(TEMPLATE_DIR, key, 'tint.png') : ''
	return path && existsSync(path) ? path : null
}

/** inherit: for the tint slot, a skin without its own gets the one of what it starts from (what the patch is sent). */
export function sendSkinTexture(res, guid, slot, { inherit = false } = {}) {
	let path = texturePath(String(guid), String(slot))
	if (!/^[0-9a-f-]{36}$/.test(String(guid)) || !(slot in SKIN_SLOTS)) return res.status(404).end()
	if (!existsSync(path) && inherit && slot === 'tint') {
		const skin = getSkin(guid)
		path = (skin && baseTintPath(skin)) ?? path
	}
	if (!existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', 'image/png') // (a JPEG is told apart by its bytes; nothing here reads the header)
	res.setHeader('Content-Length', statSync(path).size)
	res.setHeader('Cache-Control', 'no-store')
	createReadStream(path).pipe(res)
}

// ---- the skin's scene: its own extra models (attachments), and the tool's own attachment sets ----
//
// The game's skins can carry extra models (a Maker Pen's steampunk gears): objects on the tool, switched on by the
// skin. A custom skin can switch those on or off (objects), and bring models of its own (attachments), each placed
// with a position, rotation and scale in the tool's own space: the same space its exported model is in, so what the
// panel's preview shows is where it sits in game.

const MAX_ATTACHMENTS = 24
const LOOKS = ['skin', 'own', 'color'] // wears the skin's colour texture / its own picture / one flat colour

const isVec3 = (v, limit) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= limit)

function readAttachments(guid) {
	const row = db.prepare('SELECT attachments, objects, prefab_name FROM custom_skins WHERE guid = ?').get(String(guid))
	return row ? { list: JSON.parse(row.attachments), objects: JSON.parse(row.objects), prefabName: row.prefab_name } : null
}
function writeAttachments(guid, list) {
	db.prepare('UPDATE custom_skins SET attachments = ?, updated_at = ? WHERE guid = ?').run(JSON.stringify(list), new Date().toISOString(), guid)
}

/** The tool's own attachment sets a skin can switch (names from the tool's prefab). */
export const skinObjectNames = (prefabName) => skinTools.objects?.[prefabName] ?? []

/** A skin's attachments as the panel sees them: with when each one's model and picture last changed. */
function attachmentsView(guid, list) {
	return list.map((a) => {
		const texture = attachmentTexturePath(guid, a.id), model = attachmentModelPath(guid, a.id)
		return { ...a, model: existsSync(model) ? Math.round(statSync(model).mtimeMs) : null, texture: existsSync(texture) ? Math.round(statSync(texture).mtimeMs) : null }
	})
}

/** A new attachment from a model (Wavefront OBJ), sitting at the tool's origin until it is moved. -> { id } or { error } */
export function addSkinAttachment(guid, bytes, name) {
	const scene = readAttachments(guid)
	if (!scene) return { error: 'No such skin.' }
	if (scene.list.length >= MAX_ATTACHMENTS) return { error: 'A skin can have up to ' + MAX_ATTACHMENTS + ' attachments.' }
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { error: 'Choose a model first.' }
	if (bytes.length > MAX_MODEL) return { error: 'That model is over 12 MB.' }
	const counts = bytes.includes(0) ? null : objCounts(bytes.toString('utf8'))
	if (!counts) return { error: 'That has to be a Wavefront OBJ model (export it as .obj from Blender or any modelling program).' }
	if (counts.vertices > MAX_VERTICES) return { error: 'That model has ' + counts.vertices + ' points; keep it under ' + MAX_VERTICES + '.' }
	const id = randomUUID().slice(0, 8)
	mkdirSync(join(dir, guid), { recursive: true })
	writeFileSync(attachmentModelPath(guid, id), bytes)
	const label = String(name ?? '').replace(/\.obj$/i, '').trim().slice(0, 40) || 'Attachment ' + (scene.list.length + 1)
	// a model far bigger or smaller than the tool starts about a third of the tool's size, sitting at its middle
	let scale = 1, position = [0, 0, 0]
	const own = objBox(bytes.toString('utf8')), tool = gameModelBox(skinParts(scene.prefabName, '').find((p) => p.model)?.model)
	if (own && tool) {
		const mine = Math.max(...own.size) || 1, theirs = Math.max(...tool.size) || 1
		if (mine > theirs * 1.5 || mine < theirs / 40) scale = Math.round((theirs / 3 / mine) * 1e5) / 1e5
		if (scale !== 1) position = own.min.map((x, k) => Math.round(((tool.min[k] + tool.max[k]) / 2 - ((x + own.max[k]) / 2) * scale) * 1e5) / 1e5)
	}
	scene.list.push({ id, name: label, position, rotation: [0, 0, 0], scale: [scale, scale, scale], look: 'color', color: '#c8ccd4', visible: true })
	writeAttachments(guid, scene.list)
	return { id }
}

/** Changes attachments in one go: [{ id, name?, position?, rotation?, scale?, look?, color?, visible? }]. -> error or null */
export function updateSkinAttachments(guid, changes) {
	const scene = readAttachments(guid)
	if (!scene) return 'No such skin.'
	if (!Array.isArray(changes)) return 'Nothing to change.'
	for (const c of changes) {
		const a = scene.list.find((x) => x.id === c?.id)
		if (!a) return 'That skin has no such attachment.'
		if (c.name !== undefined) {
			if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > 40) return 'Give the attachment a name (up to 40 characters).'
			a.name = c.name.trim()
		}
		if (c.position !== undefined) { if (!isVec3(c.position, 100)) return 'A position is three numbers.'; a.position = c.position }
		if (c.rotation !== undefined) { if (!isVec3(c.rotation, 3600)) return 'A rotation is three numbers, in degrees.'; a.rotation = c.rotation }
		if (c.scale !== undefined) { if (!isVec3(c.scale, 1000) || c.scale.some((x) => x === 0)) return 'A size is three numbers, none of them 0.'; a.scale = c.scale }
		if (c.look !== undefined) { if (!LOOKS.includes(c.look)) return 'An attachment wears the skin\'s texture, its own picture, or one colour.'; a.look = c.look }
		if (c.color !== undefined) { if (typeof c.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(c.color)) return 'A colour is #rrggbb.'; a.color = c.color.toLowerCase() }
		if (c.visible !== undefined) a.visible = c.visible === true
	}
	writeAttachments(guid, scene.list)
	return null
}

/** A copy of an attachment (its model and picture too), a little to the side of the original. -> { id } or { error } */
export function duplicateSkinAttachment(guid, id) {
	const scene = readAttachments(guid)
	const from = scene?.list.find((a) => a.id === id)
	if (!from) return { error: 'That skin has no such attachment.' }
	if (scene.list.length >= MAX_ATTACHMENTS) return { error: 'A skin can have up to ' + MAX_ATTACHMENTS + ' attachments.' }
	const copy = randomUUID().slice(0, 8)
	if (existsSync(attachmentModelPath(guid, id))) copyFileSync(attachmentModelPath(guid, id), attachmentModelPath(guid, copy))
	if (existsSync(attachmentTexturePath(guid, id))) copyFileSync(attachmentTexturePath(guid, id), attachmentTexturePath(guid, copy))
	const step = Math.max(0.01, Math.abs(from.scale[0]) * 0.02)
	scene.list.push({ ...from, id: copy, name: (from.name.replace(/ copy( \d+)?$/, '') + ' copy').slice(0, 40), position: [Math.round((from.position[0] + step) * 1e5) / 1e5, from.position[1], from.position[2]], rotation: [...from.rotation], scale: [...from.scale] })
	writeAttachments(guid, scene.list)
	return { id: copy }
}

export function deleteSkinAttachment(guid, id) {
	const scene = readAttachments(guid)
	if (!scene || !scene.list.some((a) => a.id === id)) return false
	writeAttachments(guid, scene.list.filter((a) => a.id !== id))
	rmSync(attachmentModelPath(guid, id), { force: true })
	rmSync(attachmentTexturePath(guid, id), { force: true })
	return true
}

export function saveSkinAttachmentTexture(guid, id, bytes) {
	const scene = readAttachments(guid)
	if (!scene) return 'No such skin.'
	const a = scene.list.find((x) => x.id === id)
	if (!a) return 'That skin has no such attachment.'
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'Choose an image first.'
	if (bytes.length > MAX_TEXTURE) return 'That image is over 16 MB.'
	if (!isPng(bytes) && !isJpeg(bytes)) return 'That has to be a PNG or JPEG image.'
	writeFileSync(attachmentTexturePath(guid, id), bytes)
	a.look = 'own' // a picture was just given to it: wear it
	writeAttachments(guid, scene.list)
	return null
}

/** Which of the tool's own attachment sets the skin switches: { name: 'on' | 'off' } (a name left out: as the base has it). */
export function setSkinObjects(guid, objects) {
	const scene = readAttachments(guid)
	if (!scene) return 'No such skin.'
	if (!objects || typeof objects !== 'object' || Array.isArray(objects)) return 'Nothing to change.'
	const names = skinObjectNames(scene.prefabName)
	const out = {}
	for (const [name, state] of Object.entries(objects)) {
		if (!names.includes(name)) return 'That tool has nothing called ' + name + '.'
		if (state === 'on' || state === 'off') out[name] = state
		else if (state !== '' && state !== null) return 'An attachment set is on, off, or left as the base has it.'
	}
	db.prepare('UPDATE custom_skins SET objects = ?, updated_at = ? WHERE guid = ?').run(JSON.stringify(out), new Date().toISOString(), guid)
	return null
}

export function sendSkinAttachmentFile(res, guid, id, kind) {
	const ok = /^[0-9a-f-]{36}$/.test(String(guid)) && /^[0-9a-f]{8}$/.test(String(id))
	const path = ok ? (kind === 'texture' ? attachmentTexturePath : attachmentModelPath)(String(guid), String(id)) : ''
	if (!ok || !existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', kind === 'texture' ? 'image/png' : 'text/plain; charset=utf-8')
	res.setHeader('Content-Length', statSync(path).size)
	res.setHeader('Cache-Control', 'no-store')
	createReadStream(path).pipe(res)
}

// ---- what the patch reads. No sign-in: nothing here is secret, and the patch asks before the game has logged in ----

export const skinsFeed = Router()

skinsFeed.get('/v1', (req, res) => {
	const root = baseUrl(req) + '/blueprint/skins/v1/'
	res.setHeader('Cache-Control', 'no-store')
	res.json(listSkins().filter((s) => s.enabled).map((s) => {
		// each texture's address carries when it last changed, so the patch only downloads what is new to it
		const textures = Object.fromEntries(Object.entries(SKIN_SLOTS).filter(([slot]) => s.textures[slot] !== null)
			.map(([slot, property]) => [property, root + s.guid + '/' + slot + '?v=' + s.textures[slot]]))
		// its own colour texture but no team colour area of its own: the area of what it starts from
		const inherited = s.textures.base !== null && s.textures.tint === null ? baseTintPath(s) : null
		if (inherited) textures[SKIN_SLOTS.tint] = root + s.guid + '/tint?v=b' + Math.round(statSync(inherited).mtimeMs)
		return {
		Guid: s.guid, Name: s.name, PrefabName: s.prefabName, BaseGuid: s.baseGuid,
		Textures: textures,
		// its own extra models: where each sits on the tool (the tool's model space: x to the left, as the OBJ files have it)
		Attachments: s.attachments.filter((a) => a.visible && a.model !== null).map((a) => ({
			Id: a.id, Name: a.name, Model: root + s.guid + '/attachment/' + a.id + '/model?v=' + a.model,
			Look: a.look === 'own' && a.texture === null ? 'color' : a.look,
			Texture: a.look === 'own' && a.texture !== null ? root + s.guid + '/attachment/' + a.id + '/texture?v=' + a.texture : null,
			Color: [1, 3, 5].map((i) => Math.round((parseInt(a.color.slice(i, i + 2), 16) / 255) * 10000) / 10000),
			Position: a.position, Rotation: a.rotation, Scale: a.scale,
		})),
		// The tool's own attachment sets it switches: 1 on, 2 off (the game's own numbers). ONLY the ones it really
		// changes from how the tool starts. The game undoes a skin's switches when the skin comes off a tool (a ball
		// left alone resets): told to switch "off" a cat face that was never on, it switched the cat face ON then.
		// The game's own skins do the same: 2 only for what is on by default (the ball itself, under the cat skin).
		Objects: Object.fromEntries(Object.entries(s.objects).flatMap(([name, state]) => {
			const starts = skinTools.extras?.[s.prefabName]?.[name]?.active
			if (state === 'on') return starts === true ? [] : [[name, 1]]
			return starts === true ? [[name, 2]] : []
		})),
		// its own models, by the tool's part name
		Models: Object.fromEntries(Object.entries(s.models).map(([part, changed]) => [part, root + s.guid + '/model/' + encodeURIComponent(part) + '?v=' + changed])),
		// and, for animated parts, which bone each of the model's points follows
		Rigs: Object.fromEntries(s.rigs.map((part) => [part, root + s.guid + '/rig/' + encodeURIComponent(part) + '?v=' + s.models[part]])),
		}
	}))
})

skinsFeed.get('/v1/:guid/model/:part', (req, res) => sendSkinModel(res, req.params.guid, req.params.part))
skinsFeed.get('/v1/:guid/rig/:part', (req, res) => sendSkinModel(res, req.params.guid, req.params.part, { rig: true }))

skinsFeed.get('/v1/:guid/attachment/:id/:kind', (req, res) => sendSkinAttachmentFile(res, req.params.guid, req.params.id, req.params.kind))
skinsFeed.get('/v1/:guid/:slot', (req, res) => sendSkinTexture(res, req.params.guid, req.params.slot, { inherit: true }))
