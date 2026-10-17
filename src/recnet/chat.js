// The Chat service: the watch's messages tab. DMs and group chats, party chat, read pointers,
// snooze/favorite, and live delivery over the hub. Ported from RecFlare's chat worker (MIT, djdevin).
//
// A thread's membership is both the gate (only members read or post) and the playerIds the client
// draws. Every new message is pushed to every member as a ChatMessageReceived frame, so conversations
// update live. System notices ("started a chat", "joined", "left") are sent by player -5.
import { Router } from 'express'
import { db, now } from '../db.js'
import { field, requireAccount } from './common.js'
import { notifyPlayer } from './notify.js'
import { hasBlocked } from './social.js'
import { censorSlurs } from '../slurs.js'

export const chat = Router()

const RESULT = { Success: 0, InvalidArguments: 1, MembershipNotFound: 3, PlayerAlreadyOnThread: 4 }
const TYPE = { Player: 0, Club: 1, Party: 2 }
const MESSAGE_TYPE = { Text: 0, PartyInvite: 1, Photo: 2 }   // a message's {Type} (the game's chat message kinds)
const SYSTEM_SENDER = -5
const MAX_MEMBERS = 50
const MAX_NAME = 128
const DEFAULT_COUNT = 16
const THREAD_MESSAGES = 50
const MAX_COUNT = 100
const SNOOZED_FOREVER = '9999-12-31T23:59:59Z'
const PARTY_INVITE_MINUTES = 60
const PRIVACY = ['Friends', 'Favorites', 'NoOne']

const notice = (data) => JSON.stringify({ Type: 0, Version: 1, Data: data })

// ---- storage ----

const toMessage = (r) => ({
	chatMessageId: r.id, chatThreadId: r.thread_id, senderPlayerId: r.sender_id, timeSent: r.sent_at, contents: r.contents,
	moderationState: r.moderation_state,
})

const THREAD_SELECT = `SELECT t.id, t.name, t.type,
	(SELECT group_concat(player_id) FROM (SELECT player_id FROM chat_members WHERE thread_id = t.id ORDER BY player_id)) AS player_ids,
	me.last_read_message_id, me.snoozed_until, me.is_favorited,
	m.id AS m_id, m.thread_id AS m_thread_id, m.sender_id AS m_sender_id, m.sent_at AS m_sent_at, m.contents AS m_contents,
	m.moderation_state AS m_moderation_state
	FROM chat_members me JOIN chat_threads t ON t.id = me.thread_id LEFT JOIN chat_messages m ON m.id = t.latest_message_id`

function toThread(r) {
	return {
		latestMessage: r.m_id === null ? null : toMessage({
			id: r.m_id, thread_id: r.m_thread_id, sender_id: r.m_sender_id, sent_at: r.m_sent_at, contents: r.m_contents, moderation_state: r.m_moderation_state,
		}),
		chatThreadId: r.id,
		playerIds: r.player_ids === null ? [] : r.player_ids.split(',').map(Number),
		lastReadMessageId: r.last_read_message_id ?? 0,
		chatThreadName: r.name ?? '',
		chatThreadType: r.type,
		snoozedUntil: r.snoozed_until,
		isFavorited: r.is_favorited !== 0,
	}
}

const threadsFor = (playerId, limit) =>
	db.prepare(`${THREAD_SELECT} WHERE me.player_id = ? ORDER BY t.latest_message_id DESC LIMIT ?`).all(playerId, limit).map(toThread)

function threadFor(threadId, playerId) {
	const r = db.prepare(`${THREAD_SELECT} WHERE me.thread_id = ? AND me.player_id = ?`).get(threadId, playerId)
	return r ? toThread(r) : null
}

function partyThreadFor(playerId) {
	const r = db.prepare(`${THREAD_SELECT} WHERE me.player_id = ? AND t.type = ? ORDER BY t.id DESC LIMIT 1`).get(playerId, TYPE.Party)
	return r ? toThread(r) : null
}

