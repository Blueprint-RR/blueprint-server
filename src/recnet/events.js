// Player events: making one, RSVPs, inviting people, the event browser, and editing or cancelling.
// Ported from RecFlare's api event routes and events-db (MIT, djdevin).
//
// The hub tells the creator when their event is made, everyone going when it changes or is cancelled,
// and a player when their own response changes. An invitation is an inbox message (type 81).
import { Router } from 'express'
import { db, now } from '../db.js'
import { field, optionalAccount, requireAccount } from './common.js'
import { notifyPlayer } from './notify.js'
import { sendMessage } from './social.js'

export const events = Router()

const RESPONSE = { Going: 0, Interested: 1, CantGo: 2, Pending: 3 }
const NOTIFY = { Created: 80, Updated: 81, Deleted: 82, ResponseChanged: 83 }
const EVENT_INVITATION = 81 // inbox message type
const ACCESSIBILITY = { Private: 0, Public: 1, Unlisted: 2 }
const MAX_NAME = 64
const MAX_DESCRIPTION = 512
const MAX_DURATION_MS = 24 * 60 * 60 * 1000
const DEFAULT_DURATION_MS = 60 * 60 * 1000
const TAG_FILTERS = ['workshops', 'celebration', 'game', 'meetup', 'performance', 'coop', 'grandopening', 'class', 'competition']

// ---- storage ----

/** Event times are stored without milliseconds, as the client writes them. */
const eventTime = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
function parseTime(raw) {
	if (typeof raw !== 'string') return undefined
	const ms = Date.parse(raw)
	return Number.isNaN(ms) ? undefined : eventTime(ms)
}

function toEvent(r) {
	return {
		PlayerEventId: r.id, CreatorPlayerId: r.creator_id, ImageName: r.image_name, RoomId: r.room_id, SubRoomId: r.subroom_id, ClubId: r.club_id,
		Name: r.name, Description: r.description, StartTime: r.start_time, EndTime: r.end_time, AttendeeCount: r.attendee_count, State: r.state,
		Accessibility: r.accessibility, IsMultiInstance: r.is_multi_instance === 1, SupportMultiInstanceRoomChat: r.support_multi_instance_room_chat === 1,
		DefaultBroadcastPermissions: r.default_broadcast_permissions, CanRequestBroadcastPermissions: r.can_request_broadcast_permissions,
	}
}

// Which room instance a multi-instance event is broadcasting from, by event id. Instances only live
// in memory, so this does too: after a restart nobody is broadcasting.
const broadcasting = new Map()

/** What most reads serve: no State, ImageName never null, and the instance broadcasting it (if any). */
function base(event) {
	const { State: _state, ...rest } = event
	return { ...rest, ImageName: event.ImageName ?? '', BroadcastingRoomInstanceId: broadcasting.get(event.PlayerEventId) ?? null }
}

/** The hub's (camelCase) form, with times to the client's tick precision. */
function notification(event, tags = []) {
	const ticks = (iso) => {
		const m = /^(.*?)(?:\.(\d+))?Z$/.exec(iso)
		return m ? `${m[1]}.${(m[2] ?? '').padEnd(7, '0').slice(0, 7)}Z` : iso
	}
	return {
		tags, playerEventId: event.PlayerEventId, creatorPlayerId: event.CreatorPlayerId, roomId: event.RoomId, subRoomId: event.SubRoomId,
		clubId: event.ClubId, name: event.Name, description: event.Description, imageName: event.ImageName ?? '', startTime: ticks(event.StartTime),
		endTime: ticks(event.EndTime), attendeeCount: event.AttendeeCount, accessibility: event.Accessibility, isMultiInstance: event.IsMultiInstance,
		supportMultiInstanceRoomChat: event.SupportMultiInstanceRoomChat, defaultBroadcastPermissions: event.DefaultBroadcastPermissions,
		canRequestBroadcastPermissions: event.CanRequestBroadcastPermissions, broadcastingRoomInstanceId: broadcasting.get(event.PlayerEventId) ?? null,
	}
}

