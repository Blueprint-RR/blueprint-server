// What one player has done on Blueprint, for the panel's player page: what they've made (rooms,
// inventions, photos, events, avatar items, clubs), who they know, what they own, and their record.
import { db } from '../db.js'

const json = (text) => {
	try {
		return JSON.parse(text)
	} catch {
		return {}
	}
}
const count = (sql, ...args) => db.prepare(sql).get(...args)?.n ?? 0
function supportedInfluencer(accountId) {
	const id = json(db.prepare('SELECT data FROM accounts WHERE id = ?').get(accountId)?.data ?? '{}').supportedInfluencerId
	const r = Number.isInteger(id) ? db.prepare('SELECT id, username, display_name FROM accounts WHERE id = ?').get(id) : null
	return r ? { id: r.id, username: r.username, displayName: r.display_name } : null
}

export function playerStats(accountId) {
	const rooms = db.prepare('SELECT id, name, is_dorm, visits, data, created_at FROM rooms WHERE creator_id = ? ORDER BY is_dorm DESC, id').all(accountId).map((r) => {
		const room = json(r.data)
		const cheers = count('SELECT COUNT(*) AS n FROM room_interactions WHERE room_id = ? AND cheered = 1', r.id)
		return { id: r.id, name: r.name, isDorm: !!r.is_dorm, visits: r.visits, cheers, accessibility: room.Accessibility ?? 0, subrooms: room.SubRooms?.length ?? 0, createdAt: r.created_at }
	})
	const inventions = db.prepare('SELECT id, is_published, accessibility, data, created_at FROM inventions WHERE creator_id = ? ORDER BY id DESC').all(accountId).map((r) => {
		const inv = json(r.data)
		return {
			id: r.id, name: inv.Name ?? '(unnamed)', published: !!r.is_published, accessibility: r.accessibility, createdAt: r.created_at,
			downloads: count('SELECT COUNT(*) AS n FROM owned_inventions WHERE invention_id = ? AND account_id != ?', r.id, accountId),
			cheers: count('SELECT COUNT(*) AS n FROM invention_cheers WHERE invention_id = ? AND cheered = 1', r.id),
		}
	})
	const avatarItems = db.prepare('SELECT id, accessibility, price, data, created_at FROM custom_avatar_items WHERE creator_id = ? ORDER BY created_at DESC').all(accountId).map((r) => {
		const item = json(r.data)
		return { id: r.id, name: item.Name ?? '(unnamed)', accessibility: r.accessibility, price: r.price, createdAt: r.created_at }
	})
	const photos = db.prepare('SELECT id, name, type, accessibility, room_id, cheer_count, created_at FROM images WHERE player_id = ? ORDER BY id DESC LIMIT 24').all(accountId)
		.map((r) => ({ id: r.id, name: r.name, type: r.type, accessibility: r.accessibility, roomId: r.room_id, cheers: r.cheer_count, createdAt: r.created_at }))
	const events = db.prepare('SELECT id, name, room_id, start_time, attendee_count FROM events WHERE creator_id = ? ORDER BY start_time DESC LIMIT 50').all(accountId)
		.map((r) => ({ id: r.id, name: r.name, roomId: r.room_id, startsAt: r.start_time, attendees: r.attendee_count }))
	const clubs = db.prepare('SELECT c.id, c.name, m.membership_type FROM club_members m JOIN clubs c ON c.id = m.club_id WHERE m.account_id = ? ORDER BY c.name').all(accountId)
		.map((r) => ({ id: r.id, name: r.name, membership: r.membership_type }))
	const rep = db.prepare('SELECT * FROM reputation WHERE account_id = ?').get(accountId)
	const warnings = db.prepare('SELECT display_reason, report_category, created_at FROM player_warnings WHERE player_id = ? ORDER BY id DESC').all(accountId)
		.map((r) => ({ reason: r.display_reason ?? '', category: r.report_category, at: r.created_at }))
	return {
		made: { rooms, inventions, avatarItems, photos, photoCount: count('SELECT COUNT(*) AS n FROM images WHERE player_id = ?', accountId), events, clubs },
		social: {
			friends: count('SELECT COUNT(*) AS n FROM relationships WHERE owner_id = ? AND type = 3', accountId),
			pendingRequests: count('SELECT COUNT(*) AS n FROM relationships WHERE owner_id = ? AND type = 2', accountId),
			blocked: count('SELECT COUNT(*) AS n FROM relationships WHERE owner_id = ? AND ignored = 1', accountId),
			blockedBy: count('SELECT COUNT(*) AS n FROM relationships WHERE other_id = ? AND ignored = 1', accountId),
			messagesSent: count('SELECT COUNT(*) AS n FROM messages WHERE from_player_id = ?', accountId),
			chatMessagesSent: count('SELECT COUNT(*) AS n FROM chat_messages WHERE sender_id = ?', accountId),
			// the influencer partner program: who they support, and (for an influencer) who supports them
			supports: supportedInfluencer(accountId),
			supporters: db.prepare("SELECT id, username, display_name FROM accounts WHERE json_extract(data, '$.supportedInfluencerId') = ? ORDER BY id").all(accountId)
				.map((r) => ({ id: r.id, username: r.username, displayName: r.display_name })),
			cheers: rep
				? { general: rep.cheer_general, helpful: rep.cheer_helpful, creative: rep.cheer_creative, greatHost: rep.cheer_great_host, sportsman: rep.cheer_sportsman }
				: { general: 0, helpful: 0, creative: 0, greatHost: 0, sportsman: 0 },
		},
		played: {
			roomsVisited: count('SELECT COUNT(*) AS n FROM room_interactions WHERE account_id = ? AND last_visited_at IS NOT NULL', accountId),
			roomsCheered: count('SELECT COUNT(*) AS n FROM room_interactions WHERE account_id = ? AND cheered = 1', accountId),
			roomsFavorited: count('SELECT COUNT(*) AS n FROM room_interactions WHERE account_id = ? AND favorited = 1', accountId),
			eventsJoined: count('SELECT COUNT(*) AS n FROM event_attendees WHERE player_id = ?', accountId),
		},
		owns: {
			avatarItems: count('SELECT COUNT(*) AS n FROM owned_avatar_items WHERE account_id = ?', accountId),
			equipment: count('SELECT COUNT(*) AS n FROM owned_equipment WHERE account_id = ?', accountId),
			consumables: count('SELECT COALESCE(SUM(count), 0) AS n FROM consumables WHERE account_id = ?', accountId),
			inventions: count('SELECT COUNT(*) AS n FROM owned_inventions WHERE account_id = ?', accountId),
			unopenedGifts: count('SELECT COUNT(*) AS n FROM gifts WHERE account_id = ?', accountId),
		},
		record: {
			reportsAgainst: count('SELECT COUNT(*) AS n FROM reports WHERE reported_id = ?', accountId),
			openReportsAgainst: count("SELECT COUNT(*) AS n FROM reports WHERE reported_id = ? AND status = 'open'", accountId),
			reportsFiled: count('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ?', accountId),
			warnings,
		},
	}
}