const isMember = (threadId, playerId) => !!db.prepare('SELECT 1 FROM chat_members WHERE thread_id = ? AND player_id = ?').get(threadId, playerId)
const memberIdsOf = (threadId) => db.prepare('SELECT player_id FROM chat_members WHERE thread_id = ? ORDER BY player_id').all(threadId).map((r) => r.player_id)
const addMember = (threadId, playerId) => db.prepare('INSERT OR IGNORE INTO chat_members (thread_id, player_id) VALUES (?, ?)').run(threadId, playerId)

const messagesOf = (threadId, limit) =>
	db.prepare('SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY id DESC LIMIT ?').all(threadId, limit).map(toMessage)

/** A message's text with slurs masked (the client's {Type, Version, Data} envelope, or bare text). */
function filtered(contents) {
	try {
		const envelope = JSON.parse(contents)
		if (envelope && typeof envelope === 'object' && typeof envelope.Data === 'string') {
			const clean = censorSlurs(envelope.Data)
			return clean === envelope.Data ? contents : JSON.stringify({ ...envelope, Data: clean })
		}
	} catch { /* not JSON: bare text */ }
	return typeof contents === 'string' ? censorSlurs(contents) : contents
}

/** Stores a message, makes it the thread's latest, and pushes it to every member. */
function post(threadId, senderId, contents) {
	if (senderId > 0) contents = filtered(contents)
	const id = Number(db.prepare('INSERT INTO chat_messages (thread_id, sender_id, sent_at, contents) VALUES (?, ?, ?, ?)')
		.run(threadId, senderId, now(), contents).lastInsertRowid)
	db.prepare('UPDATE chat_threads SET latest_message_id = ? WHERE id = ?').run(id, threadId)
	const message = toMessage(db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id))
	for (const playerId of memberIdsOf(threadId)) notifyPlayer(playerId, 'ChatMessageReceived', message)
	return message
}

function createThread(playerIds, { type = TYPE.Player, startedBy } = {}) {
	const id = Number(db.prepare('INSERT INTO chat_threads (type, created_at) VALUES (?, ?)').run(type, now()).lastInsertRowid)
	for (const playerId of new Set(playerIds)) addMember(id, playerId)
	if (startedBy !== undefined) post(id, SYSTEM_SENDER, notice(`Player <@U${startedBy}> started a chat`))
	return id
}

/** The player thread with exactly these members, if there is one. */
function threadWithExactly(playerIds) {
	const members = [...new Set(playerIds)]
	const row = db.prepare(`SELECT m.thread_id FROM chat_members m JOIN chat_threads t ON t.id = m.thread_id
		WHERE t.type = ? GROUP BY m.thread_id
		HAVING COUNT(*) = ? AND COUNT(CASE WHEN m.player_id IN (${members.map(() => '?').join(',')}) THEN 1 END) = ?
		ORDER BY m.thread_id LIMIT 1`).get(TYPE.Player, members.length, ...members, members.length)
	return row?.thread_id ?? null
}

/** The read pointer only moves forward, and never past the thread's real latest message. */
function markRead(threadId, playerId, messageId = null) {
	db.prepare(`UPDATE chat_members SET last_read_message_id = MAX(COALESCE(last_read_message_id, 0), MIN(
		COALESCE(?, (SELECT latest_message_id FROM chat_threads WHERE id = ?), 0),
		COALESCE((SELECT latest_message_id FROM chat_threads WHERE id = ?), 0)))
		WHERE thread_id = ? AND player_id = ?`).run(messageId, threadId, threadId, threadId, playerId)
}

function withMessages(threadId, playerId, limit) {
	const thread = threadFor(threadId, playerId)
	if (!thread) return null
	const { latestMessage: _latest, ...rest } = thread
	return { ...rest, messages: messagesOf(threadId, limit) }
}

/**
 * A chat party invite, for matchmaking to take up (matchmake/chatinvite/{thread}/{message}): the message if it is one,
 * in a thread the taker is on. { message, why }: why is 'missing', 'not-invite' or 'expired'.
 */
