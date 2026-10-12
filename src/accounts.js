// Game accounts and the whitelist that decides which Steam accounts get one.
import { db, getSetting, now, transaction } from './db.js'
import { juniorName } from './names.js'
import { checkPassword, hashPassword } from './passwords.js'

// Account ids simply count up: Coach is 1, and each new account takes the next number. So the first
// player account ever created is 2, which on lunar's servers is his. Ids are never reused and nothing
// may ever move an existing account to a different id.
export const COACH_ID = 1
export const OWNER_ID = 2

if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(COACH_ID)) {
	db.prepare(
		"INSERT INTO accounts (id, username, display_name, role, level, created_at) VALUES (?, 'Coach', 'Coach', 'Developer', 99, ?)"
	).run(COACH_ID, now())
}
// Coach's defaults, given once (whatever the panel changes afterwards stays): the Maker Pen everywhere,
// the devlocker and Rec Room Plus (not the influencer program), and every cheer badge.
if (db.prepare("SELECT json_type(data, '$.coachDefaults') AS t FROM accounts WHERE id = ?").get(COACH_ID).t === null) {
	db.prepare(`UPDATE accounts SET data = json_set(data, '$.makerPenEverywhere', json('true'), '$.devLocker', json('true'), '$.hasPlus', json('true'),
		'$.coachDefaults', json('true')) WHERE id = ?`).run(COACH_ID)
}
// every cheer badge, at 100 of each (one cheer may not unlock a badge in game)
if (db.prepare("SELECT json_type(data, '$.coachBadges') AS t FROM accounts WHERE id = ?").get(COACH_ID).t === null) {
	db.prepare(`INSERT INTO reputation (account_id, cheer_general, cheer_helpful, cheer_creative, cheer_great_host, cheer_sportsman) VALUES (?, 100, 100, 100, 100, 100)
		ON CONFLICT(account_id) DO UPDATE SET cheer_general = MAX(cheer_general, 100), cheer_helpful = MAX(cheer_helpful, 100),
			cheer_creative = MAX(cheer_creative, 100), cheer_great_host = MAX(cheer_great_host, 100), cheer_sportsman = MAX(cheer_sportsman, 100)`).run(COACH_ID)
	db.prepare("UPDATE accounts SET data = json_set(data, '$.coachBadges', json('true')) WHERE id = ?").run(COACH_ID)
}

// Accounts made before names were generated were called Player<id>. Give each one a proper name once,
// and rename the dorm that was named after it. Anyone who already chose a display name keeps it.
{
	const taken = (name) => !!db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(name)
	for (const old of db.prepare("SELECT id, username, display_name FROM accounts WHERE username GLOB 'Player[0-9]*'").all()) {
		if (!/^Player\d+$/.test(old.username)) continue
		const name = juniorName(taken)
		db.prepare('UPDATE accounts SET username = ?, display_name = CASE WHEN display_name = username THEN ? ELSE display_name END WHERE id = ?')
			.run(name, name, old.id)
		const dorm = db.prepare('SELECT id, data FROM rooms WHERE creator_id = ? AND is_dorm = 1 AND name = ?').get(old.id, '@' + old.username + "'s Dorm")
		if (dorm && !db.prepare('SELECT 1 FROM rooms WHERE name = ?').get('@' + name + "'s Dorm")) {
			const room = JSON.parse(dorm.data)
			room.Name = '@' + name + "'s Dorm"
			db.prepare('UPDATE rooms SET name = ?, data = ? WHERE id = ?').run(room.Name, JSON.stringify(room), dorm.id)
		}
	}
}

/** A timed ban that has run out is lifted the first time the account is read after it. */
function current(row) {
	if (row?.banned && row.banned_until && Date.parse(row.banned_until) <= Date.now()) {
		db.prepare('UPDATE accounts SET banned = 0, ban_reason = NULL, banned_until = NULL WHERE id = ?').run(row.id)
		return { ...row, banned: 0, ban_reason: null, banned_until: null }
	}
	return row
}

export const getAccount = (id) => current(db.prepare('SELECT * FROM accounts WHERE id = ?').get(id)) ?? null

// ---- Steam links ----

/** Every account a Steam account can log in as, the most recently used first. */
export const accountsForSteam = (steamId) =>
	db.prepare(
		'SELECT a.* FROM steam_links l JOIN accounts a ON a.id = l.account_id WHERE l.steam_id = ? ' +
			'ORDER BY COALESCE(a.last_login_at, a.created_at) DESC, a.id'
	).all(steamId).map(current)

/** The Steam accounts that can log in as this account, in the order they were linked. */
export const steamIdsOf = (accountId) =>
	db.prepare('SELECT steam_id FROM steam_links WHERE account_id = ? ORDER BY linked_at, steam_id').all(accountId).map((row) => row.steam_id)

export const isLinked = (accountId, steamId) =>
	!!db.prepare('SELECT 1 FROM steam_links WHERE account_id = ? AND steam_id = ?').get(accountId, steamId)

export function linkSteam(accountId, steamId) {
	db.prepare('INSERT OR IGNORE INTO steam_links (steam_id, account_id, linked_at) VALUES (?, ?, ?)').run(steamId, accountId, now())
}

