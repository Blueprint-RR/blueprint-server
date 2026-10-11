// The IP addresses each account logs in from, and IP bans: a banned address can't log in to any
// account. The address is the connection's own (Blueprint isn't set up behind a proxy, so a forwarded
// header would only be something a client made up).
import { db, now } from './db.js'

export const clientIp = (req) => String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '')

export function recordIp(accountId, ip) {
	if (!ip) return
	db.prepare(`INSERT INTO account_ips (account_id, ip, first_seen, last_seen, logins) VALUES (?, ?, ?, ?, 1)
		ON CONFLICT(account_id, ip) DO UPDATE SET last_seen = excluded.last_seen, logins = logins + 1`).run(accountId, ip, now(), now())
}

export const ipsOf = (accountId) =>
	db.prepare('SELECT ip, first_seen, last_seen, logins FROM account_ips WHERE account_id = ? ORDER BY last_seen DESC').all(accountId)
		.map((r) => ({ ip: r.ip, firstSeen: r.first_seen, lastSeen: r.last_seen, logins: r.logins, banned: !!ipBan(r.ip), sharedWith: accountsOnIp(r.ip).filter((id) => id !== accountId) }))

export const accountsOnIp = (ip) => db.prepare('SELECT account_id FROM account_ips WHERE ip = ? ORDER BY account_id').all(ip).map((r) => r.account_id)

export const ipBan = (ip) => (ip ? db.prepare('SELECT * FROM ip_bans WHERE ip = ?').get(ip) ?? null : null)

export const allIpBans = () =>
	db.prepare('SELECT * FROM ip_bans ORDER BY created_at DESC').all()
		.map((r) => ({ ip: r.ip, reason: r.reason ?? '', createdAt: r.created_at, by: r.created_by, accountId: r.account_id, accounts: accountsOnIp(r.ip) }))

const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]+)$/i

/** Bans an address; returns the accounts seen on it (so the caller can sign them out), or { error }. */
export function banIp(ip, { reason = '', by = '', accountId = null } = {}) {
	const address = String(ip ?? '').trim().replace(/^::ffff:/, '')
	if (!IP.test(address) || address.length > 45) return { error: "That isn't an IP address." }
	if (['127.0.0.1', '::1'].includes(address)) return { error: "That's the server's own address: banning it would lock out everyone playing on this computer." }
	db.prepare(`INSERT INTO ip_bans (ip, reason, created_at, created_by, account_id) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(ip) DO UPDATE SET reason = excluded.reason`).run(address, String(reason).slice(0, 300) || null, now(), by, accountId)
	return { ip: address, accounts: accountsOnIp(address) }
}

export const unbanIp = (ip) => db.prepare('DELETE FROM ip_bans WHERE ip = ?').run(String(ip).trim()).changes > 0
