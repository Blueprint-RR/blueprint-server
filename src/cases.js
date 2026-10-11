// Report cases. Every report from the game (of a player, a chat message, a photo, an invention, an event
// or a custom avatar item) is kept as a case, open until a panel login closes it with an outcome:
// dismissed, warned, kicked or banned. The player's side of each outcome is what the game shows: a
// warning lands in /api/playerwarnings and as a message from Coach, a kick sends them home from the room
// they're in, a ban signs them out and keeps them out.
import { COACH_ID, getAccount, mergeAccountData, updateAccount } from './accounts.js'
import { db, now } from './db.js'
import { banLength } from './duration.js'
import { clearPresence } from './presence.js'
import { getRoomById } from './rooms.js'
import { staffKick } from './recnet/moderation.js'
import { notifyPlayer } from './recnet/notify.js'
import { sendMessage } from './recnet/social.js'

// The game's report categories, as the panel names them.
export const CATEGORY_NAMES = {
	'-1': 'Moderator', 0: 'Unspecified', 6: 'Game conduct', 10: 'Vote kick', 100: 'Underage', 101: 'Sexual content',
	102: 'Hate or harassment', 103: 'Griefing', 104: 'Cheating', 105: 'Impersonation', 106: 'Spam',
}
// A chat report names its category instead of numbering it.
const CHAT_CATEGORIES = {
	discriminatory: 102, hate: 102, harassment: 102, bullying: 102, threats: 102, toxic: 102,
	sexual: 101, sexualcontent: 101, inappropriate: 101, griefing: 103, cheating: 104, impersonation: 105, spam: 106, underage: 100,
}
export const categoryName = (n) => CATEGORY_NAMES[n] ?? `Category ${n}`

