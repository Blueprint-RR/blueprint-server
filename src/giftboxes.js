// Custom gift box types: boxes that don't exist in Rec Room, made in the panel and drawn by the Blueprint patch.
// How the game's boxes work is written up in Blueprint/kb/systems/gift-boxes.md; in short, every gift carries a
// context NUMBER (GiftContext), and the game's table (GiftPackageVariantMap) turns that number into a box: which
// prefab (the wrapped gift box, or one of the loot chests), which material is put on it, and a line of text.
// A number the table doesn't know gets the plain default box.
//
// So a custom box type is a new number:
//   here    a row (the number, a name, the text, which shape) and a wrap texture; a gift is sent with that number
//           the same way it is sent with any other (the panel's "Gift box" choice)
//   patch   reads GET /blueprint/giftboxes/v1 and adds the number to the game's table: the default gift box with
//           its material copied and our wrap texture on it (or one of the chests, as they are)
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { DATA_DIR } from './config.js'
import { db } from './db.js'
import { baseUrl } from './recnet/common.js'

const dir = join(DATA_DIR, 'giftboxes')
export const GIFTBOX_TEMPLATE_DIR = join(DATA_DIR, 'giftbox-templates') // the game's own wraps (tools/kb/export_texture.py GiftBox ...)
const FIRST_CONTEXT = 990001 // far above anything the game uses (its highest is 110300)
const MAX_TEXTURE = 16 * 1024 * 1024
/** The game's other box shapes, by the name its table gives them ('' is the wrapped gift box, the only one a wrap goes on). */
export const GIFTBOX_SHAPES = {
	'': 'Gift box (takes your wrap)', 'Goblin Quest': 'Loot chest', 'Jumbotron Quest': 'Sci-fi loot chest', 'Pirate Quest': 'Pirate chest',
	'Dracula Quest': 'Dracula chest', StuntRunner: 'Stunt Runner chest', Storefront_LaserTag: 'Small sci-fi chest',
}

const wrapPath = (context) => join(dir, context + '.png')

function toBox(row) {
	const path = wrapPath(row.context)
	return {
		context: row.context, name: row.name, label: row.label, shape: row.shape, enabled: row.enabled === 1,
		createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
		wrap: existsSync(path) ? Math.round(statSync(path).mtimeMs) : null,
	}
}

export const listGiftBoxes = () => db.prepare('SELECT * FROM custom_gift_boxes ORDER BY context').all().map(toBox)
export const getGiftBox = (context) => {
	const row = db.prepare('SELECT * FROM custom_gift_boxes WHERE context = ?').get(Number(context) || 0)
	return row ? toBox(row) : null
}

function check({ name, label, shape }) {
	if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 60)) return 'Give the box a name (up to 60 characters).'
	if (label !== undefined && (typeof label !== 'string' || label.length > 80)) return "The box's text is up to 80 characters."
	if (shape !== undefined && !(shape in GIFTBOX_SHAPES)) return 'Pick one of the listed shapes.'
	return null
}

export function createGiftBox({ name, label = '', shape = '', createdBy = '' }) {
	const error = check({ name, label, shape })
	if (error) return { error }
	const context = Math.max(FIRST_CONTEXT - 1, db.prepare('SELECT COALESCE(MAX(context), 0) AS n FROM custom_gift_boxes').get().n) + 1
	const now = new Date().toISOString()
	db.prepare('INSERT INTO custom_gift_boxes (context, name, label, shape, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)')
		.run(context, name.trim(), label.trim(), shape, createdBy, now, now)
	return { box: getGiftBox(context) }
}

export function updateGiftBox(context, { name, label, shape, enabled }) {
	const box = getGiftBox(context)
	if (!box) return { error: 'No such gift box.' }
	const error = check({ name, label, shape })
	if (error) return { error }
	db.prepare('UPDATE custom_gift_boxes SET name = ?, label = ?, shape = ?, enabled = ?, updated_at = ? WHERE context = ?').run(
		name === undefined ? box.name : name.trim(), label === undefined ? box.label : label.trim(), shape ?? box.shape,
		enabled === undefined ? (box.enabled ? 1 : 0) : enabled ? 1 : 0, new Date().toISOString(), box.context)
	return { box: getGiftBox(box.context) }
}

/** Removes the box type. Gifts already sent with its number turn into the plain default box. */
export function deleteGiftBox(context) {
	const box = getGiftBox(context)
	if (!box) return false
	db.prepare('DELETE FROM custom_gift_boxes WHERE context = ?').run(box.context)
	rmSync(wrapPath(box.context), { force: true })
	return true
}

const isPng = (bytes) => bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47
const isJpeg = (bytes) => bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8

export function saveGiftBoxWrap(context, bytes) {
	const box = getGiftBox(context)
	if (!box) return 'No such gift box.'
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'Choose an image first.'
	if (bytes.length > MAX_TEXTURE) return 'That image is over 16 MB.'
	if (!isPng(bytes) && !isJpeg(bytes)) return 'That has to be a PNG or JPEG image.'
	mkdirSync(dir, { recursive: true })
	writeFileSync(wrapPath(box.context), bytes)
	db.prepare('UPDATE custom_gift_boxes SET updated_at = ? WHERE context = ?').run(new Date().toISOString(), box.context)
	return null
}

export function deleteGiftBoxWrap(context) {
	const box = getGiftBox(context)
	if (!box) return false
	try { unlinkSync(wrapPath(box.context)) } catch { return false }
	return true
}

export function sendGiftBoxWrap(res, context) {
	const path = /^\d{1,9}$/.test(String(context)) ? wrapPath(Number(context)) : ''
	if (!path || !existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', 'image/png')
	res.setHeader('Content-Length', statSync(path).size)
	res.setHeader('Cache-Control', 'no-store')
	createReadStream(path).pipe(res)
}

// ---- what the patch reads. No sign-in: nothing here is secret ----

export const giftBoxesFeed = Router()

giftBoxesFeed.get('/v1', (req, res) => {
	const root = baseUrl(req) + '/blueprint/giftboxes/v1/'
	res.setHeader('Cache-Control', 'no-store')
	res.json(listGiftBoxes().filter((b) => b.enabled).map((b) => ({
		Context: b.context, Name: b.name, Label: b.label, Shape: b.shape,
		Wrap: b.wrap === null ? null : root + b.context + '/wrap?v=' + b.wrap,
	})))
})

giftBoxesFeed.get('/v1/:context/wrap', (req, res) => sendGiftBoxWrap(res, req.params.context))