export function unlinkSteam(accountId, steamId) {
	return db.prepare('DELETE FROM steam_links WHERE account_id = ? AND steam_id = ?').run(accountId, steamId).changes > 0
}
export const listAccounts = () => db.prepare('SELECT * FROM accounts ORDER BY id').all().map(current)

export function searchAccounts(name, limit = 20) {
	const like = String(name).replace(/[\\%_]/g, (ch) => '\\' + ch) + '%'
	return db
		.prepare("SELECT * FROM accounts WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' ORDER BY id LIMIT ?")
		.all(like, like, limit).map(current)
}

// ---- whitelist ----

export const getWhitelistEntry = (steamId) => db.prepare('SELECT * FROM whitelist WHERE steam_id = ?').get(steamId) ?? null

/** May this Steam account play? `reason` says why not, in words the audit log can show. Bans are on
 * accounts, not Steam accounts: see accountAllowed. */
export function checkAccess(steamId) {
	if (!getSetting('whitelistOn')) return { allowed: true }
	const entry = getWhitelistEntry(steamId)
	if (!entry) return { allowed: false, reason: 'not on the whitelist' }
	if (!entry.allowed) return { allowed: false, reason: 'paused on the whitelist' }
	return { allowed: true }
}

/** May this account be logged in to, by token refresh or password? Banned no; otherwise, with the
 * whitelist on, at least one of its Steam accounts has to be on it. An account with no Steam account
 * at all (made in the panel for password logins) is only gated by its ban. */
export function accountAllowed(account) {
	if (account.banned) return { allowed: false, reason: 'banned' }
	const links = steamIdsOf(account.id)
	if (links.length === 0) return { allowed: true }
	const checks = links.map(checkAccess)
	return checks.find((c) => c.allowed) ?? checks[0]
}

/** What a banned player is told: for how long, and why. */
export function banMessage(account) {
	const until = account?.banned_until ? new Date(account.banned_until) : null
	const when = until ? `until ${until.toUTCString().replace(/:\d\d GMT$/, ' UTC')}` : 'permanently'
	return `This account is banned from Blueprint ${when}.` + (account?.ban_reason ? ` Reason: ${account.ban_reason}` : '')
}

/** A Steam account with a banned account can't make more: a ban would mean nothing otherwise. */
export const hasBannedAccount = (steamId) => accountsForSteam(steamId).some((account) => account.banned)

// ---- creating accounts ----

function freeUsername(wanted) {
	// Rec Room usernames: letters, digits, dot, dash, underscore.
	const base = (wanted || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 20) || 'Player'
	const taken = (name) => !!db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(name)
	if (!taken(base)) return base
	for (let n = 2; n < 10000; n++) if (!taken(base + n)) return base + n
	return base + Date.now()
}

/** A username a player may pick: Rec Room's letters, digits, dot, dash and underscore. */
export const USERNAME = /^[A-Za-z0-9._-]{3,25}$/
export const usernameTaken = (name, exceptId = null) => {
	const row = db.prepare('SELECT id FROM accounts WHERE lower(username) = lower(?)').get(name)
	return !!row && row.id !== exceptId
}

/**
 * A new account linked to a Steam account. A Steam account can make as many as it likes. Its username is the
 * one the player picked on the create-account screen when that one is free (chosen); otherwise the first account
 * takes the whitelist name if an admin gave one, and the rest get a Rec Room style name like SwiftKoala4821.
 */
export function newAccountForSteam(steamId, { chosen = '' } = {}) {
	return transaction(() => {
		const entry = getWhitelistEntry(steamId)
		const first = accountsForSteam(steamId).length === 0
		const id = nextAccountId()
		const owner = getSetting('ownerSteamId')
		const isOwner = owner ? owner === steamId : id === OWNER_ID
		const picked = chosen && USERNAME.test(chosen) && !usernameTaken(chosen) ? chosen : ''
		const named = !picked && first && entry?.name?.trim()
		const username = picked || (named ? freeUsername(entry.name) : juniorName((name) => !!db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(name)))
		db.prepare('INSERT INTO accounts (id, username, display_name, role, created_at) VALUES (?, ?, ?, ?, ?)')
			.run(id, username, named ? entry.name.trim() : username, isOwner ? 'Developer' : 'Player', now())
		linkSteam(id, steamId)
		return getAccount(id)
	})
}

/**
 * The next account id. It counts up from the highest id ever handed out, kept in the settings table,
 * so deleting the newest account does not give its number to someone else.
 */
