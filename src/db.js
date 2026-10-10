// One SQLite file holds everything. node:sqlite ships with Node, so there is nothing native to build.
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { DATA_DIR } from './config.js'

export const db = new DatabaseSync(join(DATA_DIR, 'blueprint.db'))
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;')

// Each entry runs once, in order. Never edit one that has shipped: add a new one.
const MIGRATIONS = [
	`
	CREATE TABLE accounts (
		id            INTEGER PRIMARY KEY,
		username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
		display_name  TEXT NOT NULL,
		steam_id      TEXT UNIQUE,                 -- null for built-in accounts such as Coach
		role          TEXT NOT NULL DEFAULT 'Player',   -- Player | Moderator | Developer (in game)
		banned        INTEGER NOT NULL DEFAULT 0,
		profile_image TEXT NOT NULL DEFAULT 'DefaultProfileImage.jpg',
		bio           TEXT NOT NULL DEFAULT '',
		data          TEXT NOT NULL DEFAULT '{}',  -- everything else the game stores on an account
		level         INTEGER NOT NULL DEFAULT 1,
		xp            INTEGER NOT NULL DEFAULT 0,
		created_at    TEXT NOT NULL,
		last_login_at TEXT
	);

	-- Steam accounts that may log in to the game.
	CREATE TABLE whitelist (
		steam_id      TEXT PRIMARY KEY,
		name          TEXT NOT NULL DEFAULT '',
		allowed       INTEGER NOT NULL DEFAULT 1,
		added_by      TEXT NOT NULL,
		added_at      TEXT NOT NULL
	);

	-- Logins for the admin panel. Nothing to do with Steam or with game accounts.
	CREATE TABLE panel_logins (
		username        TEXT PRIMARY KEY COLLATE NOCASE,
		role            TEXT NOT NULL,             -- Owner | Admin | Moderator
		password_hash   TEXT NOT NULL,
		must_change     INTEGER NOT NULL DEFAULT 0,
		created_at      TEXT NOT NULL,
		last_sign_in_at TEXT
	);
	CREATE TABLE panel_sessions (
		token_hash TEXT PRIMARY KEY,
		username   TEXT NOT NULL REFERENCES panel_logins(username) ON DELETE CASCADE ON UPDATE CASCADE,
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL
	);

	CREATE TABLE audit (
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		at         TEXT NOT NULL,
		kind       TEXT NOT NULL,                  -- login | denied | admin
		actor      TEXT,                           -- panel login or player name, when there is one
		steam_id   TEXT,
		account_id INTEGER,
		text       TEXT NOT NULL,
		data       TEXT NOT NULL DEFAULT '{}'
	);
	CREATE INDEX audit_at ON audit(at DESC);
	CREATE INDEX audit_kind ON audit(kind, at DESC);

	CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

	CREATE TABLE refresh_tokens (
		token_hash TEXT PRIMARY KEY,
		account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
		expires_at TEXT NOT NULL
	);
	`,
	`
	-- Things the game stores per account as one opaque blob it reads back whole: the avatar, and so on.
	CREATE TABLE account_blobs (
		account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
		kind       TEXT NOT NULL,
		data       TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (account_id, kind)
	);
	`,
]

db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
const applied = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_version').get().v
for (let i = applied; i < MIGRATIONS.length; i++) {
	db.exec('BEGIN')
	try {
		db.exec(MIGRATIONS[i])
		db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(i + 1)
		db.exec('COMMIT')
	} catch (err) {
		db.exec('ROLLBACK')
		throw new Error(`database migration ${i + 1} failed: ${err.message}`)
	}
}

export const now = () => new Date().toISOString()

/** Run several statements as one unit: all of them land, or none do. */
export function transaction(fn) {
	db.exec('BEGIN IMMEDIATE')
	try {
		const result = fn()
		db.exec('COMMIT')
		return result
	} catch (err) {
		db.exec('ROLLBACK')
		throw err
	}
}

// ---- settings: small server-wide switches the admin panel can flip ----

const DEFAULTS = {
	whitelistOn: true,
	// Steam proves who is logging in. With this off, a login whose Steam ticket cannot be checked is
	// still let in on the Steam id the game claims, and marked "unverified" in the audit log.
	requireSteamTicket: false,
	// The Steam account that gets game account 2 (the owner's id on lunar's servers). Empty = nobody.
	ownerSteamId: '',
}

export function getSetting(key) {
	const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
	if (!row) return DEFAULTS[key]
	try {
		return JSON.parse(row.value)
	} catch {
		return DEFAULTS[key]
	}
}

export function setSetting(key, value) {
	if (!(key in DEFAULTS)) throw new Error(`unknown setting ${key}`)
	db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
		.run(key, JSON.stringify(value))
}

// ---- per-account blobs ----

export function getBlob(accountId, kind) {
	const row = db.prepare('SELECT data FROM account_blobs WHERE account_id = ? AND kind = ?').get(accountId, kind)
	if (!row) return null
	try {
		return JSON.parse(row.data)
	} catch {
		return null
	}
}

export function setBlob(accountId, kind, value) {
	db.prepare(
		'INSERT INTO account_blobs (account_id, kind, data, updated_at) VALUES (?, ?, ?, ?) ' +
			'ON CONFLICT(account_id, kind) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
	).run(accountId, kind, JSON.stringify(value), now())
}

export const allSettings = () => Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, getSetting(key)]))
