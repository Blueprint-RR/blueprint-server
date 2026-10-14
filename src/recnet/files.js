// Three services that move files around:
//   PlayerSettings  the game's per-player key/value settings
//   Storage         uploads (room saves, inventions, data the game stores)
//   CDN             downloads of what was uploaded, plus a few config files
// Shapes follow RecFlare's playersettings, storage and cdn workers (MIT, djdevin).
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { Router } from 'express'
import { BOARD_DIR } from '../board.js'
import { DATA_DIR, ROOT } from '../config.js'
import { db } from '../db.js'
import { field, multipart, requireAccount } from './common.js'
import { tipsForGame } from '../tips.js'

// ---------------------------------------------------------------- player settings

export const playerSettings = Router()

// What a new player starts with, as RecFlare serves it.
const DEFAULT_SETTINGS = { 'Recroom.OOBE': '77', TUTORIAL_COMPLETE_MASK: '11', FIRST_TIME_IN_FLAGS: '0' }

function readSettings(accountId) {
	let rows = db.prepare('SELECT key, value FROM player_settings WHERE account_id = ?').all(accountId)
	if (rows.length === 0) {
		const insert = db.prepare('INSERT OR IGNORE INTO player_settings (account_id, key, value) VALUES (?, ?, ?)')
		for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) insert.run(accountId, key, value)
		rows = db.prepare('SELECT key, value FROM player_settings WHERE account_id = ?').all(accountId)
	}
	return rows
}

/** The settings a request carries: form key=…&value=…, or JSON {key, value} / [{Key, Value}]. */
function postedSettings(req) {
	const body = req.body
	if (Array.isArray(body) || (body && typeof body === 'object' && !Buffer.isBuffer(body) && ('Key' in body || 'key' in body))) {
		return (Array.isArray(body) ? body : [body])
			.map((o) => ({ key: String(o.key ?? o.Key ?? ''), value: o.value ?? o.Value }))
			.filter((s) => s.key)
			.map((s) => ({ key: s.key, value: typeof s.value === 'string' ? s.value : s.value === undefined || s.value === null ? '' : String(s.value) }))
	}
	const key = field(req, 'key')
	return key ? [{ key, value: field(req, 'value') }] : []
}

const getSettings = (req, res) => {
	const rows = readSettings(req.accountId).map((r) => ({ PlayerId: req.accountId, Key: r.key, Value: r.value }))
	// The Maker Pen's "quick tour?" prompt came up every time the pen was taken out, even for players who had ticked
	// "don't show again" (MakerPenIntroDismissed was saved, and the game asked anyway). It is for new accounts: once a
	// player has used the pen, or dismissed the prompt, the tour counts as done (TutorialManager's MakerPenIntroCompleted).
	const value = (key) => rows.find((r) => r.Key === key)?.Value
	if (value('MakerPenIntroCompleted') === undefined && (value('MakerPenIntroDismissed') === 'True' || Number(value('MakerPenSessionCount')) >= 1))
		rows.push({ PlayerId: req.accountId, Key: 'MakerPenIntroCompleted', Value: 'True' })
	res.json(rows)
}
const putSettings = (req, res) => {
	readSettings(req.accountId) // seed first, so one PUT never leaves a player with only that key
	const upsert = db.prepare('INSERT INTO player_settings (account_id, key, value) VALUES (?, ?, ?) ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value')
	for (const s of postedSettings(req)) upsert.run(req.accountId, s.key, s.value)
	res.status(200).end()
}
const deleteSettings = (req, res) => {
	const keys = Array.isArray(req.body) ? req.body.map((k) => String(k?.key ?? k?.Key ?? k)) : [field(req, 'key')].filter(Boolean)
	for (const key of keys) db.prepare('DELETE FROM player_settings WHERE account_id = ? AND key = ?').run(req.accountId, key)
	res.status(200).end()
}

playerSettings.get('/', (_req, res) => res.json({ service: 'playersettings', status: 'ok' }))
playerSettings.get(['/playersettings', '/api/settings/v2', '/api/settings/v2/'], requireAccount, getSettings)
playerSettings.put(['/playersettings', '/api/settings/v2', '/api/settings/v2/set'], requireAccount, putSettings)
playerSettings.post(['/playersettings', '/api/settings/v2', '/api/settings/v2/set'], requireAccount, putSettings)
playerSettings.delete(['/playersettings', '/api/settings/v2'], requireAccount, deleteSettings)