export function partyInviteFor(threadId, messageId, takerId) {
	const row = db.prepare('SELECT * FROM chat_messages WHERE id = ? AND thread_id = ?').get(messageId, threadId)
	if (!row || !isMember(threadId, takerId)) return { why: 'missing' }
	let type = null
	try { type = JSON.parse(row.contents)?.Type ?? null } catch { /* plain text */ }
	if (type !== MESSAGE_TYPE.PartyInvite) return { why: 'not-invite' }
	if (Date.now() - Date.parse(row.sent_at) > PARTY_INVITE_MINUTES * 60_000) return { why: 'expired' }
	return { message: row }
}

/** Someone who took a party invite joins the inviter's party chat (the newest party thread the inviter is on). */
export function joinPartyOf(hostId, guestId) {
	const party = partyThreadFor(hostId)
	if (!party || isMember(party.chatThreadId, guestId)) return
	addMember(party.chatThreadId, guestId)
	post(party.chatThreadId, SYSTEM_SENDER, notice(`Player <@U${guestId}> joined`))
}

/** A direct message from one player to another, in their shared chat (started if they have none): what the Messages app shows. */
export function sendDirectChat(fromId, toId, text) {
	if (hasBlocked(fromId, toId) || hasBlocked(toId, fromId)) return { error: "They've blocked each other, so the message can't be sent." }
	const id = threadWithExactly([fromId, toId]) ?? createThread([fromId, toId], { startedBy: fromId })
	const message = post(id, fromId, JSON.stringify({ Type: 0, Version: 1, Data: text }))
	markRead(id, fromId, message.chatMessageId)
	return message
}

// Player settings this service keeps: chat privacy, and the party chat a player last opened.
const setting = (playerId, key) => db.prepare('SELECT value FROM player_settings WHERE account_id = ? AND key = ?').get(playerId, key)?.value
const putSetting = (playerId, key, value) =>
	db.prepare('INSERT INTO player_settings (account_id, key, value) VALUES (?, ?, ?) ON CONFLICT(account_id, key) DO UPDATE SET value = excluded.value')
		.run(playerId, key, value)

function privacyOf(value) {
	const raw = String(value ?? '').trim()
	if (!raw) return undefined
	const byName = PRIVACY.findIndex((n) => n.toLowerCase() === raw.toLowerCase())
	if (byName !== -1) return byName
	const n = Number.parseInt(raw, 10)
	return n >= 0 && n < PRIVACY.length ? n : undefined
}

const privacyOfPlayer = (playerId) => ({
	directMessagePrivacySetting: privacyOf(setting(playerId, 'directMessagePrivacySetting')) ?? 0,
	groupChatPrivacySetting: privacyOf(setting(playerId, 'groupChatPrivacySetting')) ?? 0,
})

// ---- request helpers ----

function count(req, fallback = DEFAULT_COUNT) {
	const n = Number.parseInt(String(field(req, 'messageCount') || req.query.MessageCount || req.query.messageCount || ''), 10)
	return Number.isNaN(n) || n <= 0 ? fallback : Math.min(n, MAX_COUNT)
}

/** The ids= the client sends, from the query and the form, as numbers. */
function idsOf(req) {
	const raw = [req.query.ids, req.body?.ids].flat().filter((v) => v !== undefined)
	return raw.flatMap((v) => String(v).split(',')).map((v) => Number.parseInt(v, 10)).filter(Number.isInteger)
}

const truthy = (value) => ['true', '1', 'yes'].includes(String(value ?? '').trim().toLowerCase())
const threadId = (req) => Number.parseInt(req.params.id, 10)

const sentMessage = (m) => ({
	ChatMessageId: m.chatMessageId, ChatThreadId: m.chatThreadId, SenderPlayerId: m.senderPlayerId, TimeSent: m.timeSent,
	Contents: m.contents, ModerationState: m.moderationState,
})

