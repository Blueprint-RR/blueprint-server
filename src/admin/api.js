// The admin panel's API, under /admin/api. The panel is a static page; everything it shows and
// everything it changes goes through here.
//
// Panel logins are their own usernames and passwords. They are not Steam accounts and not game
// accounts. Roles are enforced HERE, on every request; what the page hides is only for tidiness.
//   Owner      everything, and the only role that can create, reset or remove panel logins
//   Admin      the whitelist, players, the audit log, and the server page
//   Moderator  the whitelist and the audit log
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { audit, readAudit, turnedAway } from '../audit.js'
import {
	COACH_ID, accountData, deleteAccount, getAccount, getAccountBySteamId, getWhitelistEntry, listAccounts,
	mergeAccountData, setAccountData, updateAccount,
} from '../accounts.js'
import { GAME_VERSION, config } from '../config.js'
import { allSettings, db, getBlob, now, setBlob, setSetting } from '../db.js'
import { GAME_ROLES } from '../jwt.js'
import { clearUnanswered, recentRequests, unansweredRequests, uptimeSeconds } from '../log.js'
import { clearPresence, presenceOf } from '../presence.js'
import { parseSteamId } from '../steam.js'

export const adminApi = Router()

export const PANEL_ROLES = {
	Owner: ['whitelist', 'players', 'audit', 'server', 'settings', 'logins'],
	Admin: ['whitelist', 'players', 'audit', 'server'],
	Moderator: ['whitelist', 'audit'],
}
const GRANTABLE = ['Admin', 'Moderator']
const SESSION_DAYS = 14
const COOKIE = 'blueprint_panel'

// ---- passwords and sessions ----

function hashPassword(password) {
	const salt = randomBytes(16)
	return 'scrypt$' + salt.toString('base64') + '$' + scryptSync(password, salt, 64).toString('base64')
}

function checkPassword(password, stored) {
	const [scheme, salt, hash] = String(stored).split('$')
	if (scheme !== 'scrypt' || !salt || !hash) return false
	const expected = Buffer.from(hash, 'base64')
	const given = scryptSync(password, Buffer.from(salt, 'base64'), expected.length)
	return timingSafeEqual(given, expected)
}

const hashToken = (token) => createHash('sha256').update(token).digest('hex')

function startSession(res, username) {
	const token = randomBytes(32).toString('base64url')
	const expires = new Date(Date.now() + SESSION_DAYS * 86400_000)
	db.prepare('INSERT INTO panel_sessions (token_hash, username, created_at, expires_at) VALUES (?, ?, ?, ?)')
		.run(hashToken(token), username, now(), expires.toISOString())
	db.prepare('UPDATE panel_logins SET last_sign_in_at = ? WHERE username = ?').run(now(), username)
	// HttpOnly: the page's own scripts cannot read it. SameSite=Strict: other sites cannot send it.
	res.setHeader('Set-Cookie', COOKIE + '=' + token + '; Path=/admin; HttpOnly; SameSite=Strict; Expires=' + expires.toUTCString())
}

function readCookie(req) {
	for (const part of String(req.headers.cookie ?? '').split(';')) {
		const [name, ...rest] = part.trim().split('=')
		if (name === COOKIE) return rest.join('=')
	}
	return null
}

function currentLogin(req) {
	const token = readCookie(req)
	if (!token) return null
	const row = db
		.prepare(
			'SELECT l.username, l.role, l.must_change FROM panel_sessions s JOIN panel_logins l ON l.username = s.username ' +
				'WHERE s.token_hash = ? AND s.expires_at > ?'
		)
		.get(hashToken(token), now())
	return row ? { username: row.username, role: row.role, mustChange: !!row.must_change, can: PANEL_ROLES[row.role] ?? [] } : null
}

const describe = (login) => ({ username: login.username, role: login.role, can: login.can, mustChange: login.mustChange })

function passwordProblem(password) {
	if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters.'
	if (password.length > 200) return 'That password is too long.'
	return null
}

const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
const fail = (res, status, error) => res.status(status).json({ error })

// Anything that changes something must carry this header. A form on another website cannot set it,
// which, with the SameSite cookie, closes off cross-site requests.
adminApi.use((req, res, next) => {
	if (req.method !== 'GET' && req.headers['x-blueprint-panel'] !== '1') return fail(res, 400, 'Missing panel header.')
	res.setHeader('Cache-Control', 'no-store')
	next()
})