const toResponse = (r) => ({ PlayerEventResponseId: r.id, PlayerEventId: r.event_id, PlayerId: r.player_id, CreatedAt: r.responded_at, Type: r.status })

const getEvent = (id) => {
	const r = db.prepare('SELECT * FROM events WHERE id = ?').get(id)
	return r ? toEvent(r) : null
}
const tagsOf = (id) => db.prepare('SELECT tag, type FROM event_tags WHERE event_id = ? ORDER BY tag').all(id)
const goingIds = (id) => db.prepare('SELECT player_id FROM event_attendees WHERE event_id = ? AND status = ? ORDER BY player_id').all(id, RESPONSE.Going).map((r) => r.player_id)
const responseOf = (eventId, playerId) => db.prepare('SELECT * FROM event_attendees WHERE event_id = ? AND player_id = ?').get(eventId, playerId) ?? null

const bySoonest = (a, b) => a.StartTime.localeCompare(b.StartTime) || a.PlayerEventId - b.PlayerEventId
const byAttendance = (a, b) => b.AttendeeCount - a.AttendeeCount || bySoonest(a, b)

function recount(id) {
	const going = db.prepare('SELECT COUNT(*) AS n FROM event_attendees WHERE event_id = ? AND status = ?').get(id, RESPONSE.Going).n
	db.prepare('UPDATE events SET attendee_count = ? WHERE id = ?').run(going, id)
}

function setTags(id, tags) {
	db.prepare('DELETE FROM event_tags WHERE event_id = ?').run(id)
	const insert = db.prepare('INSERT INTO event_tags (event_id, tag, type) VALUES (?, ?, ?) ON CONFLICT(event_id, tag) DO UPDATE SET type = excluded.type')
	for (const { tag, type } of tags) insert.run(id, tag, type)
}

/**
 * The answer to a create/update/respond: the event wrapped with its tags. Builds after 20230414 read
 * PlayerEvent.Tags as {Tag, Type} pairs; plain names fail the whole answer ("An error occurred").
 * TagModifyResult.Tags stays a list of names.
 */
function result(event) {
	const tags = tagsOf(event.PlayerEventId)
	return { PlayerEvent: { Tags: tags.map((t) => ({ Tag: t.tag, Type: t.type })), ...base(event) }, Result: 0, TagModifyResult: { Result: 0, Tags: tags.map((t) => t.tag) } }
}

// ---- reading what the client sends ----

const asInt = (v) => {
	if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v)
	if (typeof v === 'string') {
		const n = Number.parseInt(v, 10)
		if (!Number.isNaN(n)) return n
	}
	return undefined
}

