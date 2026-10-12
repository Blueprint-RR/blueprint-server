// Kicking players out of rooms, votes to kick, moderator warnings, and room role checks. Ported from
// RecFlare's api moderation and rooms routes (MIT, djdevin), on top of our in-memory presence.
//
// A kick moves the player into their own dorm and sends them a ModerationKick frame (22), which is what
// makes their game leave. A game session id is a room instance id.
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { say } from '../log.js'
import { audit } from '../audit.js'
import { db, now } from '../db.js'
import { GAME_ROLES } from '../jwt.js'
import { getInstance, playersIn, presenceOf } from '../presence.js'
import { ROLE, canManageRoom, getRoomById } from '../rooms.js'
import { field, optionalAccount, requireAccount } from './common.js'
import { sendToDorm } from './match.js'
import { notifyPlayers } from './notify.js'

export const moderation = Router()

const nameOf = (id) => getAccount(id)?.username ?? 'account ' + id
const auditKick = (byId, text, data) => audit('moderation', text, { actor: byId === null ? null : nameOf(byId), accountId: data.playerId ?? null, data })

const MODERATION_KICK = 22
const MESSAGE_RECEIVED = 2
const VOTE_TO_KICK = 5 // message type
const CATEGORY = { Moderator: -1, VoteKick: 10 } // the 2023 client's report categories
const VOTE_WINDOW_MS = 60_000 // a vote stays open this long
const VOTE_CALL_COOLDOWN_MS = 5 * 60_000 // one player can call a vote this often

const int = (value) => {
	const n = Number.parseInt(String(value ?? ''), 10)
	return Number.isNaN(n) ? null : n
}

/** A room's creator, or anyone with a role of Moderator or above. Hosts are below the line. */
function canModerateRoom(room, accountId) {
	if (room.CreatorAccountId === accountId) return true
	return (room.Roles ?? []).some((r) => r.AccountId === accountId && r.Role >= ROLE.Moderator)
}

/** Blueprint staff: the account's game role carries the moderator claim (Moderator, Developer). */
const isStaff = (accountId) => (GAME_ROLES[getAccount(accountId)?.role] ?? []).includes('moderator')

const isIn = (accountId, gameSessionId) => presenceOf(accountId)?.roomInstance?.roomInstanceId === gameSessionId

function roomOfSession(gameSessionId) {
	const instance = getInstance(gameSessionId)
	return instance ? getRoomById(instance.roomId) : null
}

function kickFrame({ category, gameSessionId, isHostKick, message, reporterId, voteKickReason = '' }) {
	return {
		ReportCategory: category, Duration: 0, GameSessionId: gameSessionId, IsHostKick: isHostKick, Message: message,
		PlayerIdReporter: reporterId, IsBan: false, IsVoiceModAutoban: false, IsWarning: false, VoteKickReason: voteKickReason,
		TimeoutStartedAt: null,
	}
}

const roomName = (room) => (typeof room?.Name === 'string' ? room.Name : 'this room')

// ---- staff kicks ----

/** Sends a player out of whatever room they're in (home to their dorm), with a message. False when they're not in one. */
export function staffKick(playerId, message) {
	const gameSessionId = presenceOf(playerId)?.roomInstance?.roomInstanceId
	if (!gameSessionId) return false
	sendToDorm(playerId)
	notifyPlayers([playerId], MODERATION_KICK, kickFrame({ category: CATEGORY.Moderator, gameSessionId, isHostKick: false, reporterId: 1, message }))
	return true
}

// Several players out of one instance, by the room's moderators (JSON { GameSessionId, PlayerIds }).
// Players who aren't in that instance, the caller, and the room's own staff are skipped, not refused.
moderation.post('/api/PlayerReporting/v1/instantKick', requireAccount, (req, res) => {
	const gameSessionId = Number.isInteger(req.body?.GameSessionId) ? req.body.GameSessionId : null
	if (gameSessionId === null) return res.status(400).json({ success: false, error: 'GameSessionId is required' })
	const playerIds = Array.isArray(req.body?.PlayerIds) ? req.body.PlayerIds.filter(Number.isInteger) : []
	if (playerIds.length === 0) return res.status(400).json({ success: false, error: 'PlayerIds is required' })
	const room = roomOfSession(gameSessionId)
	if (!room) return res.status(404).json({ success: false, error: 'This game session does not exist!' })
	if (!canModerateRoom(room, req.accountId)) return res.status(403).json({ success: false, error: 'Forbidden' })
	const kicked = playerIds.filter((id) => id !== req.accountId && !canModerateRoom(room, id) && isIn(id, gameSessionId))
	for (const id of kicked) sendToDorm(id)
	for (const id of kicked) auditKick(req.accountId, `kicked @${nameOf(id)} out of ${roomName(room)}`, { playerId: id, roomId: room.RoomId, gameSessionId })
	if (kicked.length) {
		notifyPlayers(kicked, MODERATION_KICK, kickFrame({
			category: CATEGORY.Moderator, gameSessionId, isHostKick: true,
			message: `You have been kicked from ${roomName(room)}.`, reporterId: req.accountId,
		}))
	}
	res.json({ success: true, error: '' })
})