const int = (v) => {
	const n = Number.parseInt(String(v ?? '').trim(), 10)
	return Number.isSafeInteger(n) ? n : null
}
const text = (v, max = 2000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** A player report from the game (PlayerReporting/v3/create). Null when it names nobody real. */
export function fileReport(reporterId, { reportedId, category, details, roomId, roomInstanceType }) {
	const reported = int(reportedId)
	if (reported === null || reported === reporterId || !getAccount(reported)) return null
	const room = int(roomId)
	return Number(db.prepare('INSERT INTO reports (reporter_id, reported_id, category, details, room_id, room_instance_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(reporterId, reported, int(category) ?? 0, text(details), room !== null && room > 0 ? room : null, text(roomInstanceType, 40), now()).lastInsertRowid)
}

/** A report of one chat message: the reported player is its sender. Null when the reporter can't see it. */
export function fileChatReport(reporterId, { messageId, category, details }) {
	const id = int(messageId)
	const message = id === null ? null : db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id)
	if (!message || message.sender_id <= 0 || message.sender_id === reporterId) return null
	if (!db.prepare('SELECT 1 FROM chat_members WHERE thread_id = ? AND player_id = ?').get(message.thread_id, reporterId)) return null
	const raw = String(category ?? '').trim()
	const n = int(raw) ?? CHAT_CATEGORIES[raw.toLowerCase().replace(/[^a-z]/g, '')] ?? 0
	return Number(db.prepare('INSERT INTO reports (reporter_id, reported_id, category, details, chat_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
		.run(reporterId, message.sender_id, n, text(details), id, now()).lastInsertRowid)
}

const person = (id) => {
	const a = id == null ? null : getAccount(id)
	return a ? { id: a.id, username: a.username, displayName: a.display_name, banned: !!a.banned, bannedUntil: a.banned_until ?? null } : id == null ? null : { id, username: '(deleted)', displayName: '(deleted player)', banned: false }
}

function chatLine(messageId) {
	const m = db.prepare('SELECT contents FROM chat_messages WHERE id = ?').get(messageId)
	if (!m) return '(message deleted)'
	try {
		const envelope = JSON.parse(m.contents)
		return typeof envelope?.Data === 'string' ? envelope.Data : m.contents
	} catch {
		return m.contents
	}
}

function caseDto(r) {
	const subject = r.image_id ? { kind: 'photo', id: r.image_id }
		: r.invention_id ? { kind: 'invention', id: r.invention_id }
		: r.event_id ? { kind: 'event', id: r.event_id }
		: r.custom_avatar_item_id ? { kind: 'avatar item', id: r.custom_avatar_item_id }
		: r.chat_message_id ? { kind: 'chat message', id: r.chat_message_id, text: chatLine(r.chat_message_id) }
		: { kind: 'player' }
	const room = r.room_id ? getRoomById(r.room_id) : null
	return {
		id: r.id, status: r.status, category: r.category ?? 0, categoryName: categoryName(r.category ?? 0), details: r.details ?? '',
		reporter: person(r.reporter_id), reported: person(r.reported_id), subject,
		room: r.room_id ? { id: r.room_id, name: room?.Name ?? '(deleted room)', instanceType: r.room_instance_type ?? '' } : null,
		createdAt: r.created_at, outcome: r.outcome ?? null, notes: r.notes ?? '', handledBy: r.handled_by ?? null, handledAt: r.handled_at ?? null,
		reportsAgainst: r.reported_id == null ? 0 : db.prepare('SELECT COUNT(*) AS n FROM reports WHERE reported_id = ?').get(r.reported_id).n,
	}
}

/** Cases for the panel: open ones (oldest first), or closed ones (newest first), optionally about one player. */
export function listCases({ status = 'open', playerId = null, limit = 200 } = {}) {
	const where = ['status = ?']
	const args = [status === 'closed' ? 'closed' : 'open']
	if (playerId !== null) { where.push('(reported_id = ? OR reporter_id = ?)'); args.push(playerId, playerId) }
	const order = status === 'closed' ? 'handled_at DESC, id DESC' : 'id'
	return db.prepare(`SELECT * FROM reports WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`).all(...args, limit).map(caseDto)
}

export const openCaseCount = () => db.prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get().n

/** Open, closed and all cases, and how many players have an open case against them. */
export function caseCounts() {
	const r = db.prepare("SELECT COUNT(*) AS total, SUM(status = 'open') AS open, COUNT(DISTINCT CASE WHEN status = 'open' THEN reported_id END) AS players FROM reports").get()
	return { open: r.open ?? 0, closed: r.total - (r.open ?? 0), total: r.total, playersReported: r.players ?? 0 }
}

export const getCase = (id) => {
	const r = db.prepare('SELECT * FROM reports WHERE id = ?').get(id)
	return r ? caseDto(r) : null
}

const OUTCOMES = ['dismissed', 'warned', 'kicked', 'banned']

/** Warns a player: a warning the game lists, and a message from Coach they see at once. */
export function warnPlayer(playerId, reason, category = 0) {
	db.prepare('INSERT INTO player_warnings (player_id, moderator_id, report_category, display_reason, created_at) VALUES (?, ?, ?, ?, ?)')
		.run(playerId, COACH_ID, category, reason, now())
	sendMessage(COACH_ID, playerId, 30, `Warning from Blueprint staff: ${reason}`)
}

/**
 * Bans a player: refuses their logins (for hours, or for good when hours is 0 or missing), and signs them
 * out of the game. The reason is what they're told when the game refuses them.
 */
export function banPlayer(playerId, { reason = null, hours = 0, ms = null } = {}) {
	const span = ms ?? Number(hours) * 3_600_000
	const bannedUntil = Number.isFinite(span) && span > 0 ? new Date(Date.now() + span).toISOString() : null
	updateAccount(playerId, { banned: true, banReason: text(reason, 300), bannedUntil })
	signOutNow(playerId)
}

/** Ends a player's game session at once: their tokens stop working and their game is told to log out. */
export function signOutNow(playerId) {
	db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(playerId)
	mergeAccountData(playerId, { tokensValidAfter: Math.floor(Date.now() / 1000) + 1 })
	notifyPlayer(playerId, 6, { Reason: 3 }) // Logout
	clearPresence(playerId)
}

/**
 * Closes (or reopens, or just annotates) a case. action: dismiss | warn | kick | ban | reopen | note.
 * closeOthers also closes the other open cases against the same player with the same outcome.
 * Returns { case, closed } or { error }.
 */
export function actOnCase(id, { action, reason, notes, hours = 0, length, closeOthers = false }, by) {
	const r = db.prepare('SELECT * FROM reports WHERE id = ?').get(id)
	if (!r) return { error: 'No such case.' }
	const note = text(notes) ?? r.notes ?? null
	if (action === 'note') {
		db.prepare('UPDATE reports SET notes = ? WHERE id = ?').run(note, id)
		return { case: getCase(id), closed: [] }
	}
	if (action === 'reopen') {
		db.prepare("UPDATE reports SET status = 'open', outcome = NULL, handled_by = NULL, handled_at = NULL, notes = ? WHERE id = ?").run(note, id)
		return { case: getCase(id), closed: [] }
	}
	const outcome = { dismiss: 'dismissed', warn: 'warned', kick: 'kicked', ban: 'banned' }[action]
	if (!OUTCOMES.includes(outcome)) return { error: 'Unknown action.' }
	if (r.status !== 'open') return { error: 'That case is already closed. Reopen it first.' }
	const target = r.reported_id == null ? null : getAccount(r.reported_id)
	if (outcome !== 'dismissed') {
		if (!target) return { error: 'The reported player no longer exists. Dismiss the case instead.' }
		if (target.id === COACH_ID) return { error: "Coach can't be warned, kicked or banned." }
	}
	// A ban's length is typed ("2h", "7d", "permanent"); the older numeric hours still work.
	let banMs = null
	if (outcome === 'banned' && length !== undefined) {
		const parsed = banLength(length)
		if (parsed.error) return { error: parsed.error }
		banMs = parsed.ms
	}
	const why = text(reason, 300) ?? `${categoryName(r.category ?? 0)} (case ${id})`
	if (outcome === 'warned') warnPlayer(target.id, why, r.category ?? 0)
	if (outcome === 'kicked') staffKick(target.id, `You have been removed from this room by Blueprint staff. Reason: ${why}`)
	if (outcome === 'banned') banPlayer(target.id, { reason: text(reason, 300) ?? categoryName(r.category ?? 0), hours, ms: banMs })
	const ids = closeOthers && r.reported_id != null
		? db.prepare("SELECT id FROM reports WHERE reported_id = ? AND status = 'open'").all(r.reported_id).map((x) => x.id)
		: [id]
	const at = now()
	for (const caseId of ids) {
		db.prepare("UPDATE reports SET status = 'closed', outcome = ?, handled_by = ?, handled_at = ?, notes = CASE WHEN id = ? THEN ? ELSE notes END WHERE id = ?")
			.run(outcome, by, at, id, note, caseId)
	}
	return { case: getCase(id), closed: ids }
}