// ---- first run: nobody can sign in until the owner's login exists ----

const loginCount = () => db.prepare('SELECT COUNT(*) AS n FROM panel_logins').get().n

adminApi.get('/setup', (_req, res) => res.json({ needed: loginCount() === 0 }))

adminApi.post('/setup', (req, res) => {
	if (loginCount() > 0) return fail(res, 409, 'The owner login already exists.')
	if (!isLocal(req)) return fail(res, 403, 'The owner login has to be created on the computer running the server.')
	const username = String(req.body?.username ?? '').trim()
	const password = req.body?.password
	if (!/^[a-z0-9_.-]{3,24}$/i.test(username)) return fail(res, 400, 'Usernames are 3 to 24 letters, numbers, dots, dashes or underscores.')
	const problem = passwordProblem(password)
	if (problem) return fail(res, 400, problem)
	db.prepare("INSERT INTO panel_logins (username, role, password_hash, created_at) VALUES (?, 'Owner', ?, ?)")
		.run(username, hashPassword(password), now())
	audit('admin', 'created the owner login', { actor: username })
	startSession(res, username)
	res.json({ me: describe(currentLoginByName(username)) })
})

function currentLoginByName(username) {
	const row = db.prepare('SELECT username, role, must_change FROM panel_logins WHERE username = ?').get(username)
	return { username: row.username, role: row.role, mustChange: !!row.must_change, can: PANEL_ROLES[row.role] ?? [] }
}

// ---- signing in and out ----

// Five wrong passwords for one username from one address locks that pair out for five minutes.
const failures = new Map()
function tooManyFailures(key) {
	const entry = failures.get(key)
	return !!entry && entry.count >= 5 && Date.now() - entry.last < 5 * 60_000
}
function noteFailure(key) {
	const entry = failures.get(key)
	if (!entry || Date.now() - entry.last > 5 * 60_000) failures.set(key, { count: 1, last: Date.now() })
	else { entry.count++; entry.last = Date.now() }
}

adminApi.post('/session', (req, res) => {
	const username = String(req.body?.username ?? '').trim()
	const password = String(req.body?.password ?? '')
	const key = username.toLowerCase() + '|' + req.socket.remoteAddress
	if (tooManyFailures(key)) return fail(res, 429, 'Too many wrong passwords. Wait five minutes and try again.')
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(username)
	if (!row || !checkPassword(password, row.password_hash)) {
		noteFailure(key)
		return fail(res, 401, "That username and password don't match.")
	}
	failures.delete(key)
	startSession(res, row.username)
	res.json({ me: describe(currentLoginByName(row.username)) })
})

adminApi.get('/session', (req, res) => {
	const login = currentLogin(req)
	if (!login) return fail(res, 401, 'Not signed in.')
	res.json({ me: describe(login) })
})

adminApi.delete('/session', (req, res) => {
	const token = readCookie(req)
	if (token) db.prepare('DELETE FROM panel_sessions WHERE token_hash = ?').run(hashToken(token))
	res.setHeader('Set-Cookie', COOKIE + '=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0')
	res.json({ ok: true })
})

// ---- everything below needs a signed-in login ----

adminApi.use((req, res, next) => {
	req.login = currentLogin(req)
	if (!req.login) return fail(res, 401, 'Not signed in.')
	next()
})

const need = (permission) => (req, res, next) =>
	req.login.can.includes(permission) ? next() : fail(res, 403, 'Your login is not allowed to do that.')

adminApi.put('/password', (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.login.username)
	if (!checkPassword(String(req.body?.current ?? ''), row.password_hash)) return fail(res, 400, 'Your current password is wrong.')
	const problem = passwordProblem(req.body?.next)
	if (problem) return fail(res, 400, problem)
	db.prepare('UPDATE panel_logins SET password_hash = ?, must_change = 0 WHERE username = ?')
		.run(hashPassword(req.body.next), req.login.username)
	audit('admin', 'changed their panel password', { actor: req.login.username })
	res.json({ ok: true })
})

// ---- one call that returns everything this login is allowed to see ----