/** Tags as names or {Tag, Type} pairs; lower-cased, without the #, de-duplicated. */
function parseTags(raw) {
	if (!Array.isArray(raw)) return undefined
	const byTag = new Map()
	for (const entry of raw) {
		const source = typeof entry === 'object' && entry !== null ? entry : {}
		const name = typeof entry === 'string' ? entry : source.tag ?? source.Tag
		if (typeof name !== 'string') continue
		const tag = name.trim().replace(/^#/, '').toLowerCase()
		if (tag) byTag.set(tag, { tag, type: asInt(source.type ?? source.Type) ?? 0 })
	}
	return [...byTag.values()]
}

/** A create/update body, with or without a PlayerEvent wrapper. Only what was sent is set. */
function parseEventBody(body) {
	const outer = typeof body === 'object' && body !== null ? body : {}
	const obj = typeof outer.PlayerEvent === 'object' && outer.PlayerEvent !== null ? outer.PlayerEvent : outer
	const has = (key) => Object.hasOwn(obj, key)
	const nullableInt = (key) => (has(key) ? (obj[key] === null ? null : asInt(obj[key])) : undefined)
	const bool = (key) => (typeof obj[key] === 'boolean' ? obj[key] : obj[key] === 'true' ? true : obj[key] === 'false' ? false : undefined)
	return {
		tags: parseTags(obj.Tags ?? obj.tags),
		imageName: has('ImageName') ? (obj.ImageName === null ? null : typeof obj.ImageName === 'string' ? obj.ImageName : undefined) : undefined,
		roomId: asInt(obj.RoomId),
		subRoomId: nullableInt('SubRoomId'),
		clubId: nullableInt('ClubId'),
		name: typeof obj.Name === 'string' ? obj.Name : undefined,
		description: typeof obj.Description === 'string' ? obj.Description : undefined,
		startTime: parseTime(obj.StartTime),
		endTime: parseTime(obj.EndTime),
		state: asInt(obj.State),
		accessibility: asInt(obj.Accessibility),
		isMultiInstance: bool('IsMultiInstance'),
		supportMultiInstanceRoomChat: bool('SupportMultiInstanceRoomChat'),
		defaultBroadcastPermissions: asInt(obj.DefaultBroadcastPermissions),
		canRequestBroadcastPermissions: asInt(obj.CanRequestBroadcastPermissions),
	}
}

/** Why this input can't be saved, or null. Length counts characters as the player sees them. */
function rejection(input, existing) {
	const length = (s) => [...s].length
	if (input.name !== undefined && length(input.name.trim()) > MAX_NAME) return `Event names can be at most ${MAX_NAME} characters.`
	if (input.description !== undefined && length(input.description) > MAX_DESCRIPTION) return `Event descriptions can be at most ${MAX_DESCRIPTION} characters.`
	const start = Date.parse(input.startTime ?? existing?.StartTime ?? eventTime(Date.now()))
	const storedEnd = input.endTime ?? existing?.EndTime
	const end = storedEnd === undefined ? start + DEFAULT_DURATION_MS : Date.parse(storedEnd)
	if (Number.isNaN(start) || Number.isNaN(end)) return null
	if (end < start) return 'An event cannot end before it starts.'
	if (end - start > MAX_DURATION_MS) return `An event can run for at most ${MAX_DURATION_MS / 3_600_000} hours.`
	return null
}

function createEvent(creatorId, input) {
	const start = input.startTime ?? eventTime(Date.now())
	const id = Number(db.prepare(`INSERT INTO events (creator_id, image_name, room_id, subroom_id, club_id, name, description, start_time, end_time,
		state, accessibility, is_multi_instance, support_multi_instance_room_chat, default_broadcast_permissions, can_request_broadcast_permissions)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
		creatorId, input.imageName ?? null, input.roomId ?? 0, input.subRoomId ?? null, input.clubId ?? null, input.name?.trim() || 'Untitled Event',
		input.description ?? '', start, input.endTime ?? eventTime(Date.parse(start) + DEFAULT_DURATION_MS), input.state ?? 0, input.accessibility ?? ACCESSIBILITY.Public,
		input.isMultiInstance ? 1 : 0, input.supportMultiInstanceRoomChat ? 1 : 0, input.defaultBroadcastPermissions ?? 0, input.canRequestBroadcastPermissions ?? 0,
	).lastInsertRowid)
	// The creator is going to their own event.
	db.prepare('INSERT INTO event_attendees (event_id, player_id, status, responded_at) VALUES (?, ?, ?, ?)').run(id, creatorId, RESPONSE.Going, eventTime(Date.now()))
	if (input.tags !== undefined) setTags(id, input.tags)
	return getEvent(id)
}

function updateEvent(id, input) {
	const e = getEvent(id)
	const pick = (value, current) => (value === undefined ? current : value)
	db.prepare(`UPDATE events SET image_name = ?, room_id = ?, subroom_id = ?, club_id = ?, name = ?, description = ?, start_time = ?, end_time = ?,
		state = ?, accessibility = ?, is_multi_instance = ?, support_multi_instance_room_chat = ?, default_broadcast_permissions = ?,
		can_request_broadcast_permissions = ? WHERE id = ?`).run(
		pick(input.imageName, e.ImageName), input.roomId ?? e.RoomId, pick(input.subRoomId, e.SubRoomId), pick(input.clubId, e.ClubId),
		input.name?.trim() || e.Name, input.description ?? e.Description, input.startTime ?? e.StartTime, input.endTime ?? e.EndTime,
		input.state ?? e.State, input.accessibility ?? e.Accessibility, (input.isMultiInstance ?? e.IsMultiInstance) ? 1 : 0,
		(input.supportMultiInstanceRoomChat ?? e.SupportMultiInstanceRoomChat) ? 1 : 0, input.defaultBroadcastPermissions ?? e.DefaultBroadcastPermissions,
		input.canRequestBroadcastPermissions ?? e.CanRequestBroadcastPermissions, id,
	)
	if (input.tags !== undefined) setTags(id, input.tags)
	return getEvent(id)
}

/** Events still to come (or under way), newest search first. #tags must all match; words match name or description. */
function searchEvents(query, skip, take, sort = 'StartTime') {
	const terms = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
	const tags = terms.filter((t) => t.startsWith('#')).map((t) => t.slice(1)).filter(Boolean)
	const words = terms.filter((t) => !t.startsWith('#'))
	const sql = tags.length === 0
		? 'SELECT * FROM events WHERE end_time >= ?'
		: `SELECT * FROM events WHERE end_time >= ? AND (SELECT COUNT(DISTINCT tag) FROM event_tags WHERE event_tags.event_id = events.id AND tag IN (${tags.map(() => '?').join(',')})) = ${tags.length}`
	let list = db.prepare(sql).all(eventTime(Date.now()), ...tags).map(toEvent)
	for (const word of words) list = list.filter((e) => e.Name.toLowerCase().includes(word) || e.Description.toLowerCase().includes(word))
	return list.sort(sort === 'Attendance' ? byAttendance : bySoonest).slice(skip, skip + take)
}

function idsFrom(...sources) {
	return sources.flat().filter((v) => v !== undefined && v !== null)
		.flatMap((v) => String(v).split(',')).map((v) => Number.parseInt(v.trim(), 10)).filter((n) => !Number.isNaN(n))
}

const byIds = (ids) => {
	if (!ids.length) return []
	const found = new Map(db.prepare(`SELECT * FROM events WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => [r.id, toEvent(r)]))
	return ids.map((id) => found.get(id)).filter(Boolean)
}

const skipTake = (req, take = 50) => [Number.parseInt(String(req.query.skip ?? ''), 10) || 0, Number.parseInt(String(req.query.take ?? ''), 10) || take]

// ---- hub pushes ----

const pushUpdated = (event) => {
	const payload = notification(event, tagsOf(event.PlayerEventId))
	for (const id of goingIds(event.PlayerEventId)) notifyPlayer(id, NOTIFY.Updated, payload)
}

// ---- the browser ----

events.get('/api/playerevents/v1', (req, res) => res.json(searchEvents('', ...skipTake(req)).map(base)))

events.get('/api/playerevents/v1/all', requireAccount, (req, res) =>
	res.json({ Created: db.prepare('SELECT * FROM events WHERE creator_id = ?').all(req.accountId).map(toEvent).sort(bySoonest), Responses: [] }))

// A player's public events: ones they made and ones they are going to, still to come.
events.get('/api/playerevents/v1/all/:playerId(\\d+)', (req, res) => {
	const playerId = Number(req.params.playerId)
	const at = eventTime(Date.now())
	const created = db.prepare('SELECT * FROM events WHERE creator_id = ? AND end_time >= ? AND accessibility = ?').all(playerId, at, ACCESSIBILITY.Public).map(toEvent)
	const going = db.prepare(`SELECT e.*, a.id AS a_id, a.event_id AS a_event_id, a.player_id AS a_player_id, a.status AS a_status, a.responded_at AS a_responded_at
		FROM event_attendees a JOIN events e ON e.id = a.event_id WHERE a.player_id = ? AND a.status = ? AND e.end_time >= ? AND e.accessibility = ?`)
		.all(playerId, RESPONSE.Going, at, ACCESSIBILITY.Public)
		.map((r) => ({ event: toEvent(r), response: toResponse({ id: r.a_id, event_id: r.a_event_id, player_id: r.a_player_id, status: r.a_status, responded_at: r.a_responded_at }) }))
		.sort((x, y) => bySoonest(x.event, y.event))
	res.json({ Created: created.sort(bySoonest).map(base), Responses: going.map((g) => ({ PlayerEvent: base(g.event), PlayerEventResponse: g.response })) })
})

events.get('/api/playerevents/v1/tagfilters', requireAccount, (_req, res) =>
	res.json({ PinnedFilters: TAG_FILTERS, PopularFilters: [...TAG_FILTERS].sort(), TrendingFilters: null }))

const clubEvents = (clubIds) => (clubIds.length
	? db.prepare(`SELECT * FROM events WHERE club_id IN (${clubIds.map(() => '?').join(',')})`).all(...clubIds).map(toEvent).sort(bySoonest)
	: [])
events.get('/api/playerevents/v1/clubs', (req, res) => res.json(clubEvents(idsFrom(req.query.id))))
events.get('/api/playerevents/v1/club/:clubId(\\d+)', (req, res) => res.json({ ContinuationToken: '', Events: clubEvents([Number(req.params.clubId)]) }))

events.get('/api/playerevents/v1/room/:roomId(\\d+)', (req, res) =>
	res.json(db.prepare('SELECT * FROM events WHERE room_id = ? AND end_time >= ?').all(Number(req.params.roomId), eventTime(Date.now())).map(toEvent).sort(bySoonest).map(base)))

events.get('/api/playerevents/v1/searchlive', (_req, res) => {
	const at = eventTime(Date.now())
	res.json(db.prepare('SELECT * FROM events WHERE start_time <= ? AND end_time >= ?').all(at, at).map(toEvent).sort(bySoonest))
})

events.get('/api/playerevents/v1/search', (req, res) =>
	res.json(searchEvents(req.query.query, ...skipTake(req), String(req.query.sort ?? '').toLowerCase() === 'attendance' ? 'Attendance' : 'StartTime')))

events.get('/api/playerevents/v1/bulk', (req, res) => res.json(byIds(idsFrom(req.query.id)).map(base)))
events.post('/api/playerevents/v1/bulk', (req, res) => res.json(byIds(idsFrom(req.body?.Ids, req.body?.ids)).map(base)))

// ---- answering, inviting, reporting ----

// Going (0), interested (1) or can't go (2).
events.post('/api/playerevents/v1/respond', requireAccount, (req, res) => {
	const eventId = Number(req.body?.PlayerEventId)
	const type = Number(req.body?.Type)
	if (!Number.isInteger(eventId) || ![RESPONSE.Going, RESPONSE.Interested, RESPONSE.CantGo].includes(type)) return res.status(400).end()
	if (!getEvent(eventId)) return res.status(404).end()
	db.prepare(`INSERT INTO event_attendees (event_id, player_id, status, responded_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(event_id, player_id) DO UPDATE SET status = excluded.status, responded_at = excluded.responded_at`)
		.run(eventId, req.accountId, type, eventTime(Date.now()))
	recount(eventId)
	const event = getEvent(eventId)
	notifyPlayer(req.accountId, NOTIFY.ResponseChanged, { PlayerEvent: notification(event), PlayerEventResponse: toResponse(responseOf(eventId, req.accountId)) })
	res.json(result(event))
})

events.post('/api/playerevents/v1/report', requireAccount, (req, res) => {
	const eventId = Number(req.body?.PlayerEventId)
	if (!Number.isInteger(eventId)) return res.status(400).json({ success: false, error: 'PlayerEventId is required' })
	const event = getEvent(eventId)
	if (!event) return res.status(404).json({ success: false, error: 'No such event' })
	const category = Number(req.body?.ReportCategory)
	db.prepare('INSERT INTO reports (reporter_id, reported_id, event_id, room_id, category, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(req.accountId, event.CreatorPlayerId, eventId, event.RoomId > 0 ? event.RoomId : null, Number.isInteger(category) ? category : 0,
			typeof req.body?.Details === 'string' ? req.body.Details : null, now())
	res.json({ success: true, error: '' })
})

// The creator, or anyone already invited or answering, can invite more people. Each new invitee gets an
// inbox message and a "pending" response.
events.post('/api/playerevents/v1/bulkInvite', requireAccount, (req, res) => {
	const eventId = Number(req.body?.PlayerEventId)
	if (!Number.isInteger(eventId) || !Array.isArray(req.body?.InvitedPlayerIds)) return res.status(400).end()
	const event = getEvent(eventId)
	if (!event) return res.status(404).end()
	if (event.CreatorPlayerId !== req.accountId && !responseOf(eventId, req.accountId)) return res.status(403).end()
	const invited = [...new Set(req.body.InvitedPlayerIds.map(Number).filter((v) => Number.isInteger(v) && v !== req.accountId))]
	const insert = db.prepare('INSERT INTO event_attendees (event_id, player_id, status, responded_at) VALUES (?, ?, ?, ?) ON CONFLICT(event_id, player_id) DO NOTHING')
	for (const playerId of invited) {
		if (insert.run(eventId, playerId, RESPONSE.Pending, eventTime(Date.now())).changes > 0) {
			sendMessage(req.accountId, playerId, EVENT_INVITATION, String(eventId), null, eventId)
		}
	}
	recount(eventId)
	res.json(result(getEvent(eventId)))
})

// ---- making and changing events ----

events.post('/api/playerevents/v2', requireAccount, (req, res) => {
	const input = parseEventBody(req.body)
	if (rejection(input) !== null) return res.status(400).end()
	const event = createEvent(req.accountId, input)
	notifyPlayer(req.accountId, NOTIFY.Created, notification(event, tagsOf(event.PlayerEventId)))
	res.json(result(event))
})

/** The event, if the caller made it; otherwise answers for it and returns null. */
function ownEvent(req, res) {
	const event = getEvent(Number(req.params.eventId))
	if (!event) {
		res.status(404).end()
		return null
	}
	if (event.CreatorPlayerId !== req.accountId) {
		res.status(403).end()
		return null
	}
	return event
}

events.all('/api/playerevents/v2/delete/:eventId(\\d+)', requireAccount, (req, res) => {
	const event = ownEvent(req, res)
	if (!event) return
	const going = goingIds(event.PlayerEventId)
	db.prepare('DELETE FROM events WHERE id = ?').run(event.PlayerEventId)
	for (const id of going) notifyPlayer(id, NOTIFY.Deleted, { PlayerEventId: event.PlayerEventId })
	res.json({ PlayerEvent: null, Result: 0, TagModifyResult: null })
})

events.get('/api/playerevents/v2/:eventId(\\d+)', (req, res) => {
	const event = getEvent(Number(req.params.eventId))
	if (!event) return res.status(404).end()
	res.json(result(event))
})

events.post('/api/playerevents/v2/:eventId(\\d+)', requireAccount, (req, res) => {
	const existing = ownEvent(req, res)
	if (!existing) return
	const input = parseEventBody(req.body)
	if (rejection(input, existing) !== null) return res.status(400).end()
	const updated = updateEvent(existing.PlayerEventId, input)
	pushUpdated(updated)
	res.json(result(updated))
})

// Start or stop broadcasting an event from a room instance (the stage in a multi-instance event). JSON
// body BroadcastRoomInstanceRequest: the event's id and the instance, or null to stop. Everyone
// following the event is told, so their instances pick up the broadcast.
events.all('/api/playerevents/v1/broadcast', requireAccount, (req, res) => {
	const b = req.body && typeof req.body === 'object' ? req.body : {}
	const pick = (...names) => { for (const n of names) if (b[n] !== undefined) return b[n]; return undefined }
	const eventId = Number(pick('PlayerEventId', 'EventId', 'playerEventId', 'eventId'))
	const instance = pick('BroadcastingRoomInstanceId', 'BroadcastRoomInstanceId', 'RoomInstanceId', 'broadcastingRoomInstanceId', 'roomInstanceId')
	const event = Number.isSafeInteger(eventId) ? getEvent(eventId) : null
	if (!event) return res.status(404).end()
	if (instance === null || instance === undefined) broadcasting.delete(eventId)
	else if (Number.isSafeInteger(Number(instance))) broadcasting.set(eventId, Number(instance))
	else return res.status(400).end()
	pushUpdated(event)
	res.json(result(event))
})

/** The single-field edits: each reads its own field and returns the input, or null if it won't do. */
function editField(read) {
	return (req, res) => {
		const existing = ownEvent(req, res)
		if (!existing) return
		const input = read(req, existing)
		if (input === null) return res.status(400).end()
		const updated = updateEvent(existing.PlayerEventId, input)
		pushUpdated(updated)
		res.json(result(updated))
	}
}

events.put('/api/playerevents/v2/:eventId(\\d+)/time', requireAccount, editField((req, existing) => {
	const rawStart = field(req, 'startTime')
	const rawEnd = field(req, 'endTime')
	const startTime = parseTime(rawStart || undefined)
	const endTime = parseTime(rawEnd || undefined)
	if ((rawStart && startTime === undefined) || (rawEnd && endTime === undefined)) return null
	const input = { startTime, endTime }
	return rejection(input, existing) === null ? input : null
}))

events.put('/api/playerevents/v2/:eventId(\\d+)/accessibility', requireAccount, editField((req) => {
	const raw = field(req, 'accessibility').trim()
	const named = Object.entries(ACCESSIBILITY).find(([name]) => name.toLowerCase() === raw.toLowerCase())
	if (named) return { accessibility: named[1] }
	const n = /^\d+$/.test(raw) ? Number(raw) : NaN
	return Object.values(ACCESSIBILITY).includes(n) ? { accessibility: n } : null
}))

events.put('/api/playerevents/v2/:eventId(\\d+)/tags', requireAccount, editField((req) => {
	const tags = parseTags(req.body)
	return tags === undefined ? null : { tags }
}))

events.put('/api/playerevents/v2/:eventId(\\d+)/description', requireAccount, editField((req) => {
	const description = field(req, 'description')
	return rejection({ description }) === null ? { description } : null
}))

events.put('/api/playerevents/v2/:eventId(\\d+)/name', requireAccount, editField((req) => {
	const name = field(req, 'name').trim()
	return name && rejection({ name }) === null ? { name } : null
}))

// ---- one event ----

events.get('/api/playerevents/v1/:eventId(\\d+)/responses', (req, res) =>
	res.json(db.prepare('SELECT * FROM event_attendees WHERE event_id = ? ORDER BY responded_at, player_id').all(Number(req.params.eventId)).map(toResponse)))

events.get('/api/playerevents/v1/:eventId(\\d+)', optionalAccount, (req, res) => {
	const event = getEvent(Number(req.params.eventId))
	if (!event) return res.status(404).end()
	if (!/^(true|1)$/i.test(String(req.query.includeDetails ?? ''))) return res.json(event)
	res.json({ ...event, tags: tagsOf(event.PlayerEventId) })
})

export { getEvent, responseOf }
