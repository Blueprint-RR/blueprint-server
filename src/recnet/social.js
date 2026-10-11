// Friends, ignores, mutes, favorites, and messages between players. Part of the API service; shapes
// follow RecFlare's api social routes (MIT, djdevin). Every change is pushed to both players over the
// notification hub, so the game updates without a refresh.
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { db, now, transaction } from '../db.js'
import { notifyPlayer } from './notify.js'
import { field, requireAccount } from './common.js'

export const social = Router()

const TYPE = { None: 0, RequestSent: 1, RequestReceived: 2, Friend: 3 }
const MESSAGE = { FriendInvite: 4, FriendRequestAccepted: 40 }

function row(ownerId, otherId) {
	return db.prepare('SELECT * FROM relationships WHERE owner_id = ? AND other_id = ?').get(ownerId, otherId)
}

// PlayerID with a capital D: the client's model spells it so, and PlayerId leaves friend requests unmatched.
function toResponse(ownerId, otherId) {
	const r = row(ownerId, otherId)
	return { PlayerID: otherId, RelationshipType: r?.type ?? 0, Favorited: r?.favorited ?? 0, Ignored: r?.ignored ?? 0, Muted: r?.muted ?? 0 }
}

function setType(ownerId, otherId, type) {
	db.prepare('INSERT INTO relationships (owner_id, other_id, type) VALUES (?, ?, ?) ON CONFLICT(owner_id, other_id) DO UPDATE SET type = excluded.type')
		.run(ownerId, otherId, type)
}

export const friendIds = (accountId) =>
	db.prepare('SELECT other_id FROM relationships WHERE owner_id = ? AND type = ?').all(accountId, TYPE.Friend).map((r) => r.other_id)