function whitelistRows() {
	return db
		.prepare(
			'SELECT w.steam_id, w.name, w.allowed, w.added_by, w.added_at, a.id AS account_id, a.username, a.last_login_at ' +
				'FROM whitelist w LEFT JOIN accounts a ON a.steam_id = w.steam_id ORDER BY w.added_at DESC'
		)
		.all()
		.map((row) => ({
			id: row.steam_id,
			name: row.name || row.username || 'No name yet',
			allowed: !!row.allowed,
			addedBy: row.added_by,
			addedAt: row.added_at,
			lastLogin: row.last_login_at,
			accountId: row.account_id,
		}))
}

function playerRows() {
	return listAccounts().map((account) => {
		const presence = presenceOf(account.id)
		return {
			account: account.id,
			name: account.display_name,
			username: account.username,
			steamId: account.steam_id,
			role: account.id === COACH_ID ? 'Built in' : account.role,
			level: account.level,
			banned: !!account.banned,
			lastSeen: account.last_login_at,
			online: !!presence,
			room: presence?.room ?? null,
		}
	})
}

function state(login) {
	const can = (permission) => login.can.includes(permission)
	const out = { me: describe(login), settings: allSettings(), build: GAME_VERSION }
	out.whitelist = can('whitelist') ? whitelistRows() : []
	out.turnedAway = can('whitelist') ? turnedAway() : []
	out.players = playerRows()
	out.audit = can('audit') ? readAudit({ limit: 300 }) : []
	out.logins = db
		.prepare('SELECT username, role, created_at, last_sign_in_at, must_change FROM panel_logins ORDER BY created_at')
		.all()
		.map((row) => ({ username: row.username, role: row.role, createdAt: row.created_at, lastSignIn: row.last_sign_in_at, mustChange: !!row.must_change }))
	if (can('server')) {
		out.server = {
			uptimeSeconds: uptimeSeconds(),
			port: config.port,
			publicUrl: config.publicUrl,
			photon: {
				realtime: !!config.photon.realtimeAppId,
				voice: !!config.photon.voiceAppId,
				chat: !!config.photon.chatAppId,
				region: config.photon.region,
			},
			unanswered: unansweredRequests(),
			recent: recentRequests(120),
		}
	}
	return out
}

adminApi.get('/state', (req, res) => res.json(state(req.login)))

// ---- whitelist ----

adminApi.post('/whitelist', need('whitelist'), (req, res) => {
	const text = String(req.body?.steam ?? '')
	const steamId = parseSteamId(text)
	if (!steamId) {
		return fail(res, 400, /steamcommunity\.com\/id\//i.test(text)
			? "Custom profile links (steamcommunity.com/id/...) can't be looked up. Paste the 17-digit Steam ID instead."
			: "That isn't a Steam ID. Paste the 17-digit number that starts with 7656, or a steamcommunity.com/profiles/ link.")
	}
	const existing = getWhitelistEntry(steamId)
	if (existing) return fail(res, 409, 'That Steam ID is already on the whitelist' + (existing.name ? ' as ' + existing.name + '.' : '.'))
	const name = String(req.body?.name ?? '').trim().slice(0, 32)
	db.prepare('INSERT INTO whitelist (steam_id, name, allowed, added_by, added_at) VALUES (?, ?, 1, ?, ?)')
		.run(steamId, name, req.login.username, now())
	audit('admin', 'added ' + (name || steamId) + ' to the whitelist', { actor: req.login.username, steamId })
	res.json({ id: steamId, name })
})

adminApi.patch('/whitelist/:steamId', need('whitelist'), (req, res) => {
	const entry = getWhitelistEntry(req.params.steamId)
	if (!entry) return fail(res, 404, 'That Steam ID is not on the whitelist.')
	const label = entry.name || entry.steam_id
	if (typeof req.body?.allowed === 'boolean' && req.body.allowed !== !!entry.allowed) {
		db.prepare('UPDATE whitelist SET allowed = ? WHERE steam_id = ?').run(req.body.allowed ? 1 : 0, entry.steam_id)
		audit('admin', (req.body.allowed ? 'allowed ' : 'paused ') + label, { actor: req.login.username, steamId: entry.steam_id })
	}
	if (typeof req.body?.name === 'string') {
		const name = req.body.name.trim().slice(0, 32)
		if (name && name !== entry.name) {
			db.prepare('UPDATE whitelist SET name = ? WHERE steam_id = ?').run(name, entry.steam_id)
			audit('admin', 'renamed ' + label + ' to ' + name, { actor: req.login.username, steamId: entry.steam_id })
		}
	}
	res.json({ ok: true })
})

