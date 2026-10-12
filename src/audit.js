// The audit log: every game login, everyone turned away, and every change made from the admin panel.
import { AsyncLocalStorage } from 'node:async_hooks'
import { db, now } from './db.js'
import { say } from './log.js'

const insert = db.prepare(
	'INSERT INTO audit (at, kind, actor, steam_id, account_id, text, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
)

/**
 * @param {'login'|'denied'|'admin'|'account'|'economy'|'moderation'|'room'} kind
 *   account: something a player did to their own account; economy: purchases and gifts between players;
 *   moderation: kicks, votes to kick and room bans; room: what players build and change in rooms.
 */
/** Set by the admin panel's API around each request, so a change made there records where it came from. */
export const panelRequest = new AsyncLocalStorage()

export function audit(kind, text, { actor = null, steamId = null, accountId = null, data = {} } = {}) {
	const panel = panelRequest.getStore()
	const details = panel ? { ...data, panelLogin: panel.login ?? undefined, panelIp: panel.ip ?? undefined } : data
	insert.run(now(), kind, actor, steamId, accountId, text, JSON.stringify(details))
	say('audit', (kind + ': ' + (actor ?? steamId ?? '') + ' ' + text).trim())
}

/**
 * The log, newest first. kind narrows to one kind; accountId to one player (as actor or subject); q to entries
 * whose text, actor, Steam id or details mention it; before pages back past an id.
 */
export function readAudit({ kind, limit = 200, before, accountId, q } = {}) {
	const where = []
	const args = []
	if (kind && kind !== 'all') {
		where.push('kind = ?')
		args.push(kind)
	}
	if (before) {
		where.push('id < ?')
		args.push(Number(before))
	}
	if (Number.isSafeInteger(Number(accountId)) && String(accountId ?? '').trim() !== '') {
		where.push("(account_id = ? OR json_extract(data, '$.accountId') = ? OR json_extract(data, '$.to') = ?)")
		args.push(Number(accountId), Number(accountId), Number(accountId))
	}
	const needle = String(q ?? '').trim().toLowerCase()
	if (needle) {
		const like = '%' + needle.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
		where.push("(lower(text) LIKE ? ESCAPE '\\' OR lower(COALESCE(actor, '')) LIKE ? ESCAPE '\\' OR COALESCE(steam_id, '') LIKE ? ESCAPE '\\' OR lower(data) LIKE ? ESCAPE '\\')")
		args.push(like, like, like, like)
	}
	const rows = db
		.prepare('SELECT * FROM audit ' + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ?')
		.all(...args, Math.min(Math.max(Number(limit) || 200, 1), 1000))
	return rows.map((row) => ({
		id: row.id,
		at: row.at,
		kind: row.kind,
		who: row.actor,
		steamId: row.steam_id,
		accountId: row.account_id,
		text: row.text,
		data: JSON.parse(row.data || '{}'),
	}))
}

/** Steam accounts that were turned away and still are not on the whitelist: newest first, one row each. */
export function turnedAway(limit = 50) {
	return db
		.prepare(
			"SELECT steam_id AS steamId, MAX(at) AS at, COUNT(*) AS tries FROM audit " +
				"WHERE kind = 'denied' AND steam_id IS NOT NULL AND steam_id NOT IN (SELECT steam_id FROM whitelist) " +
				'GROUP BY steam_id ORDER BY MAX(id) DESC LIMIT ?'
		)
		.all(limit)
}
