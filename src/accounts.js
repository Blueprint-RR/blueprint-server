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

export const getAccount = (id) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) ?? null
export const getAccountBySteamId = (steamId) => db.prepare('SELECT * FROM accounts WHERE steam_id = ?').get(steamId) ?? null
export const listAccounts = () => db.prepare('SELECT * FROM accounts ORDER BY id').all()

export function searchAccounts(name, limit = 20) {
	const like = String(name).replace(/[\\%_]/g, (ch) => '\\' + ch) + '%'
	return db
		.prepare("SELECT * FROM accounts WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' ORDER BY id LIMIT ?")
		.all(like, like, limit)
}

// ---- whitelist ----

export const getWhitelistEntry = (steamId) => db.prepare('SELECT * FROM whitelist WHERE steam_id = ?').get(steamId) ?? null

/** May this Steam account play? `reason` says why not, in words the audit log can show. */
export function checkAccess(steamId) {
	const account = getAccountBySteamId(steamId)
	if (account?.banned) return { allowed: false, reason: 'banned' }
	if (!getSetting('whitelistOn')) return { allowed: true }
	const entry = getWhitelistEntry(steamId)
	if (!entry) return { allowed: false, reason: 'not on the whitelist' }
	if (!entry.allowed) return { allowed: false, reason: 'paused on the whitelist' }
	return { allowed: true }
}

// ---- creating accounts ----

function freeUsername(wanted) {
	// Rec Room usernames: letters, digits, dot, dash, underscore.
	const base = (wanted || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 20) || 'Player'
	const taken = (name) => !!db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(name)
	if (!taken(base)) return base
	for (let n = 2; n < 10000; n++) if (!taken(base + n)) return base + n
	return base + Date.now()
}

/** The account for a Steam id, made on the spot the first time that Steam account is let in. */
export function ensureAccountForSteam(steamId) {
	const existing = getAccountBySteamId(steamId)
	if (existing) return existing
	return transaction(() => {
		const again = getAccountBySteamId(steamId)
		if (again) return again
		const entry = getWhitelistEntry(steamId)
		const id = nextAccountId()
		const owner = getSetting('ownerSteamId')
		const isOwner = owner ? owner === steamId : id === OWNER_ID
		// a whitelist name if an admin gave one, otherwise a Rec Room style name like SwiftKoala4821
		const username = entry?.name?.trim() ? freeUsername(entry.name) : juniorName((name) => !!db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(name))
		db.prepare(
			'INSERT INTO accounts (id, username, display_name, steam_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
		).run(id, username, entry?.name?.trim() || username, steamId, isOwner ? 'Developer' : 'Player', now())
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

/** An account made by hand from the admin panel. With no Steam id it is a built-in style account nobody logs in to. */
export function createAccount({ username, displayName, steamId, role }) {
	return transaction(() => {
		const id = nextAccountId()
		db.prepare(
			'INSERT INTO accounts (id, username, display_name, steam_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
		).run(id, username, displayName || username, steamId || null, role || 'Player', now())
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

export const getAccountByUsername = (username) => db.prepare('SELECT * FROM accounts WHERE username = ?').get(username) ?? null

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
		isJunior: false,
		platforms: account.steam_id ? 1 : 0, // bitmask; bit 0 is Steam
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

export function updateAccount(id, fields) {
	const columns = {
		username: 'username', displayName: 'display_name', bio: 'bio', profileImage: 'profile_image',
		role: 'role', banned: 'banned', level: 'level', xp: 'xp', steamId: 'steam_id',
	}
	const sets = []
	const args = []
	for (const [key, value] of Object.entries(fields)) {
		if (!(key in columns)) continue
		sets.push(columns[key] + ' = ?')
		args.push(key === 'banned' ? (value ? 1 : 0) : value)
	}
	if (sets.length) db.prepare('UPDATE accounts SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, id)
	return getAccount(id)
}

/** Replaces everything in the account's free-form data, as the admin panel's editor does. */
export function setAccountData(id, data) {
	db.prepare('UPDATE accounts SET data = ? WHERE id = ?').run(JSON.stringify(data), id)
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
	return getAccount(id)
}