// One player out of one instance, with a reason, from the in-room menu. Narrower: the room's owner or a
// co-owner, or Blueprint staff.
moderation.post('/api/PlayerReporting/v1/roomModKick', requireAccount, (req, res) => {
	const gameSessionId = int(field(req, 'GameSessionId'))
	if (gameSessionId === null) return res.status(400).json({ success: false, error: 'GameSessionId is required' })
	const playerId = int(field(req, 'PlayerId'))
	if (playerId === null) return res.status(400).json({ success: false, error: 'PlayerId is required' })
	const reason = field(req, 'Reason').trim()
	const room = roomOfSession(gameSessionId)
	if (!room) return res.status(404).json({ success: false, error: 'This game session does not exist!' })
	const runsRoom = canManageRoom(room, req.accountId)
	if (!runsRoom && !isStaff(req.accountId)) return res.status(403).json({ success: false, error: 'Forbidden' })
	if (playerId === req.accountId) return res.json({ success: false, error: 'You cannot kick yourself!' })
	if (canManageRoom(room, playerId)) return res.json({ success: false, error: 'You cannot kick an owner of this room!' })
	if (!isIn(playerId, gameSessionId)) return res.json({ success: false, error: 'That player is not in this game session!' })
	sendToDorm(playerId)
	auditKick(req.accountId, `kicked @${nameOf(playerId)} out of ${roomName(room)}${reason ? ': ' + reason : ''}`, { playerId, roomId: room.RoomId, gameSessionId, reason })
	notifyPlayers([playerId], MODERATION_KICK, kickFrame({
		category: CATEGORY.Moderator, gameSessionId, isHostKick: runsRoom, reporterId: req.accountId,
		message: reason ? `You have been kicked from ${roomName(room)}. Reason: ${reason}` : `You have been kicked from ${roomName(room)}.`,
	}))
	res.json({ success: true, error: '' })
})

// ---- vote to kick ----

const isYes = (value) => ['true', '1', 'yes'].includes(String(value ?? '').trim().toLowerCase())

function openVote(gameSessionId, playerId) {
	return db.prepare('SELECT * FROM room_votes WHERE game_session_id = ? AND player_id = ? AND init = 1 AND voted_at > ? ORDER BY id DESC LIMIT 1')
		.get(gameSessionId, playerId, new Date(Date.now() - VOTE_WINDOW_MS).toISOString()) ?? null
}

const onCooldown = (voterId) =>
	!!db.prepare('SELECT 1 FROM room_votes WHERE voter_id = ? AND init = 1 AND voted_at > ? LIMIT 1')
		.get(voterId, new Date(Date.now() - VOTE_CALL_COOLDOWN_MS).toISOString())

/** Yes votes in this vote: each voter's latest ballot since it was called. */
function yesVotes(gameSessionId, playerId, sinceId) {
	return db.prepare(`SELECT COUNT(*) AS yes FROM room_votes WHERE id IN (
		SELECT MAX(id) FROM room_votes WHERE game_session_id = ? AND player_id = ? AND id >= ? GROUP BY voter_id
	) AND response = 1`).get(gameSessionId, playerId, sinceId).yes
}

/**
 * Who gets a say: everyone standing in the session now, and anyone who has voted in this vote and is still
 * counted, but never the player being voted on. A player whose presence lapsed mid-game would otherwise shrink
 * the room until one caller's own yes was a majority, and the vote carried the moment it was called.
 */
function electorate(gameSessionId, playerId, sinceId) {
	const voters = db.prepare('SELECT DISTINCT voter_id FROM room_votes WHERE game_session_id = ? AND player_id = ? AND id >= ?').all(gameSessionId, playerId, sinceId).map((r) => r.voter_id)
	return new Set([...playersIn(gameSessionId), ...voters].filter((id) => id !== playerId)).size
}

/** A vote carries with at least two yes votes that are more than half of those with a say. Never on one ballot. */
const MIN_YES = 2
const carries = (yes, gameSessionId, playerId, sinceId) => yes >= MIN_YES && yes > electorate(gameSessionId, playerId, sinceId) / 2