adminApi.delete('/whitelist/:steamId', need('whitelist'), (req, res) => {
	const entry = getWhitelistEntry(req.params.steamId)
	if (!entry) return fail(res, 404, 'That Steam ID is not on the whitelist.')
	db.prepare('DELETE FROM whitelist WHERE steam_id = ?').run(entry.steam_id)
	audit('admin', 'removed ' + (entry.name || entry.steam_id) + ' from the whitelist', {
		actor: req.login.username,
		steamId: entry.steam_id,
		data: { name: entry.name, allowed: !!entry.allowed, addedBy: entry.added_by, addedAt: entry.added_at },
	})
	// enough to put the row back exactly as it was (the panel's Undo)
	res.json({ removed: { steam: entry.steam_id, name: entry.name, allowed: !!entry.allowed, addedBy: entry.added_by, addedAt: entry.added_at } })
})

adminApi.post('/whitelist/restore', need('whitelist'), (req, res) => {
	const steamId = parseSteamId(req.body?.steam)
	if (!steamId) return fail(res, 400, 'Nothing to restore.')
	if (getWhitelistEntry(steamId)) return res.json({ ok: true })
	db.prepare('INSERT INTO whitelist (steam_id, name, allowed, added_by, added_at) VALUES (?, ?, ?, ?, ?)')
		.run(steamId, String(req.body?.name ?? '').slice(0, 32), req.body?.allowed === false ? 0 : 1,
			String(req.body?.addedBy ?? req.login.username), String(req.body?.addedAt ?? now()))
	audit('admin', 'put ' + (req.body?.name || steamId) + ' back on the whitelist', { actor: req.login.username, steamId })
	res.json({ ok: true })
})

// ---- settings ----

adminApi.put('/settings', (req, res) => {
	const body = req.body ?? {}
	if (typeof body.whitelistOn === 'boolean') {
		if (!req.login.can.includes('whitelist')) return fail(res, 403, 'Your login is not allowed to do that.')
		setSetting('whitelistOn', body.whitelistOn)
		audit('admin', 'turned the whitelist ' + (body.whitelistOn ? 'on' : 'off'), { actor: req.login.username })
	}
	if (body.requireSteamTicket !== undefined || body.ownerSteamId !== undefined) {
		if (!req.login.can.includes('settings')) return fail(res, 403, 'Only the owner can change server settings.')
		if (typeof body.requireSteamTicket === 'boolean') {
			setSetting('requireSteamTicket', body.requireSteamTicket)
			audit('admin', (body.requireSteamTicket ? 'now requires' : 'no longer requires') + ' a verified Steam login', { actor: req.login.username })
		}
		if (typeof body.ownerSteamId === 'string') {
			const steamId = body.ownerSteamId.trim() === '' ? '' : parseSteamId(body.ownerSteamId)
			if (steamId === null) return fail(res, 400, "That isn't a Steam ID.")
			setSetting('ownerSteamId', steamId)
			audit('admin', steamId ? 'set the owner Steam account' : 'cleared the owner Steam account', { actor: req.login.username, steamId: steamId || null })
		}
	}
	res.json({ settings: allSettings() })
})

// ---- players ----

// Everything the panel can show about one player.
adminApi.get('/players/:id', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const presence = presenceOf(account.id)
	const entry = account.steam_id ? getWhitelistEntry(account.steam_id) : null
	res.json({
		account: account.id,
		builtIn: account.id === COACH_ID,
		username: account.username,
		displayName: account.display_name,
		bio: account.bio,
		profileImage: account.profile_image,
		steamId: account.steam_id ?? '',
		role: account.role,
		banned: !!account.banned,
		level: account.level,
		xp: account.xp,
		createdAt: account.created_at,
		lastLogin: account.last_login_at,
		online: !!presence,
		room: presence?.room ?? null,
		whitelist: entry ? { allowed: !!entry.allowed, name: entry.name } : null,
		data: accountData(account),
		avatar: getBlob(account.id, 'avatar'),
	})
})

