// Friends, ignores, mutes, favorites, and messages between players. Part of the API service; shapes
// follow RecFlare's api social routes (MIT, djdevin). Every change is pushed to both players over the
// notification hub, so the game updates without a refresh.
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { db, now, transaction } from '../db.js'
import { notifyPlayer, notifyPlayers } from './notify.js'
import { field, requireAccount } from './common.js'

export const social = Router()

const TYPE = { None: 0, RequestSent: 1, RequestReceived: 2, Friend: 3 }
const MESSAGE = { FriendInvite: 4, FriendRequestAccepted: 40, FriendIntroduction: 130 }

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

/** Has this player blocked (ignored) that one? */
export const hasBlocked = (ownerId, otherId) => !!row(ownerId, otherId)?.ignored
const blockedEitherWay = (a, b) => hasBlocked(a, b) || hasBlocked(b, a)

export const friendIds = (accountId) =>
	db.prepare('SELECT other_id FROM relationships WHERE owner_id = ? AND type = ?').all(accountId, TYPE.Friend).map((r) => r.other_id)

/** Stores a message in the player's inbox and shows it in their game. queue: false skips the live copy for an offline player (they read the inbox at login). */
export function sendMessage(fromId, toId, type, data = '', roomId = null, playerEventId = null, { queue = true } = {}) {
	const sentAt = now()
	const id = Number(db.prepare('INSERT INTO messages (from_player_id, to_player_id, type, data, room_id, player_event_id, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(fromId, toId, type, data, roomId, playerEventId, sentAt).lastInsertRowid)
	const message = { Id: id, FromPlayerId: fromId, ToPlayerId: toId, SentTime: sentAt, Type: type, Data: data, RoomId: roomId, PlayerEventId: playerEventId }
	if (queue) notifyPlayer(toId, 2, message) // MessageReceived
	else notifyPlayers([toId], 2, message)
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
	res.json(relationshipsOf(req.accountId))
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

// ---- the friend ops, also used by the panel's test players ----

/** A friend request (or, when they already asked, accepting theirs). The caller's view after. */
export function sendFriendRequest(fromId, toId) {
	const mine = row(fromId, toId)?.type ?? 0
	if (blockedEitherWay(fromId, toId)) return toResponse(fromId, toId) // nothing reaches a player who blocked you, or one you blocked
	transaction(() => {
		if (mine === TYPE.RequestReceived) {
			setType(fromId, toId, TYPE.Friend)
			setType(toId, fromId, TYPE.Friend)
		} else if (mine === TYPE.None) {
			setType(fromId, toId, TYPE.RequestSent)
			setType(toId, fromId, TYPE.RequestReceived)
		}
	})
	const after = row(fromId, toId)?.type ?? 0
	if (after !== mine) {
		pushBoth(fromId, toId)
		sendMessage(fromId, toId, after === TYPE.Friend ? MESSAGE.FriendRequestAccepted : MESSAGE.FriendInvite)
	}
	return toResponse(fromId, toId)
}

/** Accepts their request; force (addfriend) makes friends without one. */
export function acceptFriendRequest(byId, otherId, { force = false } = {}) {
	const mine = row(byId, otherId)?.type ?? 0
	if (blockedEitherWay(byId, otherId)) return toResponse(byId, otherId)
	if (mine === TYPE.RequestReceived || (force && mine !== TYPE.Friend)) {
		transaction(() => {
			setType(byId, otherId, TYPE.Friend)
			setType(otherId, byId, TYPE.Friend)
		})
		pushBoth(byId, otherId)
		sendMessage(byId, otherId, MESSAGE.FriendRequestAccepted)
	}
	return toResponse(byId, otherId)
}

/** Unfriends, cancels a request or declines one. */
export function removeFriend(byId, otherId) {
	if ((row(byId, otherId)?.type ?? 0) !== TYPE.None) {
		transaction(() => {
			setType(byId, otherId, TYPE.None)
			setType(otherId, byId, TYPE.None)
		})
		pushBoth(byId, otherId)
	}
	return toResponse(byId, otherId)
}

const FLAGS = ['ignored', 'muted', 'favorited']
/** Ignore (block), mute or favorite another player, from the owner's side only. */
export function setRelationshipFlag(ownerId, otherId, column, value) {
	if (!FLAGS.includes(column) || ownerId === otherId) throw new Error('bad relationship flag')
	db.prepare('INSERT INTO relationships (owner_id, other_id, ' + column + ') VALUES (?, ?, ?) ON CONFLICT(owner_id, other_id) DO UPDATE SET ' + column + ' = excluded.' + column)
		.run(ownerId, otherId, value ? 1 : 0)
	notifyPlayer(ownerId, 1, toResponse(ownerId, otherId))
	// Blocking someone also ends a friendship or a pending request, as it does in Rec Room.
	if (column === 'ignored' && value) removeFriend(ownerId, otherId)
	return toResponse(ownerId, otherId)
}

export const relationshipsOf = (ownerId) =>
	db.prepare('SELECT other_id FROM relationships WHERE owner_id = ? AND other_id != owner_id').all(ownerId).map((r) => toResponse(ownerId, r.other_id))

social.all('/api/relationships/v2/sendfriendrequest', requireAccount, (req, res) => {
	const other = target(req)
	if (other === null) return bad(res)
	res.json(sendFriendRequest(req.accountId, other))
})

social.all(['/api/relationships/v2/acceptfriendrequest', '/api/relationships/v2/addfriend'], requireAccount, (req, res) => {
	const other = target(req)
	if (other === null) return bad(res)
	res.json(acceptFriendRequest(req.accountId, other, { force: req.path.endsWith('addfriend') }))
})

social.all('/api/relationships/v2/removefriend', requireAccount, (req, res) => {
	const other = target(req)
	if (other === null) return bad(res)
	res.json(removeFriend(req.accountId, other))
})

for (const [path, column, value] of [
	['ignore', 'ignored', 1], ['unignore', 'ignored', 0], ['mute', 'muted', 1], ['unmute', 'muted', 0],
	['favorite', 'favorited', 1], ['unfavorite', 'favorited', 0],
]) {
	social.all('/api/relationships/v1/' + path, requireAccount, (req, res) => {
		const other = target(req)
		if (other === null) return bad(res)
		setRelationshipFlag(req.accountId, other, column, value)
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

/**
 * A message one player sends another from the game. Quietly dropped (the sender still sees success, so
 * a block isn't revealed) when the recipient doesn't exist, is the sender, or either has blocked the
 * other. A friend introduction (130) names, in Data, the player being introduced: it is dropped when
 * that player doesn't exist, is the recipient, or the two are already friends or blocked.
 */
export function sendPlayerMessage(fromId, toId, type, data) {
	if (!Number.isSafeInteger(toId) || toId === fromId || !getAccount(toId) || blockedEitherWay(fromId, toId)) return null
	if (type === MESSAGE.FriendIntroduction) {
		const introduced = Number.parseInt(String(data ?? '').trim(), 10)
		if (Number.isSafeInteger(introduced) && introduced > 0) {
			if (introduced === toId || !getAccount(introduced) || blockedEitherWay(toId, introduced) || row(toId, introduced)?.type === TYPE.Friend) return null
			data = String(introduced)
		}
	}
	return sendMessage(fromId, toId, type, data)
}

const typeOf = (req) => Number(field(req, 'Type') || field(req, 'type')) || 0
const dataOf = (req) => field(req, 'Data') || field(req, 'data')

social.post('/api/messages/v2/send', requireAccount, (req, res) => {
	const to = Number(field(req, 'ToPlayerId') || field(req, 'toPlayerId'))
	if (!Number.isSafeInteger(to)) return res.status(400).json({ success: false, error: 'ToPlayerId is required' })
	sendPlayerMessage(req.accountId, to, typeOf(req), dataOf(req))
	res.json({ success: true, error: '' })
})

social.post('/api/messages/v1/sendMultiple', requireAccount, (req, res) => {
	let raw = req.body?.ToPlayerIds ?? req.body?.toPlayerIds
	if (typeof raw === 'string') raw = raw.split(',')
	const ids = [...new Set((Array.isArray(raw) ? raw : raw != null ? [raw] : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
	if (ids.length === 0) return res.status(400).json({ success: false, error: 'ToPlayerIds is required' })
	for (const to of ids) sendPlayerMessage(req.accountId, to, typeOf(req), dataOf(req))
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
