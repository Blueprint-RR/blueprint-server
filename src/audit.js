// The audit log: every game login, everyone turned away, and every change made from the admin panel.
import { db, now } from './db.js'
import { say } from './log.js'

const insert = db.prepare(
	'INSERT INTO audit (at, kind, actor, steam_id, account_id, text, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
)

/** @param {'login'|'denied'|'admin'|'account'} kind  (account = something a player did to their own account) */
export function audit(kind, text, { actor = null, steamId = null, accountId = null, data = {} } = {}) {
	insert.run(now(), kind, actor, steamId, accountId, text, JSON.stringify(data))
	say('audit', (kind + ': ' + (actor ?? steamId ?? '') + ' ' + text).trim())
}

export function readAudit({ kind, limit = 200, before } = {}) {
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
