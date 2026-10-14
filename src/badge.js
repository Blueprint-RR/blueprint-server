// lunar's own cheer badge: one more badge beside the game's (General, Helpful, Sportsmanship, Great Host, Creative,
// Developer), picked in "Choose Your Profile Badge" and shown after the name on the name tag like the others, for
// everyone. Its number is LUNAR_BADGE (the game's are 0-40 and 9000); only @lunar may pin it
// (recnet/progression.js, badgeRefusal), and only an Owner of the panel can change its picture (src/admin/api.js).
// The game learns its picture here (patch: Badge.cs puts it in the game's own badge table under that number):
//
//   GET /blueprint/badge/v1          -> { accountId, category, version } (version null: no picture)
//   GET /blueprint/badge/v1/image    -> the picture (PNG)
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { getAccountByUsername } from './accounts.js'
import { DATA_DIR } from './config.js'

export const BADGE_ACCOUNT = 'lunar'
export const LUNAR_BADGE = 9064
const MAX_BYTES = 4 * 1024 * 1024
const dir = join(DATA_DIR, 'badges')
const file = join(dir, BADGE_ACCOUNT + '.png')

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function version() {
	if (!existsSync(file)) return null
	return createHash('sha1').update(readFileSync(file)).digest('hex').slice(0, 12)
}

/** The badge as the panel shows it. */
export function badgeInfo() {
	const account = getAccountByUsername(BADGE_ACCOUNT)
	return { username: BADGE_ACCOUNT, accountId: account?.id ?? null, version: version() }
}

/** A new picture (PNG, square). -> error message or null */
export function saveBadge(bytes) {
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'Choose a picture first.'
	if (bytes.length > MAX_BYTES) return 'That picture is over 4 MB.'
	if (bytes.subarray(0, 8).compare(PNG) !== 0) return 'The badge has to be a PNG.'
	const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
	if (width !== height) return `The badge has to be square (that one is ${width} x ${height}).`
	mkdirSync(dir, { recursive: true })
	writeFileSync(file, bytes)
	return null
}

export function deleteBadge() {
	rmSync(file, { force: true })
}

export const badgeFeed = Router()

badgeFeed.get('/v1', (_req, res) => {
	const info = badgeInfo()
	res.setHeader('Cache-Control', 'no-store')
	res.json({ accountId: info.version ? info.accountId : null, category: LUNAR_BADGE, version: info.version })
})

badgeFeed.get('/v1/image', (_req, res) => {
	if (!existsSync(file)) return res.status(404).end()
	res.setHeader('Content-Type', 'image/png')
	res.setHeader('Cache-Control', 'no-store')
	res.send(readFileSync(file))
})
