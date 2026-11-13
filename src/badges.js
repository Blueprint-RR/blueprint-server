// Custom cheer badges: badges beside the game's own (General 0, Helpful 10, Sportsmanship 20, Great Host 30,
// Creative 40, Developer 9000), made in the panel's Badges tab: each a name, a square PNG and a number of its own
// (from FIRST_BADGE up). Who may wear one: everyone, or the players with one of its roles (Player, Moderator,
// Developer), or the players it's been given to one by one.
//
// A badge works like the game's: a player pins it in "Choose Your Profile Badge" (SetSelectedCheer with its number,
// allowed by badgeRefusal in recnet/progression.js), it's stored and pushed like any pinned cheer, and every game with
// the patch draws it on the name tag and the profile (patch: Badges.cs puts each picture in the game's badge table
// under its number). The feed tells the patch which badges there are, who may wear them, and who is wearing which:
//
//   GET /blueprint/badges/v1                    -> { badges: [{ category, name, version, everyone, allowed: [ids] }],
//                                                   wearing: { accountId: category } }
//   GET /blueprint/badges/v1/:category/image    -> the picture (PNG)
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from './config.js'
import { GAME_ROLES } from './jwt.js'
import { Router } from 'express'
import { db, now } from './db.js'

export const FIRST_BADGE = 9100
const MAX_BYTES = 4 * 1024 * 1024
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const version = (png) => createHash('sha1').update(png).digest('hex').slice(0, 12)

export const BADGE_ROLES = Object.keys(GAME_ROLES)
const rolesOf = (row) => { try { const r = JSON.parse(row.roles ?? '[]'); return Array.isArray(r) ? r.filter((x) => BADGE_ROLES.includes(x)) : [] } catch { return [] } }
const grantedOf = (category) => db.prepare('SELECT account_id FROM badge_grants WHERE category = ? ORDER BY account_id').all(category).map((r) => r.account_id)
// everyone who may wear it: given it, or holding one of its roles (accounts with no role set are Players)
function allowedOf(row) {
	const ids = new Set(grantedOf(row.category))
	const roles = rolesOf(row)
	if (roles.length) for (const r of db.prepare('SELECT id, role FROM accounts').all()) if (roles.includes(r.role || 'Player')) ids.add(r.id)
	return [...ids].sort((a, b) => a - b)
}

// The game's own six cheer badge pictures (data/badges/base, exported from the game: General, Helpful,
// Sportsmanship, GreatHost, Creative, Developer), to start a badge of your own from
const baseDir = join(DATA_DIR, 'badges', 'base')
export const badgeBases = () => (existsSync(baseDir) ? readdirSync(baseDir).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).sort() : [])
export const badgeBase = (name) => (badgeBases().includes(name) ? readFileSync(join(baseDir, name + '.png')) : null)

const toBadge = (row) => ({
	category: row.category, name: row.name, version: version(row.png), everyone: row.everyone === 1, colored: row.colored !== 0,
	roles: rolesOf(row), granted: grantedOf(row.category), allowed: allowedOf(row), createdAt: row.created_at,
})

export const listBadges = () => db.prepare('SELECT * FROM custom_badges ORDER BY category').all().map(toBadge)

export const isCustomBadge = (category) => !!db.prepare('SELECT 1 FROM custom_badges WHERE category = ?').get(category)

/** Whether this player may wear this custom badge (null when it isn't one of ours). */
export function mayWear(accountId, category) {
	const row = db.prepare('SELECT everyone, roles FROM custom_badges WHERE category = ?').get(category)
	if (!row) return null
	if (row.everyone === 1) return true
	const role = db.prepare('SELECT role FROM accounts WHERE id = ?').get(accountId)?.role || 'Player'
	if (rolesOf(row).includes(role)) return true
	return !!db.prepare('SELECT 1 FROM badge_grants WHERE category = ? AND account_id = ?').get(category, accountId)
}

function checkPicture(png) {
	if (!Buffer.isBuffer(png) || png.length === 0) return 'Choose a picture first.'
	if (png.length > MAX_BYTES) return 'That picture is over 4 MB.'
	if (png.subarray(0, 8).compare(PNG) !== 0) return 'The badge has to be a PNG.'
	const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
	if (width !== height) return `The badge has to be square (that one is ${width} x ${height}).`
	return null
}

const cleanName = (name) => String(name ?? '').trim().slice(0, 40)
const cleanRoles = (roles) => (Array.isArray(roles) ? [...new Set(roles.filter((r) => BADGE_ROLES.includes(r)))] : [])