function partyThreadDto(thread, messages) {
	return {
		ChatThreadId: thread.chatThreadId, ChatThreadType: thread.chatThreadType, LastReadMessageId: thread.lastReadMessageId,
		Messages: messages.map(sentMessage), LatestMessage: thread.latestMessage === null ? null : sentMessage(thread.latestMessage),
		PlayerIds: thread.playerIds, ChatThreadName: thread.chatThreadName === '' ? null : thread.chatThreadName,
		SnoozedUntil: thread.snoozedUntil, IsFavorited: thread.isFavorited, ClubId: null,
	}
}

/** Opens (or finds) the thread for these members; a new one's "started a chat" notice is pushed as it is made. */
function openThread(req) {
	const members = [...new Set([req.accountId, ...idsOf(req)])]
	if (members.length < 2 || members.length > MAX_MEMBERS) return null
	const existing = threadWithExactly(members)
	if (existing) return existing
	// A new chat never includes someone who has blocked the starter, or whom the starter blocked.
	if (members.some((id) => id !== req.accountId && (hasBlocked(id, req.accountId) || hasBlocked(req.accountId, id)))) return null
	return createThread(members, { startedBy: req.accountId })
}

// ---- routes ----

chat.get('/', (_req, res) => res.json({ service: 'chat', status: 'ok' }))

// The inbox: the caller's threads, newest conversation first.
chat.get('/thread', requireAccount, (req, res) => res.json(threadsFor(req.accountId, count(req))))

// Open a thread with these players and post the first message, in one call. The client also sends it
// with no message right after /thread/withmembers, which opens the thread without posting.
chat.post('/thread', requireAccount, (req, res) => {
	const id = openThread(req)
	if (id === null) return res.status(400).end()
	const contents = field(req, 'messageContents').trim()
	const posted = contents ? post(id, req.accountId, contents) : null
	if (posted) markRead(id, req.accountId, posted.chatMessageId)
	res.json({ chatThread: threadFor(id, req.accountId), chatResult: posted ? RESULT.Success : RESULT.InvalidArguments })
})

chat.post('/thread/withmembers', requireAccount, (req, res) => {
	const id = openThread(req)
	if (id === null) return res.status(400).end()
	res.json(withMessages(id, req.accountId, count(req, THREAD_MESSAGES)))
})

chat.get('/settings/partyinvite', requireAccount, (_req, res) => res.json({ InviteLinkLifetimeInMinutes: PARTY_INVITE_MINUTES }))

// The caller's party chat: the newest one they are on, or the one they were invited to if it is still
// recent enough to join. {} when there is none.
chat.get('/thread/party', requireAccount, (req, res) => {
	let thread = partyThreadFor(req.accountId)
	if (!thread) {
		const latest = Number.parseInt(String(setting(req.accountId, 'LatestPartyChat') ?? ''), 10)
		const meta = latest > 0 ? db.prepare('SELECT type, created_at FROM chat_threads WHERE id = ?').get(latest) : null
		if (!meta || meta.type !== TYPE.Party || Date.now() - Date.parse(meta.created_at) > PARTY_INVITE_MINUTES * 60_000) return res.json({})
		addMember(latest, req.accountId)
		post(latest, SYSTEM_SENDER, notice(`Player <@U${req.accountId}> joined`))
		thread = threadFor(latest, req.accountId)
	}
	res.json(partyThreadDto(thread, messagesOf(thread.chatThreadId, THREAD_MESSAGES)))
})

chat.post('/thread/party', requireAccount, (req, res) => {
	const id = createThread([req.accountId], { type: TYPE.Party })
	putSetting(req.accountId, 'LatestPartyChat', String(id))
	res.json({ ChatThread: partyThreadDto(threadFor(id, req.accountId), messagesOf(id, THREAD_MESSAGES)), ChatResult: RESULT.Success })
})

chat.get('/thread/chatPrivacySetting', requireAccount, (req, res) => res.json({ playerId: req.accountId, ...privacyOfPlayer(req.accountId) }))

