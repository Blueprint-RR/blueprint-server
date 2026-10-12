// The Auth service: who is this, and may they come in.
//
// Routes and reply shapes follow RecFlare's auth worker. What is Blueprint's own is the gate: a Steam
// account gets in only if the whitelist says so, the first login creates its game account, and every
// login and every refusal goes in the audit log.
import { createHash, randomBytes } from 'node:crypto'
import { Router } from 'express'
import { audit } from '../audit.js'
import {
	accountAllowed, accountData, accountsForSteam, banMessage, checkAccess, getAccount, getAccountByUsername, hasBannedAccount, hasPassword, isLinked,
	USERNAME, mergeAccountData, newAccountForSteam, steamIdsOf, usernameTaken,
	passwordMatches, setPassword, touchLogin,
} from '../accounts.js'
import { db, getSetting } from '../db.js'
import { GAME_ROLES, TOKEN_SCOPE, TOKEN_TTL_SECONDS, issueAccessToken } from '../jwt.js'
import { verifySteamTicket } from '../steam.js'
import { say } from '../log.js'
import { hasSlur } from '../slurs.js'
import { clientIp, ipBan, recordIp } from '../ipbans.js'
import { baseUrl, field, optionalAccount, requireAccount } from './common.js'

export const auth = Router()

const STEAM = 0
const STEAM_ID = /^7656119\d{10}$/
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000

import { isStaffRole, maintenanceActive } from '../maintenance.js'
import { placeInOrientation } from './match.js'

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

// Wrong passwords: five for one account within 15 minutes locks its password logins for 15 minutes.
const FAILURE_WINDOW_MS = 15 * 60_000
const MAX_FAILURES = 5
const failures = new Map() // accountId -> [times]
const recentFailures = (accountId) => (failures.get(accountId) ?? []).filter((t) => Date.now() - t < FAILURE_WINDOW_MS)
const lockedOut = (accountId) => recentFailures(accountId).length >= MAX_FAILURES
function failedPassword(account, ip, how) {
	const list = [...recentFailures(account.id), Date.now()]
	failures.set(account.id, list)
	audit('denied', `wrong password for ${account.username} (${how}, from ${ip || 'an unknown address'})` + (list.length >= MAX_FAILURES ? '; password logins locked for 15 minutes' : ''), {
		actor: account.username, accountId: account.id, data: { ip, attempts: list.length },
	})
}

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