// Change anything about a player. Only the fields that are sent are touched, and only the ones that
// actually differ are written and logged.
adminApi.patch('/players/:id', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const body = req.body ?? {}
	const builtIn = account.id === COACH_ID
	const fields = {}
	const changed = []

	if (typeof body.displayName === 'string' && body.displayName.trim() !== account.display_name) {
		const displayName = body.displayName.trim()
		if (!displayName || displayName.length > 50) return fail(res, 400, 'A display name is 1 to 50 characters.')
		fields.displayName = displayName
		changed.push('display name')
	}
	if (typeof body.username === 'string' && body.username.trim() !== account.username) {
		const username = body.username.trim()
		if (builtIn) return fail(res, 400, "The built-in account's username can't change.")
		if (!/^[A-Za-z0-9._-]{3,25}$/.test(username)) return fail(res, 400, 'Usernames are 3 to 25 letters, numbers, dots, dashes or underscores.')
		const taken = db.prepare('SELECT id FROM accounts WHERE username = ?').get(username)
		if (taken && taken.id !== account.id) return fail(res, 409, 'Another player already has that username.')
		fields.username = username
		changed.push('username')
	}
	if (typeof body.bio === 'string' && body.bio !== account.bio) {
		if (body.bio.length > 1000) return fail(res, 400, 'A bio is at most 1000 characters.')
		fields.bio = body.bio
		changed.push('bio')
	}
	if (typeof body.profileImage === 'string' && body.profileImage.trim() !== account.profile_image) {
		if (!body.profileImage.trim()) return fail(res, 400, 'The profile image needs a name.')
		fields.profileImage = body.profileImage.trim()
		changed.push('profile image')
	}
	for (const [key, label, max] of [['level', 'level', 9999], ['xp', 'XP', 2_000_000_000]]) {
		if (body[key] === undefined || Number(body[key]) === account[key]) continue
		const value = Number(body[key])
		if (!Number.isInteger(value) || value < 0 || value > max) return fail(res, 400, 'The ' + label + ' has to be a whole number from 0 to ' + max + '.')
		fields[key] = value
		changed.push(label)
	}
	if (typeof body.role === 'string' && body.role !== account.role) {
		if (builtIn) return fail(res, 400, "The built-in account's role can't change.")
		if (!(body.role in GAME_ROLES)) return fail(res, 400, 'Unknown role.')
		fields.role = body.role
		changed.push('role (' + body.role + ')')
	}
	if (typeof body.banned === 'boolean' && body.banned !== !!account.banned) {
		if (builtIn) return fail(res, 400, "The built-in account can't be banned.")
		fields.banned = body.banned
		changed.push(body.banned ? 'banned' : 'unbanned')
	}
	if (typeof body.steamId === 'string' && body.steamId.trim() !== (account.steam_id ?? '')) {
		if (builtIn) return fail(res, 400, 'The built-in account has no Steam account.')
		const steamId = parseSteamId(body.steamId)
		if (!steamId) return fail(res, 400, "That isn't a Steam ID. A player account has to belong to one.")
		const other = getAccountBySteamId(steamId)
		if (other && other.id !== account.id) return fail(res, 409, 'That Steam account already belongs to ' + other.username + '.')
		fields.steamId = steamId
		changed.push('Steam account')
	}
	let data
	if (body.data !== undefined) {
		if (body.data === null || typeof body.data !== 'object' || Array.isArray(body.data)) return fail(res, 400, 'The extra account data has to be a JSON object: { ... }')
		if (JSON.stringify(body.data) !== JSON.stringify(accountData(account))) {
			data = body.data
			changed.push('extra data')
		}
	}
	let avatar
	if (body.avatar !== undefined) {
		if (body.avatar !== null && (typeof body.avatar !== 'object' || Array.isArray(body.avatar))) return fail(res, 400, 'The avatar has to be a JSON object: { ... }')
		if (JSON.stringify(body.avatar) !== JSON.stringify(getBlob(account.id, 'avatar'))) {
			avatar = body.avatar
			changed.push(body.avatar === null ? 'avatar reset' : 'avatar')
		}
	}

	if (changed.length === 0) return res.json({ ok: true, changed })
	if (Object.keys(fields).length) updateAccount(account.id, fields)
	if (data !== undefined) setAccountData(account.id, data)
	if (avatar === null) db.prepare("DELETE FROM account_blobs WHERE account_id = ? AND kind = 'avatar'").run(account.id)
	else if (avatar !== undefined) setBlob(account.id, 'avatar', avatar)
	if (fields.banned) {
		db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(account.id)
		clearPresence(account.id)
	}
	audit('admin', 'edited ' + account.username + ': ' + changed.join(', '), { actor: req.login.username, accountId: account.id, data: { changed } })
	res.json({ ok: true, changed })
})