// Calling a vote, or answering one: the first ballot on a player in a session calls it, and the rest of
// the room is asked. At least two yes votes, more than half of the room (the accused not counted), carry it.
moderation.post('/api/PlayerReporting/v3/voteToKick', requireAccount, (req, res) => {
	const playerId = int(field(req, 'PlayerId'))
	if (playerId === null) return res.status(400).json({ success: false, error: 'PlayerId is required' })
	const gameSessionId = int(field(req, 'GameSessionId'))
	if (gameSessionId === null) return res.status(400).json({ success: false, error: 'GameSessionId is required' })
	const reason = field(req, 'Reason')
	if (!isIn(req.accountId, gameSessionId)) return res.status(403).json({ success: false, error: 'You are not in that game session!' })
	if (!isIn(playerId, gameSessionId)) return res.status(403).json({ success: false, error: 'That player is not in that game session!' })
	if (playerId === req.accountId) return res.status(400).json({ success: false, error: 'You cannot vote to kick yourself!' })
	const room = roomOfSession(gameSessionId)
	if ((room && canModerateRoom(room, playerId)) || isStaff(playerId)) return res.status(403).json({ success: false, error: "That player runs this room and can't be voted out." })

	const response = isYes(field(req, 'Response'))
	const open = openVote(gameSessionId, playerId)
	const calling = open === null
	if (calling) {
		if (!response) return res.status(409).json({ success: false, error: 'There is no vote in progress!' })
		if (onCooldown(req.accountId)) return res.status(429).json({ success: false, error: 'You are calling votes too quickly!' })
	}
	const ballotId = Number(db.prepare('INSERT INTO room_votes (game_session_id, player_id, voter_id, response, init, reason, voted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(gameSessionId, playerId, req.accountId, response ? 1 : 0, calling ? 1 : 0, calling ? reason : '', now()).lastInsertRowid)
	// The kicked player is told what the vote was called for, not whatever the deciding ballot said.
	const calledFor = calling ? reason : open.reason

	const yes = yesVotes(gameSessionId, playerId, open?.id ?? ballotId)
	if (carries(yes, gameSessionId, playerId, open?.id ?? ballotId)) {
		say('votekick', `account ${playerId} was voted out of instance ${gameSessionId} (${yes} yes of ${electorate(gameSessionId, playerId, open?.id ?? ballotId)})`)
		auditKick(null, `@${nameOf(playerId)} was voted out of ${roomName(roomOfSession(gameSessionId))} (${yes} of ${electorate(gameSessionId, playerId, open?.id ?? ballotId)} voted yes; called for "${calledFor}")`, {
			playerId, gameSessionId, yes, voters: db.prepare('SELECT DISTINCT voter_id FROM room_votes WHERE game_session_id = ? AND player_id = ? AND id >= ? AND response = 1').all(gameSessionId, playerId, open?.id ?? ballotId).map((r) => r.voter_id),
		})
		sendToDorm(playerId)
		notifyPlayers([playerId], MODERATION_KICK, kickFrame({
			category: CATEGORY.VoteKick, gameSessionId, isHostKick: false, reporterId: req.accountId, voteKickReason: calledFor,
			message: `You have been kicked from ${roomName(roomOfSession(gameSessionId))}.`,
		}))
		return res.json({ success: true, error: '' })
	}
	if (!calling) return res.json({ success: true, error: '' })
	auditKick(req.accountId, `called a vote to kick @${nameOf(playerId)}${reason ? ': ' + reason : ''}`, { playerId, gameSessionId, reason })

	// Everyone in the session is asked, the accused included; the caller has already voted. The
	// message's FromPlayerId is the player being voted on, and Data is the reason as plain text.
	for (const toId of playersIn(gameSessionId).filter((id) => id !== req.accountId)) {
		notifyPlayers([toId], MESSAGE_RECEIVED, { Id: Date.now(), FromPlayerId: playerId, ToPlayerId: toId, Type: VOTE_TO_KICK, Data: reason, SentTime: now() })
	}
	res.json({ success: true, error: '' })
})

// ---- warnings ----

const warningDto = (r) => ({
	Id: r.id, PlayerId: r.player_id, ModeratorPlayerId: r.moderator_id, ReportCategory: r.report_category,
	DisplayReason: r.display_reason, CreatedAt: r.created_at,
})

moderation.post('/api/playerwarnings', requireAccount, (req, res) => {
	if (!isStaff(req.accountId)) return res.status(403).json({ success: false, error: 'Forbidden' })
	const warnedId = int(field(req, 'WarnedPlayerId'))
	if (warnedId === null) return res.status(400).json({ success: false, error: 'WarnedPlayerId is required' })
	db.prepare('INSERT INTO player_warnings (player_id, moderator_id, report_category, display_reason, moderator_note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
		.run(warnedId, req.accountId, int(field(req, 'ReportCategory')) ?? 0, field(req, 'DisplayReason') || null, field(req, 'ModeratorNote') || null, now())
	res.json({ success: true, error: '' })
})

moderation.get('/api/playerwarnings', requireAccount, (req, res) => {
	res.json(db.prepare('SELECT * FROM player_warnings WHERE player_id = ? ORDER BY id').all(req.accountId).map(warningDto))
})

// ---- room roles ----

// Does the caller hold at least this role in the room? A bare true/false; the creator always passes.
moderation.post('/api/rooms/v1/verifyRole', optionalAccount, (req, res) => {
	const roomId = int(field(req, 'roomId') || req.query.roomId)
	const role = int(field(req, 'role') || req.query.role) ?? 0
	const accountId = req.accountId ?? null
	const room = roomId === null ? null : getRoomById(roomId)
	if (accountId === null || !room) return res.json(false)
	if (room.CreatorAccountId === accountId) return res.json(true)
	res.json((room.Roles ?? []).some((r) => r.AccountId === accountId && r.Role >= role))
})

export { canModerateRoom }