function tokenReply(req, res, account, version, steamId = steamIdsOf(account.id)[0] ?? null) {
	const flags = accountData(account)
	recordIp(account.id, clientIp(req))
	res.json({
		access_token: issueAccessToken({
			accountId: account.id,
			steamId,
			role: account.role,
			issuer: baseUrl(req),
			version,
			// Set per player in the panel; they take effect at the player's next login.
			extraRoles: [flags.isInfluencer === true && 'influencer', flags.isJunior === true && 'junior'].filter(Boolean),
			privileges: flags.isJunior === true ? ['BanVChat', 'BanRmChat'] : [],
			plus: flags.hasPlus === true,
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

const cachedLogin = (steamId, account) => ({
	platform: STEAM,
	platformId: steamId,
	accountId: account.id,
	lastLoginTime: account.last_login_at ?? account.created_at,
	requirePassword: false,
})

// The login screen asks which accounts this Steam id can log in as, and shows them as a picker. An
// empty list is what sends the game to its "create account" screen, where the player picks a password;
// the account itself is made by the create_account grant below.
auth.get('/cachedlogin/forplatformid/:platform/:id', (req, res) => {
	const steamId = req.params.id
	if (Number(req.params.platform) !== STEAM || !STEAM_ID.test(steamId)) return res.json([])
	const access = checkAccess(steamId)
	if (!access.allowed) {
		deny(steamId, access.reason)
		return res.json([])
	}
	res.json(accountsForSteam(steamId).map((account) => cachedLogin(steamId, account)))
})

// Friends resolution: the game sends its Steam friends' ids to find which of them play, and lists the
// accounts it gets back on the People screen. Only people who already have accounts. Never the caller's
// own account, nor another account on one of the caller's Steam ids (their alts, or Coach for whoever
// can log in as Coach): those showed the player themselves among their friends.
auth.post('/cachedlogin/forplatformids', optionalAccount, (req, res) => {
	const raw = req.body?.id
	const ids = (Array.isArray(raw) ? raw : raw != null ? [raw] : []).map(String).filter((id) => STEAM_ID.test(id))
	const mine = req.accountId ? new Set(steamIdsOf(req.accountId)) : new Set()
	const ownAccounts = new Set([req.accountId, ...[...mine].flatMap((steamId) => accountsForSteam(steamId).map((a) => a.id))])
	const out = []
	for (const steamId of new Set(ids)) {
		if (mine.has(steamId)) continue
		for (const account of accountsForSteam(steamId)) {
			if (ownAccounts.has(account.id) || out.some((o) => o.accountId === account.id)) continue
			out.push(cachedLogin(steamId, account))
		}
	}
	res.json(out)
})

auth.post('/connect/token', (req, res) => {
	const grant = field(req, 'grant_type')
	const version = field(req, 'ver')
	const blocked = ipBan(clientIp(req))
	if (blocked) return refused(res, 'This connection is banned from Blueprint.' + (blocked.reason ? ` Reason: ${blocked.reason}` : ''))

	if (grant === 'refresh_token') {
		const accountId = redeemRefreshToken(field(req, 'refresh_token'))
		const account = accountId ? getAccount(accountId) : null
		if (!account) return refused(res, 'Your session has expired. Restart the game.')
		const access = accountAllowed(account)
		if (!access.allowed) {
			deny(steamIdsOf(account.id)[0] ?? '', access.reason)
			return refused(res, NOT_ALLOWED[access.reason])
		}
		return tokenReply(req, res, account, version)
	}

	// Logging in with a username (or account id) and password instead of by Steam account.
	if (grant !== 'cached_login' && grant !== 'create_account') {
		// any case, and with or without the @ the game shows usernames with
		const username = field(req, 'username').trim().replace(/^@/, '')
		const postedId = Number(field(req, 'account_id'))
		const account = username ? getAccountByUsername(username) : Number.isSafeInteger(postedId) ? getAccount(postedId) : null
		const ip = clientIp(req)
		if (account && lockedOut(account.id)) return refused(res, 'Too many wrong passwords for that account. Wait a few minutes and try again.')
		// one answer for "no such account", "no password set" and "wrong password", so none of them can be probed
		if (!account || !passwordMatches(account, field(req, 'password'))) {
			if (account) failedPassword(account, ip, 'password login')
			return refused(res, "That username and password don't match.")
		}
		const temp = accountData(account).tempPasswordUntil
		if (typeof temp === 'string' && temp < new Date().toISOString()) {
			audit('denied', 'tried an expired temporary password', { actor: account.username, accountId: account.id, data: { ip } })
			return refused(res, 'That temporary password has expired. Ask staff for a new one.')
		}
		const access = accountAllowed(account)
		if (!access.allowed) {
			if (access.reason !== 'banned') deny(steamIdsOf(account.id)[0] ?? '', access.reason)
			return refused(res, access.reason === 'banned' ? banMessage(account) : NOT_ALLOWED[access.reason])
		}
		failures.delete(account.id)
		touchLogin(account.id)
		// Who used the password, from where: a login from a Steam account that isn't theirs stands out.
		const steamId = STEAM_ID.test(field(req, 'platform_id')) ? field(req, 'platform_id') : null
		const own = steamId !== null && isLinked(account.id, steamId)
		audit('login', `logged in with ${typeof temp === 'string' ? 'the temporary password staff made' : 'their password'} from ${ip || 'an unknown address'}` +
			(steamId === null ? '' : own ? '' : ` on Steam account ${steamId}, which isn't linked to them`), {
			actor: account.username, accountId: account.id, steamId, data: { version, grant, ip, ownSteam: own, temporaryPassword: typeof temp === 'string' },
		})
		return tokenReply(req, res, getAccount(account.id), version)
	}

	// cached_login and create_account come down to the same question: which Steam account is this,
	// and is it allowed in.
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

	// create_account always makes a new account linked to this Steam account. cached_login logs in to
	// the account the picker offered (account_id), which has to be linked to this Steam account: that
	// link is the whole credential. With no account_id it takes the one used last, and a Steam account
	// with none yet gets its first.
	const password = field(req, 'password')
	if (password.length > 200) return refused(res, 'That password is too long.')
	let account
	let isNew = false
	if (grant === 'create_account') {
		if (hasBannedAccount(steamId)) {
			deny(steamId, 'banned')
			return refused(res, banMessage(accountsForSteam(steamId).find((a) => a.banned)))
		}
		// the username typed on the create-account screen, under whichever name the game sends it
		const wanted = ['username', 'Username', 'userName', 'displayName', 'display_name', 'DisplayName'].map((n) => field(req, n).trim().replace(/^@/, '')).find(Boolean) ?? ''
		const usable = wanted && USERNAME.test(wanted) && !hasSlur(wanted) && !usernameTaken(wanted)
		if (wanted && !usable) say('account', `create_account asked for the username "${wanted}", which ${!USERNAME.test(wanted) ? "isn't a valid name" : hasSlur(wanted) ? "isn't allowed" : 'is taken'}; a made-up one was used`)
		account = newAccountForSteam(steamId, { chosen: usable ? wanted : '' })
		isNew = true
		placeInOrientation(account.id) // where the game's new-player flow (username, password) runs
		// The password typed on the game's create-account screen, for the account just made.
		if (password !== '') setPassword(account.id, password)
	} else {
		const postedId = field(req, 'account_id').trim()
		if (postedId !== '') {
			account = /^\d+$/.test(postedId) ? getAccount(Number(postedId)) : null
			if (!account || !isLinked(account.id, steamId)) return refused(res, "That account isn't linked to your Steam account.")
		} else {
			account = accountsForSteam(steamId)[0]
			if (!account) {
				account = newAccountForSteam(steamId)
				isNew = true
			}
		}
		if (account.banned) {
			deny(steamId, 'banned')
			return refused(res, banMessage(account))
		}
		// The Steam link is the credential here, so no password is needed. But one that is typed has to be
		// right: a wrong password used to be ignored, and the login went through anyway.
		if (password !== '' && hasPassword(account)) {
			if (lockedOut(account.id)) return refused(res, 'Too many wrong passwords for that account. Wait a few minutes and try again.')
			if (!passwordMatches(account, password)) {
				failedPassword(account, clientIp(req), 'Steam login')
				return refused(res, "That password isn't right.")
			}
			failures.delete(account.id)
		}
	}
	if (maintenanceActive() && !isStaffRole(account.role)) {
		deny(steamId, 'maintenance')
		return refused(res, 'Blueprint is down for maintenance. Try again soon.')
	}
	if (isNew) {
		audit('account', 'account ' + account.username + ' (account ' + account.id + ') was created by the game' + (password !== '' ? ', with a password' : ''), {
			actor: account.username, steamId, accountId: account.id,
		})
	}
	touchLogin(account.id)
	audit('login', ticket.ok ? 'logged in' : 'logged in (Steam ticket not checked: ' + ticket.reason + ')', {
		actor: account.username,
		steamId,
		accountId: account.id,
		data: { verified: ticket.ok, version, grant, device: field(req, 'device_class') },
	})
	tokenReply(req, res, getAccount(account.id), version, steamId)
})

// Setting or changing your own password from inside the game. The first time, there is no old one.
auth.post('/account/me/changepassword', requireAccount, (req, res) => {
	const account = getAccount(req.accountId)
	if (!account) return res.status(404).end()
	const oldPassword = field(req, 'oldPassword')
	const newPassword = field(req, 'newPassword')
	if (newPassword === '') return res.status(400).json({ success: false, error: 'You must enter a new password.' })
	if (newPassword.length > 200) return res.status(400).json({ success: false, error: 'That password is too long.' })
	if (hasPassword(account) && !passwordMatches(account, oldPassword)) {
		return res.status(400).json({ success: false, error: 'Your old password is incorrect.' })
	}
	setPassword(account.id, newPassword)
	if (accountData(account).tempPasswordUntil !== undefined) mergeAccountData(account.id, { tempPasswordUntil: undefined }) // their own now
	audit('account', (hasPassword(account) ? 'changed' : 'set') + ' their game password', { actor: account.username, accountId: account.id, data: { ip: clientIp(req) } })
	res.json({ success: true })
})

// Bare JSON booleans, as the client expects.
for (const [route, claim] of [['developer', 'developer'], ['moderator', 'moderator']]) {
	auth.get('/role/' + route + '/:id', (req, res) => {
		const account = getAccount(Number(req.params.id))
		if (!account) return res.status(404).end()
		res.json((GAME_ROLES[account.role] ?? []).includes(claim))
	})
}