/** A new badge: { name, png (Buffer), everyone } -> { badge } or { error } */
export function createBadge({ name, png, everyone, roles, colored = true }) {
	const n = cleanName(name)
	if (!n) return { error: 'Give the badge a name.' }
	const bad = checkPicture(png)
	if (bad) return { error: bad }
	const last = db.prepare('SELECT MAX(category) AS m FROM custom_badges').get().m
	const category = Math.max(FIRST_BADGE, (last ?? FIRST_BADGE - 1) + 1)
	db.prepare('INSERT INTO custom_badges (category, name, png, everyone, roles, colored, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(category, n, png, everyone ? 1 : 0, JSON.stringify(cleanRoles(roles)), colored ? 1 : 0, now())
	return { badge: toBadge(db.prepare('SELECT * FROM custom_badges WHERE category = ?').get(category)) }
}

/** Changes: { name, everyone } -> { badge } or { error } */
export function updateBadge(category, { name, everyone, roles, colored }) {
	const row = db.prepare('SELECT * FROM custom_badges WHERE category = ?').get(category)
	if (!row) return { error: 'No such badge.' }
	if (name !== undefined) {
		const n = cleanName(name)
		if (!n) return { error: 'Give the badge a name.' }
		db.prepare('UPDATE custom_badges SET name = ? WHERE category = ?').run(n, category)
	}
	if (everyone !== undefined) db.prepare('UPDATE custom_badges SET everyone = ? WHERE category = ?').run(everyone ? 1 : 0, category)
	if (roles !== undefined) db.prepare('UPDATE custom_badges SET roles = ? WHERE category = ?').run(JSON.stringify(cleanRoles(roles)), category)
	if (colored !== undefined) db.prepare('UPDATE custom_badges SET colored = ? WHERE category = ?').run(colored ? 1 : 0, category)
	unpinWhereNotAllowed(category)
	return { badge: toBadge(db.prepare('SELECT * FROM custom_badges WHERE category = ?').get(category)) }
}

export function setBadgePicture(category, png) {
	if (!isCustomBadge(category)) return { error: 'No such badge.' }
	const bad = checkPicture(png)
	if (bad) return { error: bad }
	db.prepare('UPDATE custom_badges SET png = ? WHERE category = ?').run(png, category)
	return { badge: toBadge(db.prepare('SELECT * FROM custom_badges WHERE category = ?').get(category)) }
}

export function grantBadge(category, accountId, granted) {
	if (!isCustomBadge(category)) return { error: 'No such badge.' }
	if (granted) db.prepare('INSERT OR IGNORE INTO badge_grants (category, account_id) VALUES (?, ?)').run(category, accountId)
	else db.prepare('DELETE FROM badge_grants WHERE category = ? AND account_id = ?').run(category, accountId)
	unpinWhereNotAllowed(category)
	return { badge: toBadge(db.prepare('SELECT * FROM custom_badges WHERE category = ?').get(category)) }
}

export function deleteBadge(category) {
	if (!isCustomBadge(category)) return { error: 'No such badge.' }
	db.prepare('UPDATE reputation SET selected_cheer = 0 WHERE selected_cheer = ?').run(category)
	db.prepare('DELETE FROM badge_grants WHERE category = ?').run(category)
	db.prepare('DELETE FROM custom_badges WHERE category = ?').run(category)
	return {}
}

// whoever has it pinned but may no longer wear it takes it off
function unpinWhereNotAllowed(category) {
	for (const { account_id } of db.prepare('SELECT account_id FROM reputation WHERE selected_cheer = ?').all(category))
		if (!mayWear(account_id, category)) db.prepare('UPDATE reputation SET selected_cheer = 0 WHERE account_id = ?').run(account_id)
}

export const badgesFeed = Router()

badgesFeed.get('/v1', (_req, res) => {
	const badges = listBadges()
	const wearing = {}
	if (badges.length) {
		const list = badges.map((b) => b.category)
		for (const r of db.prepare(`SELECT account_id, selected_cheer FROM reputation WHERE selected_cheer IN (${list.map(() => '?').join(',')})`).all(...list))
			wearing[r.account_id] = r.selected_cheer
	}
	res.setHeader('Cache-Control', 'no-store')
	res.json({ badges: badges.map(({ createdAt, ...b }) => b), wearing })
})

badgesFeed.get('/v1/:category(\\d+)/image', (req, res) => {
	const row = db.prepare('SELECT png FROM custom_badges WHERE category = ?').get(Number(req.params.category))
	if (!row) return res.status(404).end()
	res.setHeader('Content-Type', 'image/png')
	res.setHeader('Cache-Control', 'no-store')
	// (the database gives a blob back as a plain Uint8Array, which Express would send as JSON: a Buffer goes as bytes)
	res.send(Buffer.from(row.png))
})
