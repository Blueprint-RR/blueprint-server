// The game's access tokens: HS256 JWTs. The client reads `role` and `scope` out of the token itself
// (that is where in-game developer and moderator powers come from), so the claims matter, not only
// the signature. The claim set follows RecFlare's (packages/jwt), which the 2023 client accepts.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { tokenStillGood } from './accounts.js'
import { GAME_VERSION, signingKey } from './config.js'

export const TOKEN_TTL_SECONDS = 86400

const SCOPES = [
	'profile', 'rn', 'rn.accounts', 'rn.accounts.gc', 'rn.api', 'rn.chat', 'rn.clubs', 'rn.commerce',
	'rn.match.read', 'rn.match.write', 'rn.notify', 'rn.rooms', 'rn.storage', 'offline_access',
]
export const TOKEN_SCOPE = SCOPES.join(' ')

// What each in-game role carries in its token. `communityteam` is what unlocks the dev-only
// settings and the Developer slider on this build.
export const GAME_ROLES = {
	Player: [],
	Moderator: ['moderator'],
	Developer: ['developer', 'moderator', 'screenshare', 'keepsake', 'communityteam'],
}

const b64url = (input) => Buffer.from(input).toString('base64url')

function sign(payload, key = signingKey()) {
	const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
	const body = b64url(JSON.stringify(payload))
	const mac = createHmac('sha256', key).update(head + '.' + body).digest('base64url')
	return head + '.' + body + '.' + mac
}

/** Any claims, signed with the server's key. Used for the token Photon is handed. */
export const signClaims = (payload) => sign(payload)

/** The payload of a token we signed and that has not expired, or null. */
export function verify(token, key = signingKey()) {
	if (typeof token !== 'string') return null
	const parts = token.split('.')
	if (parts.length !== 3) return null
	const expected = createHmac('sha256', key).update(parts[0] + '.' + parts[1]).digest()
	const given = Buffer.from(parts[2], 'base64url')
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
	try {
		const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
		const nowSeconds = Math.floor(Date.now() / 1000)
		if (typeof payload.exp === 'number' && payload.exp < nowSeconds) return null
		if (typeof payload.nbf === 'number' && payload.nbf > nowSeconds + 60) return null
		return payload
	} catch {
		return null
	}
}

/**
 * extraRoles: per-player roles on top of the game role (influencer, junior). privileges: the client's
 * chat restrictions (a junior's BanVChat / BanRmChat). plus: Rec Room Plus, as RecFlare's rn.plus claim.
 */
export function issueAccessToken({ accountId, steamId, role, issuer, version, extraRoles = [], privileges = [], plus = false }) {
	const nowSeconds = Math.floor(Date.now() / 1000)
	return sign({
		iss: issuer,
		aud: issuer,
		nbf: nowSeconds,
		iat: nowSeconds,
		exp: nowSeconds + TOKEN_TTL_SECONDS,
		auth_time: nowSeconds,
		amr: 'cached_login',
		client_id: 'recroom',
		sub: String(accountId),
		idp: 'local',
		platform: 0,
		platform_id: steamId ?? '',
		'rn.ver': version || GAME_VERSION,
		'rn.plat': 0,
		role: ['gameClient', ...new Set([...(GAME_ROLES[role] ?? []), ...extraRoles])],
		...(privileges.length ? { 'rn.privilege': privileges } : {}),
		...(plus ? { 'rn.plus': true } : {}),
		scope: SCOPES,
		jti: randomUUID(),
	})
}

/** The account id a request's bearer token names, or null. */
export function accountIdFromRequest(req) {
	const header = req.headers.authorization
	if (!header || !header.toLowerCase().startsWith('bearer ')) return null
	const payload = verify(header.slice(7).trim())
	// Token subjects are canonical positive ids: "42junk" must not select account 42.
	if (!payload || typeof payload.sub !== 'string' || !/^[1-9]\d*$/.test(payload.sub)) return null
	const id = Number(payload.sub)
	if (!Number.isSafeInteger(id)) return null
	// A ban, a deleted account or "sign out" in the panel ends a token before it expires.
	return tokenStillGood(id, payload.iat) ? id : null
}