function nextAccountId() {
	const highest = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM accounts').get().id
	const row = db.prepare("SELECT value FROM settings WHERE key = 'lastAccountId'").get()
	const id = Math.max(highest, row ? Number(JSON.parse(row.value)) : 0) + 1
	db.prepare("INSERT INTO settings (key, value) VALUES ('lastAccountId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
		.run(JSON.stringify(id))
	return id
}

/** An account made by hand from the admin panel. With no Steam id only a password gets into it. */
export function createAccount({ username, displayName, steamId, role }) {
	return transaction(() => {
		const id = nextAccountId()
		db.prepare('INSERT INTO accounts (id, username, display_name, role, created_at) VALUES (?, ?, ?, ?, ?)')
			.run(id, username, displayName || username, role || 'Player', now())
		if (steamId) linkSteam(id, steamId)
		return getAccount(id)
	})
}

// ---- passwords ----

export const hasPassword = (account) => !!account?.password_hash

/** Hashes the password and stores the hash. The password itself is never written anywhere. */
export function setPassword(accountId, password) {
	db.prepare('UPDATE accounts SET password_hash = ? WHERE id = ?').run(hashPassword(password), accountId)
}

export function clearPassword(accountId) {
	db.prepare('UPDATE accounts SET password_hash = NULL WHERE id = ?').run(accountId)
}

export const passwordMatches = (account, password) => hasPassword(account) && checkPassword(password, account.password_hash)

export const getAccountByUsername = (username) => current(db.prepare('SELECT * FROM accounts WHERE username = ?').get(username)) ?? null

export function touchLogin(accountId) {
	db.prepare('UPDATE accounts SET last_login_at = ? WHERE id = ?').run(now(), accountId)
}

// ---- what the game sees ----

function extra(account) {
	try {
		return JSON.parse(account.data || '{}')
	} catch {
		return {}
	}
}

/**
 * The public account shape. camelCase, and `juniorState` / `parentAccountId` are left out entirely:
 * sending them as null makes the client's enum parser throw (RecFlare accounts notes).
 */
export function toAccountDto(account) {
	const more = extra(account)
	return {
		accountId: account.id,
		username: account.username,
		displayName: account.display_name,
		profileImage: account.profile_image,
		bannerImage: more.bannerImage ?? '',
		displayEmoji: more.displayEmoji ?? '',
		isJunior: more.isJunior === true,
		platforms: steamIdsOf(account.id).length ? 1 : 0, // bitmask; bit 0 is Steam
		personalPronouns: more.personalPronouns ?? 0,
		identityFlags: more.identityFlags ?? 0,
		createdAt: account.created_at,
	}
}

/** `/account/me`: the public shape plus what only the owner of the account may see. */
export function toSelfAccountDto(account) {
	const more = extra(account)
	return {
		...toAccountDto(account),
		email: more.email ?? '',
		birthday: '1904-01-01T00:00:00.000Z',
		availableUsernameChanges: more.availableUsernameChanges ?? 3,
	}
}

/** An account nobody has made yet. Reads never 404: the client expects one entry per id it asked for. */
export function placeholderAccount(id) {
	return {
		id,
		username: 'Player' + id,
		display_name: 'Player' + id,
		profile_image: 'DefaultProfileImage.jpg',
		steam_id: null,
		bio: '',
		data: '{}',
		created_at: now(),
	}
}

// Who wants to hear that an account changed (the game is told live; see recnet/accounts.js).
const changeListeners = []
export const onAccountChanged = (fn) => changeListeners.push(fn)
function changed(id, fields) {
	for (const fn of changeListeners) {
		try { fn(id, fields) } catch (err) { console.error('[accounts] change listener: ' + err.message) }
	}
}

export function updateAccount(id, fields) {
	const columns = {
		username: 'username', displayName: 'display_name', bio: 'bio', profileImage: 'profile_image',
		role: 'role', banned: 'banned', level: 'level', xp: 'xp', banReason: 'ban_reason', bannedUntil: 'banned_until',
	}
	if (fields.banned === false) fields = { ...fields, banReason: null, bannedUntil: null }
	const sets = []
	const args = []
	for (const [key, value] of Object.entries(fields)) {
		if (!(key in columns)) continue
		sets.push(columns[key] + ' = ?')
		args.push(key === 'banned' ? (value ? 1 : 0) : value)
	}
	if (sets.length) {
		db.prepare('UPDATE accounts SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, id)
		changed(id, fields)
	}
	return getAccount(id)
}

/** Replaces everything in the account's free-form data, as the admin panel's editor does. */
export function setAccountData(id, data) {
	db.prepare('UPDATE accounts SET data = ? WHERE id = ?').run(JSON.stringify(data), id)
	changed(id, data)
	return getAccount(id)
}

export const accountData = (account) => extra(account)

/** Removes an account and everything stored under it. Its whitelist entry, if any, is left alone. */
export function deleteAccount(id) {
	db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
}

/**
 * Is a token issued at `issuedAt` (seconds) still good for this account? Not if the account is gone or
 * banned, and not if it was issued before the account was last signed out from the panel.
 */
export function tokenStillGood(id, issuedAt) {
	const account = getAccount(id)
	if (!account || account.banned) return false
	const after = extra(account).tokensValidAfter
	return !(typeof after === 'number' && typeof issuedAt === 'number' && issuedAt < after)
}

export function mergeAccountData(id, patch) {
	const account = getAccount(id)
	if (!account) return null
	db.prepare('UPDATE accounts SET data = ? WHERE id = ?').run(JSON.stringify({ ...extra(account), ...patch }), id)
	changed(id, patch)
	return getAccount(id)
}
