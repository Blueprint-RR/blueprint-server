// The Auth service: who is this, and may they come in.
//
// Routes and reply shapes follow RecFlare's auth worker. What is Blueprint's own is the gate: a Steam
// account gets in only if the whitelist says so, the first login creates its game account, and every
// login and every refusal goes in the audit log.
import { createHash, randomBytes } from 'node:crypto'
import { Router } from 'express'
import { audit } from '../audit.js'
import { checkAccess, ensureAccountForSteam, getAccount, touchLogin } from '../accounts.js'
import { db, getSetting } from '../db.js'
import { GAME_ROLES, TOKEN_SCOPE, TOKEN_TTL_SECONDS, issueAccessToken } from '../jwt.js'
import { verifySteamTicket } from '../steam.js'
import { baseUrl, field } from './common.js'

export const auth = Router()

const STEAM = 0
const STEAM_ID = /^7656119\d{10}$/
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000

const NOT_ALLOWED = {
	'not on the whitelist': "This Steam account isn't on the Blueprint whitelist. Ask lunar to add you.",
	'paused on the whitelist': 'Your access to Blueprint is paused. Ask lunar.',
	banned: 'This account is banned from Blueprint.',
}

// The game retries a refused login every few seconds. One audit row a minute per Steam id is plenty.
const lastDenied = new Map()
function deny(steamId, reason, data = {}) {
	const key = steamId + '|' + reason
	if (Date.now() - (lastDenied.get(key) ?? 0) < 60_000) return
	lastDenied.set(key, Date.now())
	audit('denied', 'was turned away: ' + reason, { steamId, data })
}

const hashToken = (token) => createHash('sha256').update(token).digest('hex')

function issueRefreshToken(accountId) {
	const token = randomBytes(32).toString('base64url')
	db.prepare('INSERT INTO refresh_tokens (token_hash, account_id, expires_at) VALUES (?, ?, ?)')
		.run(hashToken(token), accountId, new Date(Date.now() + REFRESH_TTL_MS).toISOString())
	return token
}

/** Redeems a refresh token (single use) and returns the account id it was for, or null. */
function redeemRefreshToken(token) {
	const hash = hashToken(token)
	const row = db.prepare('SELECT account_id, expires_at FROM refresh_tokens WHERE token_hash = ?').get(hash)
	if (!row) return null
	db.prepare('DELETE FROM refresh_tokens WHERE token_hash = ?').run(hash)
	return row.expires_at > new Date().toISOString() ? row.account_id : null
}

const refused = (res, description) => res.status(400).json({ error: 'invalid_grant', error_description: description })

function tokenReply(req, res, account, version) {
	res.json({
		access_token: issueAccessToken({
			accountId: account.id,
			steamId: account.steam_id,
			role: account.role,
			issuer: baseUrl(req),
			version,
		}),
		expires_in: TOKEN_TTL_SECONDS,
		token_type: 'Bearer',
		refresh_token: issueRefreshToken(account.id),
		scope: TOKEN_SCOPE,
		key: '8oQ+e+WQaOBPbEcakhqs3dwZZdOmmyDUmJSD9u4AHMY=',
	})
}

// The anticheat handshake. The client only needs well-formed base64 back; the patch answers the rest.
auth.get('/eac/challenge', (_req, res) => res.type('text/plain').send('"AA=="'))

// The login screen asks which accounts belong to this Steam id. A whitelisted Steam account that has
// never logged in gets its game account made right here, so the client never has to walk through
// account creation.
auth.get('/cachedlogin/forplatformid/:platform/:id', (req, res) => {
	const steamId = req.params.id
	if (Number(req.params.platform) !== STEAM || !STEAM_ID.test(steamId)) return res.json([])
	const access = checkAccess(steamId)
	if (!access.allowed) {
		deny(steamId, access.reason)
		return res.json([])
	}
	const account = ensureAccountForSteam(steamId)
	res.json([
		{
			platform: STEAM,
			platformId: steamId,
			accountId: account.id,
			lastLoginTime: account.last_login_at ?? account.created_at,
			requirePassword: false,
		},
	])
})

// Friends resolution: many platform ids at once, flattened. Only people who already have accounts.
auth.post('/cachedlogin/forplatformids', (req, res) => {
	const raw = req.body?.id
	const ids = (Array.isArray(raw) ? raw : raw != null ? [raw] : []).map(String).filter((id) => STEAM_ID.test(id))
	const out = []
	for (const steamId of ids) {
		const account = db.prepare('SELECT * FROM accounts WHERE steam_id = ?').get(steamId)
		if (account) {
			out.push({
				platform: STEAM,
				platformId: steamId,
				accountId: account.id,
				lastLoginTime: account.last_login_at ?? account.created_at,
				requirePassword: false,
			})
		}
	}
	res.json(out)
})

auth.post('/connect/token', (req, res) => {
	const grant = field(req, 'grant_type')
	const version = field(req, 'ver')

	if (grant === 'refresh_token') {
		const accountId = redeemRefreshToken(field(req, 'refresh_token'))
		const account = accountId ? getAccount(accountId) : null
		if (!account || !account.steam_id) return refused(res, 'Your session has expired. Restart the game.')
		const access = checkAccess(account.steam_id)
		if (!access.allowed) {
			deny(account.steam_id, access.reason)
			return refused(res, NOT_ALLOWED[access.reason])
		}
		return tokenReply(req, res, account, version)
	}

	// Every other grant (cached_login, create_account, password) comes down to the same question here:
	// which Steam account is this, and is it allowed in.
	const claimed = field(req, 'platform_id')
	const ticket = verifySteamTicket(field(req, 'platform_auth'))
	let steamId
	if (ticket.ok) {
		steamId = ticket.steamId
	} else if (getSetting('requireSteamTicket')) {
		if (STEAM_ID.test(claimed)) deny(claimed, 'Steam could not confirm the login (' + ticket.reason + ')')
		return refused(res, "Steam couldn't confirm who you are. Start Steam, then start the game again.")
	} else if (STEAM_ID.test(claimed)) {
		steamId = claimed
	} else {
		return refused(res, 'Blueprint only takes Steam logins.')
	}

	const access = checkAccess(steamId)
	if (!access.allowed) {
		deny(steamId, access.reason, { verified: ticket.ok })
		return refused(res, NOT_ALLOWED[access.reason])
	}

	const account = ensureAccountForSteam(steamId)
	touchLogin(account.id)
	audit('login', ticket.ok ? 'logged in' : 'logged in (Steam ticket not checked: ' + ticket.reason + ')', {
		actor: account.username,
		steamId,
		accountId: account.id,
		data: { verified: ticket.ok, version, grant, device: field(req, 'device_class') },
	})
	tokenReply(req, res, getAccount(account.id), version)
})

// Bare JSON booleans, as the client expects.
for (const [route, claim] of [['developer', 'developer'], ['moderator', 'moderator']]) {
	auth.get('/role/' + route + '/:id', (req, res) => {
		const account = getAccount(Number(req.params.id))
		if (!account) return res.status(404).end()
		res.json((GAME_ROLES[account.role] ?? []).includes(claim))
	})
}