chat.put('/thread/chatPrivacySetting', requireAccount, (req, res) => {
	for (const key of ['directMessagePrivacySetting', 'groupChatPrivacySetting']) {
		const value = privacyOf(field(req, key))
		if (value !== undefined) putSetting(req.accountId, key, PRIVACY[value])
	}
	res.json({ playerId: req.accountId, ...privacyOfPlayer(req.accountId) })
})

chat.get('/thread/checkCanSendDirectMessageWithPrivacySetting', requireAccount, (_req, res) => res.json(RESULT.Success))

chat.get('/thread/:id(\\d+)', requireAccount, (req, res) => {
	const thread = withMessages(threadId(req), req.accountId, count(req, THREAD_MESSAGES))
	if (!thread) return res.status(404).end()
	res.json(thread)
})

// Posting into a thread (both spellings).
chat.post(['/thread/:id(\\d+)', '/thread/:id(\\d+)/message'], requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.status(404).end()
	const contents = field(req, 'messageContents').trim()
	const posted = contents ? post(id, req.accountId, contents) : null
	if (posted) markRead(id, req.accountId, posted.chatMessageId)
	const result = posted ? RESULT.Success : RESULT.InvalidArguments
	res.json({ ChatMessage: posted ? sentMessage(posted) : null, ChatResult: result, chatResult: result, chatThread: withMessages(id, req.accountId, THREAD_MESSAGES) })
})

chat.get('/thread/:id(\\d+)/message', requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.status(404).end()
	res.json(messagesOf(id, count(req)))
})

// Any member may rename; an empty name goes back to the member list.
chat.all('/thread/:id(\\d+)/rename', requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.json(RESULT.MembershipNotFound)
	const name = field(req, 'name').trim().slice(0, MAX_NAME)
	db.prepare('UPDATE chat_threads SET name = ? WHERE id = ?').run(name || null, id)
	res.json(RESULT.Success)
})

// Leaving keeps the thread for everyone else; they see a "left" notice (and so does the leaver, which is
// what tells their client the thread is gone).
chat.all('/thread/:id(\\d+)/leave', requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.json(RESULT.MembershipNotFound)
	post(id, SYSTEM_SENDER, notice(`Player <@U${req.accountId}> left`))
	db.prepare('DELETE FROM chat_members WHERE thread_id = ? AND player_id = ?').run(id, req.accountId)
	res.json(RESULT.Success)
})

chat.all('/thread/:id(\\d+)/snooze', requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.json(RESULT.MembershipNotFound)
	db.prepare('UPDATE chat_members SET snoozed_until = ? WHERE thread_id = ? AND player_id = ?')
		.run(truthy(field(req, 'snooze')) ? SNOOZED_FOREVER : null, id, req.accountId)
	res.json(RESULT.Success)
})

chat.all('/thread/:id(\\d+)/favorite', requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.json(RESULT.MembershipNotFound)
	db.prepare('UPDATE chat_members SET is_favorited = ? WHERE thread_id = ? AND player_id = ?').run(truthy(field(req, 'favorite')) ? 1 : 0, id, req.accountId)
	res.json(RESULT.Success)
})

// Pulling someone into a conversation you are part of.
chat.post('/thread/:id(\\d+)/member/:playerId(\\d+)', requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.json(RESULT.MembershipNotFound)
	const playerId = Number.parseInt(req.params.playerId, 10)
	if (isMember(id, playerId)) return res.json(RESULT.PlayerAlreadyOnThread)
	addMember(id, playerId)
	post(id, SYSTEM_SENDER, notice(`Player <@U${playerId}> joined`))
	res.json(RESULT.Success)
})

chat.all(['/thread/:id(\\d+)/read', '/thread/:id(\\d+)/message/:messageId(\\d+)/read'], requireAccount, (req, res) => {
	const id = threadId(req)
	if (!isMember(id, req.accountId)) return res.status(404).end()
	markRead(id, req.accountId, req.params.messageId === undefined ? null : Number.parseInt(req.params.messageId, 10))
	res.json(RESULT.Success)
})