export function sendMessage(fromId, toId, type, data = '', roomId = null, playerEventId = null) {
	const sentAt = now()
	const id = Number(db.prepare('INSERT INTO messages (from_player_id, to_player_id, type, data, room_id, player_event_id, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(fromId, toId, type, data, roomId, playerEventId, sentAt).lastInsertRowid)
	const message = { Id: id, FromPlayerId: fromId, ToPlayerId: toId, SentTime: sentAt, Type: type, Data: data, RoomId: roomId, PlayerEventId: playerEventId }
	notifyPlayer(toId, 2, message) // MessageReceived
	return message
}

function pushBoth(a, b) {
	notifyPlayer(a, 1, toResponse(a, b)) // RelationshipChanged
	notifyPlayer(b, 1, toResponse(b, a))
}

/** The other player a relationship call is about, from ?id=, ?playerId= or the body. */
function target(req) {
	const raw = req.query.playerId ?? req.query.id ?? (field(req, 'PlayerId') || field(req, 'playerId') || field(req, 'Id') || field(req, 'id'))
	const id = Number(raw)
	return Number.isSafeInteger(id) && id > 0 && id !== req.accountId && getAccount(id) ? id : null
}

const bad = (res) => res.status(400).json({ error: 'invalid player id' })

social.get('/api/relationships/v2/get', requireAccount, (req, res) => {
	const rows = db.prepare('SELECT other_id FROM relationships WHERE owner_id = ?').all(req.accountId)
	res.json(rows.map((r) => toResponse(req.accountId, r.other_id)))
})

social.get('/api/relationships/mutualfriends', requireAccount, (req, res) => {
	const other = Number(req.query.id)
	if (!Number.isSafeInteger(other) || other === req.accountId) return res.json([])
	const mine = new Set(friendIds(req.accountId))
	res.json(friendIds(other).filter((id) => mine.has(id)).sort((a, b) => a - b).map((id) => {
		const a = getAccount(id)
		return { AccountId: id, Username: a?.username ?? '', DisplayName: a?.display_name ?? '', ProfileImage: a?.profile_image ?? '' }
	}))
})

social.all('/api/relationships/v2/sendfriendrequest', requireAccount, (req, res) => {
	const other = target(req)
	if (other === null) return bad(res)
	const mine = row(req.accountId, other)?.type ?? 0
	transaction(() => {
		if (mine === TYPE.RequestReceived) {
			// they already asked: this accepts
			setType(req.accountId, other, TYPE.Friend)
			setType(other, req.accountId, TYPE.Friend)
		} else if (mine === TYPE.None) {
			setType(req.accountId, other, TYPE.RequestSent)
			setType(other, req.accountId, TYPE.RequestReceived)
		}
	})
	const after = row(req.accountId, other)?.type ?? 0
	if (after !== mine) {
		pushBoth(req.accountId, other)
		sendMessage(req.accountId, other, after === TYPE.Friend ? MESSAGE.FriendRequestAccepted : MESSAGE.FriendInvite)
	}
	res.json(toResponse(req.accountId, other))
})

social.all(['/api/relationships/v2/acceptfriendrequest', '/api/relationships/v2/addfriend'], requireAccount, (req, res) => {
	const other = target(req)
	if (other === null) return bad(res)
	const mine = row(req.accountId, other)?.type ?? 0
	const accepting = mine === TYPE.RequestReceived
	const adding = req.path.endsWith('addfriend') && mine !== TYPE.Friend
	if (accepting || adding) {
		transaction(() => {
			setType(req.accountId, other, TYPE.Friend)
			setType(other, req.accountId, TYPE.Friend)
		})
		pushBoth(req.accountId, other)
		sendMessage(req.accountId, other, MESSAGE.FriendRequestAccepted)
	}
	res.json(toResponse(req.accountId, other))
})

social.all('/api/relationships/v2/removefriend', requireAccount, (req, res) => {
	const other = target(req)
	if (other === null) return bad(res)
	if ((row(req.accountId, other)?.type ?? 0) !== TYPE.None) {
		transaction(() => {
			setType(req.accountId, other, TYPE.None)
			setType(other, req.accountId, TYPE.None)
		})
		pushBoth(req.accountId, other)
	}
	res.json(toResponse(req.accountId, other))
})

for (const [path, column, value] of [
	['ignore', 'ignored', 1], ['unignore', 'ignored', 0], ['mute', 'muted', 1], ['unmute', 'muted', 0],
	['favorite', 'favorited', 1], ['unfavorite', 'favorited', 0],
]) {
	social.all('/api/relationships/v1/' + path, requireAccount, (req, res) => {
		const other = target(req)
		if (other === null) return bad(res)
		db.prepare('INSERT INTO relationships (owner_id, other_id, ' + column + ') VALUES (?, ?, ?) ON CONFLICT(owner_id, other_id) DO UPDATE SET ' + column + ' = excluded.' + column)
			.run(req.accountId, other, value)
		notifyPlayer(req.accountId, 1, toResponse(req.accountId, other))
		res.json({ Success: true, Message: '' })
	})
}

// The game sends the players it has blocked on Steam so RecNet can ignore their accounts too. Blueprint
// doesn't map those, so nobody new is ignored; answering at all is what lets PLAY carry on to the dorm.
social.post('/api/relationships/v1/bulkignoreplatformusers', requireAccount, (_req, res) => res.json([]))

// ---- messages ----

const toMessage = (r) => ({ Id: r.id, FromPlayerId: r.from_player_id, ToPlayerId: r.to_player_id, SentTime: r.sent_at, Type: r.type, Data: r.data, RoomId: r.room_id, PlayerEventId: r.player_event_id ?? null })

social.get('/api/messages/v2/get', requireAccount, (req, res) => {
	res.json(db.prepare('SELECT * FROM messages WHERE to_player_id = ? ORDER BY id').all(req.accountId).map(toMessage))
})

social.post('/api/messages/v2/send', requireAccount, (req, res) => {
	const to = Number(field(req, 'ToPlayerId'))
	if (!Number.isSafeInteger(to)) return res.status(400).json({ success: false, error: 'ToPlayerId is required' })
	sendMessage(req.accountId, to, Number(field(req, 'Type')) || 0, field(req, 'Data'))
	res.json({ success: true, error: '' })
})

social.post('/api/messages/v1/sendMultiple', requireAccount, (req, res) => {
	const ids = [...new Set((Array.isArray(req.body?.ToPlayerIds) ? req.body.ToPlayerIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
	if (ids.length === 0) return res.status(400).json({ success: false, error: 'ToPlayerIds is required' })
	for (const to of ids) sendMessage(req.accountId, to, Number(req.body?.Type) || 0, typeof req.body?.Data === 'string' ? req.body.Data : '')
	res.json({ success: true, error: '' })
})

social.post(['/api/messages/v3/delete', '/api/messages/v2/delete'], requireAccount, (req, res) => {
	const body = req.body
	const list = Array.isArray(body) ? body : Array.isArray(body?.MessageIds) ? body.MessageIds : [field(req, 'Id')]
	for (const id of list.map(Number).filter(Number.isInteger)) {
		db.prepare('DELETE FROM messages WHERE id = ? AND to_player_id = ?').run(id, req.accountId)
	}
	res.json({ success: true, error: '' })
})