// Ends every session the player has. Their game stops being accepted at once and they log in again.
adminApi.post('/players/:id/signout', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account || account.id === COACH_ID) return fail(res, 404, 'No such player.')
	db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(account.id)
	mergeAccountData(account.id, { tokensValidAfter: Math.floor(Date.now() / 1000) + 1 })
	clearPresence(account.id)
	audit('admin', 'signed ' + account.username + ' out of the game', { actor: req.login.username, accountId: account.id })
	res.json({ ok: true })
})

// Deletes the account and everything saved under it. The username has to be typed back to do it.
adminApi.delete('/players/:id', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	if (account.id === COACH_ID) return fail(res, 400, "The built-in account can't be deleted.")
	if (String(req.body?.confirm ?? '') !== account.username) return fail(res, 400, 'Type the username exactly to delete the account.')
	deleteAccount(account.id)
	clearPresence(account.id)
	audit('admin', 'deleted the account ' + account.username + ' (account ' + account.id + ')', {
		actor: req.login.username,
		accountId: account.id,
		steamId: account.steam_id,
	})
	res.json({ ok: true })
})

// ---- panel logins: the owner only ----

const oneTimePassword = () => randomBytes(9).toString('base64url')

adminApi.post('/logins', need('logins'), (req, res) => {
	const username = String(req.body?.username ?? '').trim()
	const role = String(req.body?.role ?? '')
	if (!/^[a-z0-9_.-]{3,24}$/i.test(username)) return fail(res, 400, 'Usernames are 3 to 24 letters, numbers, dots, dashes or underscores.')
	if (!GRANTABLE.includes(role)) return fail(res, 400, 'A new login can be an Admin or a Moderator.')
	if (db.prepare('SELECT 1 FROM panel_logins WHERE username = ?').get(username)) return fail(res, 409, "There's already a login called " + username + '.')
	const password = oneTimePassword()
	db.prepare('INSERT INTO panel_logins (username, role, password_hash, must_change, created_at) VALUES (?, ?, ?, 1, ?)')
		.run(username, role, hashPassword(password), now())
	audit('admin', 'created a panel login for ' + username + ' (' + role + ')', { actor: req.login.username })
	res.json({ username, role, password })
})

adminApi.post('/logins/:username/reset', need('logins'), (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.params.username)
	if (!row) return fail(res, 404, 'No such login.')
	if (row.role === 'Owner' && row.username.toLowerCase() !== req.login.username.toLowerCase()) return fail(res, 403, "The owner's password can only be changed by the owner.")
	const password = oneTimePassword()
	db.prepare('UPDATE panel_logins SET password_hash = ?, must_change = 1 WHERE username = ?').run(hashPassword(password), row.username)
	db.prepare('DELETE FROM panel_sessions WHERE username = ?').run(row.username)
	audit('admin', "reset " + row.username + "'s panel password", { actor: req.login.username })
	res.json({ username: row.username, password })
})

adminApi.delete('/logins/:username', need('logins'), (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.params.username)
	if (!row) return fail(res, 404, 'No such login.')
	if (row.role === 'Owner') return fail(res, 403, "The owner's login can't be removed.")
	db.prepare('DELETE FROM panel_logins WHERE username = ?').run(row.username)
	audit('admin', "removed " + row.username + "'s panel login", { actor: req.login.username })
	res.json({ ok: true })
})

// ---- server page ----

adminApi.delete('/unanswered', need('server'), (req, res) => {
	clearUnanswered()
	res.json({ ok: true })
})

adminApi.use((_req, res) => fail(res, 404, 'No such panel route.'))