// ---------------------------------------------------------------- storage (uploads)

export const CDN_DIR = join(DATA_DIR, 'cdn')
mkdirSync(CDN_DIR, { recursive: true })

const UPLOAD_FOLDER = { 1: 'room', 2: 'data', 3: 'image', 4: 'video', 5: 'invention', 6: 'room' }
const UPLOAD_EXTENSION = { 5: '.inv' }
const MAX_UPLOAD = 64 * 1024 * 1024

export const storage = Router()

storage.get('/', (_req, res) => res.type('text/plain').send('hello, world!'))

// The client posts multipart form data: a FileType number and the file.
storage.post('/upload', requireAccount, async (req, res) => {
	const form = await multipart(req)
	const text = form ? form.text : (name) => field(req, name)
	const file = form?.file
	if (file) {
		if (file.size > MAX_UPLOAD) return res.status(413).json({ error: 'file exceeds the ' + MAX_UPLOAD + '-byte upload limit' })
		const fileType = Number(text('FileType') || '0')
		const folder = UPLOAD_FOLDER[fileType]
		if (!folder) return res.status(400).json({ error: 'missing or unknown FileType' })
		const filename = new Date().toISOString().slice(0, 10) + '/' + randomUUID() + (UPLOAD_EXTENSION[fileType] ?? '')
		const path = join(CDN_DIR, folder, filename)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, Buffer.from(await file.arrayBuffer()))
		return res.json({ filename })
	}
	const named = text('imagename') || text('filename') || text('name')
	if (named) return res.json({ filename: named })
	res.status(400).json({ error: 'missing filename or valid upload data' })
})

// ---------------------------------------------------------------- CDN (downloads)

export const cdn = Router()

const CONFIG_DIR = join(ROOT, 'static', 'cdn-config')

/** Streams a stored file, honouring a single Range: the client downloads big files in pieces. */
export function sendFile(req, res, path, type = 'application/octet-stream') {
	if (!existsSync(path) || !statSync(path).isFile()) return res.status(404).end()
	const size = statSync(path).size
	res.setHeader('Content-Type', type)
	res.setHeader('Accept-Ranges', 'bytes')
	const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
	if (range && (range[1] !== '' || range[2] !== '')) {
		let start = range[1] === '' ? size - Number(range[2]) : Number(range[1])
		let end = range[1] === '' || range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1)
		start = Math.max(0, start)
		if (start > end) return res.status(416).setHeader('Content-Range', 'bytes */' + size).end()
		res.status(206).setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
		res.setHeader('Content-Length', end - start + 1)
		return createReadStream(path, { start, end }).pipe(res)
	}
	res.setHeader('Content-Length', size)
	createReadStream(path).pipe(res)
}

function storedPath(folder, name) {
	const path = normalize(join(CDN_DIR, folder, name))
	return path.startsWith(join(CDN_DIR, folder) + sep) ? path : null
}

cdn.get('/', (_req, res) => res.json({ service: 'cdn', status: 'ok' }))
// The loading screen's tips, as the panel sets them (src/tips.js).
cdn.get('/config/LoadingScreenTipData', (_req, res) => res.json(tipsForGame()))
cdn.get('/config/:name', (req, res) => {
	const name = String(req.params.name).replace(/\.json$/i, '')
	if (!/^[A-Za-z0-9_.-]+$/.test(name)) return res.status(404).end()
	const json = join(CONFIG_DIR, name + '.json')
	if (existsSync(json)) return sendFile(req, res, json, 'application/json')
	sendFile(req, res, join(CONFIG_DIR, name))
})
// The community board's videos (and photos), wherever the game looks for them.
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' }
cdn.get(['/video/*', '/videos/*', '/board/*'], (req, res) => {
	const name = decodeURIComponent(req.params[0]).replace(/^board\//, '')
	const path = normalize(join(BOARD_DIR, name))
	if (!path.startsWith(BOARD_DIR + sep)) return res.status(404).end()
	sendFile(req, res, path, VIDEO_TYPES[extname(path).toLowerCase()])
})

for (const folder of ['sigs', 'room', 'invention', 'data', 'avatar']) {
	cdn.get('/' + folder + '/*', (req, res) => {
		const path = storedPath(folder, decodeURIComponent(req.params[0]))
		return path ? sendFile(req, res, path) : res.status(404).end()
	})
}
