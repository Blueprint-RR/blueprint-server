// The Clubs service: making and running clubs, membership (open, ask to join, invite only, bans),
// search, announcements, the gallery, the clubhouse room, each player's home club, and creator
// subscriptions. Ported from RecFlare's clubs worker and clubs-db (MIT, djdevin).
//
// A creator's subscribers are the members of their subscription club (club_type 1): one per account,
// made the first time anyone asks about it. Most writes answer { error, success, value }, and the ones
// the client redraws a club screen from carry the club's full details as the value.
import { Router } from 'express'
import { accountData, getAccount, mergeAccountData } from '../accounts.js'
import { db, now } from '../db.js'
import { say } from '../log.js'
import { field, optionalAccount, requireAccount } from './common.js'

export const clubs = Router()

export const MEMBERSHIP = { Banned: -1, None: 0, PendingRequested: 1, PendingInvited: 2, PendingDenied: 3, Member: 10, Moderator: 20, Coowner: 30, Creator: 100 }
const VISIBILITY = { Private: 0, Public: 1 }
const JOINABILITY = { Open: 0, InviteOnly: 1, AskToJoin: 2 }
const SUBSCRIPTION_CLUB = 1
const MAX_NAME = 40
const MAX_DESCRIPTION = 512
const MAX_ADDITIONAL_IMAGES = 3
const MAX_CLUBS_PER_ACCOUNT = 10
const NAME_PUNCTUATION = new Set(" .,'!?-_&()#@:+")
const CATEGORIES = ['Social', 'Creative', 'Competitive', 'Casual', 'Entertainment']

// ---- storage ----

function toClub(r) {
	return {
		ClubId: r.id, Name: r.name, Description: r.description, Category: r.category, Visibility: r.visibility, Joinability: r.joinability,
		AllowJuniors: r.allow_juniors === 1, MainImageName: r.main_image_name, ClubType: r.club_type, ClubhouseRoomId: r.clubhouse_room_id,
		CreatorAccountId: r.creator_id, IsRRO: r.is_rro === 1, MinLevel: r.min_level, State: r.state, MemberCount: r.member_count,
	}
}

const row = (id) => db.prepare('SELECT * FROM clubs WHERE id = ?').get(id) ?? null
export const getClub = (id) => {
	const r = row(id)
	return r ? toClub(r) : null
}

export const membershipOf = (clubId, accountId) =>
	db.prepare('SELECT membership_type FROM club_members WHERE club_id = ? AND account_id = ?').get(clubId, accountId)?.membership_type ?? MEMBERSHIP.None

export const isClubMember = (clubId, accountId) => membershipOf(clubId, accountId) >= MEMBERSHIP.Member

function setMembership(clubId, accountId, type) {
	db.prepare(`INSERT INTO club_members (club_id, account_id, membership_type, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(club_id, account_id) DO UPDATE SET membership_type = excluded.membership_type`).run(clubId, accountId, type, now())
}

function recount(clubId) {
	const n = db.prepare('SELECT COUNT(*) AS n FROM club_members WHERE club_id = ? AND membership_type >= ?').get(clubId, MEMBERSHIP.Member).n
	db.prepare('UPDATE clubs SET member_count = ? WHERE id = ?').run(n, clubId)
}

function createClub(creatorId, input) {
	const id = Number(db.prepare(`INSERT INTO clubs (name, description, category, visibility, joinability, allow_juniors, main_image_name, club_type,
		clubhouse_room_id, creator_id, min_level, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
		input.name, input.description ?? '', input.category ?? '', input.visibility ?? VISIBILITY.Public, input.joinability ?? JOINABILITY.Open,
		input.allowJuniors === false ? 0 : 1, input.mainImageName || 'DefaultImgPurple', input.clubType ?? 0, input.clubhouseRoomId ?? null,
		creatorId, input.minLevel ?? 0, now(),
	).lastInsertRowid)
	setMembership(id, creatorId, MEMBERSHIP.Creator)
	recount(id)
	return getClub(id)
}

function updateClub(id, patch) {
	const r = row(id)
	if (!r) return null
	const pick = (value, current) => (value === undefined ? current : value)
	const tags = patch.customTags === undefined ? r.custom_tags : JSON.stringify(dedupe(patch.customTags))
	db.prepare(`UPDATE clubs SET name = ?, description = ?, category = ?, visibility = ?, joinability = ?, allow_juniors = ?, main_image_name = ?,
		min_level = ?, custom_tags = ?, clubhouse_room_id = ? WHERE id = ?`).run(
		pick(patch.name, r.name), pick(patch.description, r.description), pick(patch.category, r.category), pick(patch.visibility, r.visibility),
		pick(patch.joinability, r.joinability), patch.allowJuniors === undefined ? r.allow_juniors : patch.allowJuniors ? 1 : 0,
		pick(patch.mainImageName, r.main_image_name), pick(patch.minLevel, r.min_level), tags, pick(patch.clubhouseRoomId, r.clubhouse_room_id), id,
	)
	return getClub(id)
}

function dedupe(tags) {
	const seen = new Set()
	const out = []
	for (const raw of tags) {
		const tag = raw.trim()
		if (!tag || seen.has(tag.toLowerCase())) continue
		seen.add(tag.toLowerCase())
		out.push(tag)
	}
	return out
}

function permission(clubId, type, granted = {}) {
	return { ClubId: clubId, Type: type, ApproveMember: false, BanUnban: false, CreateEvent: false, EditDetails: false, EditPermissionSettings: false, PostAnnouncement: false, ...granted }
}

/** A gallery image's record, or a stand-in if the image isn't one we know about. */
function savedImage(name) {
	const r = db.prepare('SELECT * FROM images WHERE name = ?').get(name)
	if (!r) {
		return { Id: 0, Type: 1, Accessibility: 1, AccessibilityLocked: false, ImageName: name, Description: null, PlayerId: 0, TaggedPlayerIds: [], RoomId: null, PlayerEventId: null, CreatedAt: new Date(0).toISOString(), CheerCount: 0, CommentCount: 0 }
	}
	return {
		Id: r.id, Type: r.type, Accessibility: r.accessibility, AccessibilityLocked: r.accessibility_locked === 1, ImageName: r.name, Description: r.description,
		PlayerId: r.player_id, TaggedPlayerIds: JSON.parse(r.tagged_player_ids), RoomId: r.room_id, PlayerEventId: r.player_event_id, CreatedAt: r.created_at,
		CheerCount: r.cheer_count, CommentCount: r.comment_count,
	}
}

/** Everything a club screen draws: the club, its gallery, tags, what each rank may do, and the caller's rank. */
function details(club, accountId) {
	const r = row(club.ClubId)
	const all = { ApproveMember: true, BanUnban: true, CreateEvent: true, EditDetails: true, EditPermissionSettings: true, PostAnnouncement: true }
	return {
		AdditionalImages: JSON.parse(r.additional_images).map(savedImage),
		Club: club,
		ClubId: club.ClubId,
		CoownerPermissions: permission(club.ClubId, MEMBERSHIP.Coowner, all),
		CustomTags: JSON.parse(r.custom_tags),
		MemberPermissions: permission(club.ClubId, MEMBERSHIP.Member),
		ModeratorPermissions: permission(club.ClubId, MEMBERSHIP.Moderator, { ApproveMember: true, BanUnban: true }),
		MyMembershipType: accountId == null ? 0 : membershipOf(club.ClubId, accountId),
	}
}

const ok = (value) => ({ error: '', success: true, value })
const refuse = (res, status, error) => res.status(status).json({ error, success: false, value: null })

/** A club name may use letters, digits and a little punctuation. */
const validName = (name) => [...name.normalize('NFC')].every((ch) => /\p{Script=Latin}|\p{Nd}/u.test(ch) || NAME_PUNCTUATION.has(ch))

function parseVisibility(value) {
	const v = String(value ?? '').trim().toLowerCase()
	return v === 'private' || v === '0' ? VISIBILITY.Private : v === 'public' || v === '1' ? VISIBILITY.Public : undefined
}

function parseJoinability(value) {
	const v = String(value ?? '').trim().toLowerCase().replace(/_/g, '')
	if (v === 'open' || v === '0') return JOINABILITY.Open
	if (v === 'inviteonly' || v === '1') return JOINABILITY.InviteOnly
	if (v === 'asktojoin' || v === 'requesttojoin' || v === '2') return JOINABILITY.AskToJoin
	return undefined
}

function parseBool(value) {
	const v = String(value ?? '').trim().toLowerCase()
	return ['true', '1', 'yes'].includes(v) ? true : ['false', '0', 'no'].includes(v) ? false : undefined
}

/** A form field by name in any case; arrays give their first value. */
function formField(req, name) {
	const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}
	const key = Object.keys(body).find((k) => k.toLowerCase() === name.toLowerCase())
	if (key !== undefined) return Array.isArray(body[key]) ? String(body[key][0]) : String(body[key])
	const query = Object.keys(req.query ?? {}).find((k) => k.toLowerCase() === name.toLowerCase())
	return query === undefined ? undefined : String(req.query[query])
}

function formList(req, name) {
	const body = req.body && typeof req.body === 'object' ? req.body : {}
	const key = Object.keys(body).find((k) => k.toLowerCase() === name.toLowerCase())
	if (key === undefined) return undefined
	return [body[key]].flat().filter((v) => typeof v === 'string')
}

const int = (v) => {
	const n = v === undefined ? NaN : Number.parseInt(v, 10)
	return Number.isNaN(n) ? undefined : n
}

/** Name and description rules shared by create and modify; the reason as text, or null. */
function nameProblem(name) {
	if (!validName(name)) return 'Club names can only use letters, numbers, and basic punctuation.'
	if ([...name].length > MAX_NAME) return `Club names can be at most ${MAX_NAME} characters.`
	return null
}
const descriptionProblem = (description) => ([...description].length > MAX_DESCRIPTION ? `Club descriptions can be at most ${MAX_DESCRIPTION} characters.` : null)

/** The club, if the caller is at least `rank` in it; otherwise answers for it and returns null. */
function clubFor(req, res, rank) {
	const club = getClub(Number(req.params.clubId))
	if (!club) {
		res.status(404).end()
		return null
	}
	if (membershipOf(club.ClubId, req.accountId) < rank) {
		refuse(res, 403, 'Insufficient permissions.')
		return null
	}
	return club
}

// ---- subscriptions: a creator's subscribers ----

const subscriptionClubOf = (accountId) => {
	const r = db.prepare('SELECT * FROM clubs WHERE creator_id = ? AND club_type = ? ORDER BY created_at LIMIT 1').get(accountId, SUBSCRIPTION_CLUB)
	return r ? toClub(r) : null
}

function getOrCreateSubscriptionClub(accountId) {
	const existing = subscriptionClubOf(accountId)
	if (existing) return existing
	const account = getAccount(accountId)
	if (!account) return null
	return createClub(accountId, { name: account.username, clubType: SUBSCRIPTION_CLUB, visibility: VISIBILITY.Private, joinability: JOINABILITY.Open })
}

/** Members of a subscription club, not counting the creator. */
const realSubscriberCount = (club) =>
	db.prepare('SELECT COUNT(*) AS n FROM club_members WHERE club_id = ? AND membership_type >= ? AND account_id != ?').get(club.ClubId, MEMBERSHIP.Member, club.CreatorAccountId).n

/**
 * A creator's subscriber count as players see it. The panel can give a creator extra subscribers
 * (fakeSubscribers in account data); real ones are added on top, so subscribing still moves the number.
 * (They used to replace the real count, so subscribing to Coach looked like it did nothing.)
 */
const fakeSubscribersOf = (accountId) => {
	const fake = accountData(getAccount(accountId) ?? {}).fakeSubscribers
	return Number.isSafeInteger(fake) && fake >= 0 ? fake : 0
}
const subscriberCount = (club) => fakeSubscribersOf(club.CreatorAccountId) + realSubscriberCount(club)

/** For the reputation and the panel: the count players see, and the real one. */
export function subscriberCounts(accountId) {
	const club = subscriptionClubOf(accountId)
	const real = club ? realSubscriberCount(club) : 0
	return { shown: fakeSubscribersOf(accountId) + real, real }
}

/** How many creators this player is subscribed to (their own subscription club not counted). */
export const subscribedCount = (accountId) =>
	db.prepare('SELECT COUNT(*) AS n FROM club_members m JOIN clubs c ON c.id = m.club_id WHERE m.account_id = ? AND m.membership_type >= ? AND c.club_type = ? AND c.creator_id != ?')
		.get(accountId, MEMBERSHIP.Member, SUBSCRIPTION_CLUB, accountId).n

// ---- routes ----

clubs.get('/', (_req, res) => res.json({ service: 'clubs', status: 'ok' }))

// The home club: the one whose clubhouse the player's "go home" button takes them to. 404 means none.
clubs.get('/club/home/me', requireAccount, (req, res) => {
	const id = accountData(getAccount(req.accountId) ?? {}).homeClubId
	const club = id == null ? null : getClub(id)
	if (!club || club.ClubhouseRoomId == null) return res.status(404).end()
	res.json(club)
})

clubs.put('/club/home/me', requireAccount, (req, res) => {
	const clubId = int(formField(req, 'clubId'))
	if (!clubId) return refuse(res, 400, 'Invalid clubId.')
	const club = getClub(clubId)
	if (!club) return res.status(404).end()
	if (!isClubMember(clubId, req.accountId)) return refuse(res, 403, 'You are not a member of that club.')
	mergeAccountData(req.accountId, { homeClubId: clubId })
	res.json(ok(club))
})

clubs.delete('/club/home/me', requireAccount, (req, res) => {
	mergeAccountData(req.accountId, { homeClubId: null })
	res.json(ok(null))
})

clubs.get('/subscription/mine/member', optionalAccount, (req, res) => {
	if (req.accountId == null) return res.json([])
	const rows = db.prepare(`SELECT c.* FROM club_members m JOIN clubs c ON c.id = m.club_id
		WHERE m.account_id = ? AND m.membership_type >= ? AND c.club_type = ? ORDER BY c.created_at, c.id`).all(req.accountId, MEMBERSHIP.Member, SUBSCRIPTION_CLUB)
	res.json(rows.map(toClub).map((club) => ({ AccountId: club.CreatorAccountId, ClubId: club.ClubId, SubscriberCount: subscriberCount(club) })))
})

clubs.get('/subscription/details/:id', (req, res) => {
	if (!/^\d+$/.test(req.params.id)) return res.json({}) // a named subscription (rrplus)
	const accountId = Number(req.params.id)
	const club = getOrCreateSubscriptionClub(accountId)
	res.json({ accountId, clubId: club?.ClubId ?? 0, subscriberCount: club ? subscriberCount(club) : 0 })
})

clubs.post('/subscription/:accountId(\\d+)', requireAccount, (req, res) => {
	const club = getOrCreateSubscriptionClub(Number(req.params.accountId))
	if (!club) return res.status(404).end()
	const fail = (error) => res.status(400).json({ value: null, success: false, errorId: null, error })
	if (club.CreatorAccountId === req.accountId) return fail('You cannot subscribe to yourself.')
	const current = membershipOf(club.ClubId, req.accountId)
	if (current === MEMBERSHIP.Banned) return fail('You cannot subscribe to this creator.')
	if (current < MEMBERSHIP.Member) {
		setMembership(club.ClubId, req.accountId, MEMBERSHIP.Member)
		recount(club.ClubId)
	}
	say('subscribe', `account ${req.accountId} subscribed to account ${club.CreatorAccountId} (club ${club.ClubId})`)
	// the real service answers the subscription club's id (a captured reply: value 5396821, the clubId its
	// details report); this answered a membership row id, which the game then unsubscribed with
	res.json({ value: club.ClubId, success: true, errorId: null, error: null })
})

/** The subscription club the caller is in that an id names: the creator's account id, or the club's own id. */
function subscribedClubFor(accountId, id) {
	const mine = db.prepare(`SELECT c.* FROM club_members m JOIN clubs c ON c.id = m.club_id
		WHERE m.account_id = ? AND m.membership_type >= ? AND c.club_type = ? AND c.creator_id != ?`).all(accountId, MEMBERSHIP.Member, SUBSCRIPTION_CLUB, accountId).map(toClub)
	return mine.find((c) => c.CreatorAccountId === id) ?? mine.find((c) => c.ClubId === id) ?? null
}

// Unsubscribing: DELETE subscription/{id}, or subscription/v1/cancel naming it. The id is the creator's account id
// or their subscription club's id (what subscribing answers). Saying "unsubscribed" while nothing changed made the
// game show it and keep the subscription, so an id that matches none of the caller's subscriptions is refused.
function unsubscribe(req, res, id) {
	const club = Number.isSafeInteger(id) ? subscribedClubFor(req.accountId, id) : null
	if (!club) {
		// already not subscribed to a creator that exists (the game may ask twice): that's still done
		const known = Number.isSafeInteger(id) && (!!subscriptionClubOf(id) || !!db.prepare('SELECT 1 FROM clubs WHERE id = ? AND club_type = ?').get(id, SUBSCRIPTION_CLUB))
		say('subscribe', `account ${req.accountId} asked to unsubscribe from ${id}, which matches none of their subscriptions (${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})})`)
		return res.json(known ? { value: null, success: true, errorId: null, error: null } : { value: null, success: false, errorId: null, error: "You aren't subscribed to that creator." })
	}
	db.prepare('DELETE FROM club_members WHERE club_id = ? AND account_id = ? AND membership_type <> ?').run(club.ClubId, req.accountId, MEMBERSHIP.Banned)
	recount(club.ClubId)
	say('subscribe', `account ${req.accountId} unsubscribed from account ${club.CreatorAccountId} (club ${club.ClubId})`)
	res.json({ value: null, success: true, errorId: null, error: null })
}

// Who the caller follows (creators' account ids), and who follows the caller: bare id lists, as the real service.
clubs.get('/subscription/my/subscriptions', requireAccount, (req, res) => {
	res.json(db.prepare(`SELECT c.creator_id FROM club_members m JOIN clubs c ON c.id = m.club_id
		WHERE m.account_id = ? AND m.membership_type >= ? AND c.club_type = ? AND c.creator_id != ? ORDER BY m.created_at`)
		.all(req.accountId, MEMBERSHIP.Member, SUBSCRIPTION_CLUB, req.accountId).map((r) => r.creator_id))
})
clubs.get('/subscription/my/subscribers', requireAccount, (req, res) => {
	const club = subscriptionClubOf(req.accountId)
	res.json(club ? db.prepare('SELECT account_id FROM club_members WHERE club_id = ? AND membership_type >= ? AND account_id != ? ORDER BY created_at')
		.all(club.ClubId, MEMBERSHIP.Member, req.accountId).map((r) => r.account_id) : [])
})
clubs.delete('/subscription/:accountId(\\d+)', requireAccount, (req, res) => unsubscribe(req, res, Number(req.params.accountId)))
clubs.all('/subscription/v1/cancel', requireAccount, (req, res) =>
	unsubscribe(req, res, int(formField(req, 'accountId') || formField(req, 'AccountId') || formField(req, 'creatorAccountId') || String(req.query.accountId ?? ''))))

// The creators gaining the most subscribers today. Nothing tracks that per day here.
clubs.get('/subscription/top/creators/today', (_req, res) => res.json([]))
// The most-subscribed creators, as { clubId, accountId, subscriberCount }, and how many there are.
const topCreators = () => db.prepare('SELECT * FROM clubs WHERE club_type = ?').all(SUBSCRIPTION_CLUB).map(toClub)
	.map((club) => ({ clubId: club.ClubId, accountId: club.CreatorAccountId, subscriberCount: subscriberCount(club) }))
	.filter((c) => c.subscriberCount > 0).sort((a, b) => b.subscriberCount - a.subscriberCount)
clubs.get('/subscription/top/creators', (_req, res) => res.json(topCreators().slice(0, 50)))
clubs.get('/subscription/top/creators/count', (_req, res) => res.json(Math.min(topCreators().length, 50)))

clubs.get('/subscription/subscriberCount/:accountId(\\d+)', (req, res) => {
	res.json(subscriberCounts(Number(req.params.accountId)).shown)
})

// ---- announcements ----

clubs.get(['/announcements/v2/mine/unread', '/announcements/v2/subscription/mine/unread'], (_req, res) => res.json([]))

clubs.get('/announcements/club/:clubId(\\d+)', (req, res) => {
	const clubId = Number(req.params.clubId)
	const list = db.prepare('SELECT * FROM club_announcements WHERE club_id = ? ORDER BY created_at DESC, id DESC').all(clubId).map((r) => ({
		AnnouncementId: r.id, ClubId: r.club_id, AccountId: r.account_id, Title: r.title, Body: r.body, ImageName: r.image_name, Meta: r.meta, CreatedAt: r.created_at,
	}))
	res.json(ok({ Announcements: list, ClubId: clubId, LastAnnouncementId: list[0]?.AnnouncementId ?? null, LastReadAnnouncementId: 0 }))
})

clubs.post('/announcements/club/:clubId(\\d+)', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	const id = Number(db.prepare('INSERT INTO club_announcements (club_id, account_id, title, body, image_name, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(club.ClubId, req.accountId, formField(req, 'title') ?? '', formField(req, 'body') ?? '', formField(req, 'imageName') ?? '', formField(req, 'meta') ?? '', now()).lastInsertRowid)
	res.json(ok(id))
})

// ---- lists and search (subscription clubs never show here) ----

const memberClubs = (accountId, publicOnly = false) =>
	db.prepare(`SELECT c.* FROM club_members m JOIN clubs c ON c.id = m.club_id
		WHERE m.account_id = ? AND m.membership_type >= ? AND c.club_type != ? ${publicOnly ? 'AND c.visibility = 1' : ''} ORDER BY c.created_at`)
		.all(accountId, MEMBERSHIP.Member, SUBSCRIPTION_CLUB).map(toClub)

clubs.get('/club/mine/member', optionalAccount, (req, res) => res.json(req.accountId == null ? [] : memberClubs(req.accountId)))
clubs.get('/club/mine/created', optionalAccount, (req, res) =>
	res.json(req.accountId == null ? [] : db.prepare('SELECT * FROM clubs WHERE creator_id = ? AND club_type != ? ORDER BY created_at').all(req.accountId, SUBSCRIPTION_CLUB).map(toClub)))
clubs.get('/account/:accountId(\\d+)/clubs', (req, res) => res.json(memberClubs(Number(req.params.accountId), true)))

// Public clubs by category and words. sort 1 newest, 2 by name, otherwise biggest first.
clubs.get('/club/search', (req, res) => {
	const count = Number.parseInt(String(req.query.count ?? ''), 10)
	const take = Number.isNaN(count) || count <= 0 || count > 100 ? 30 : count
	const term = String(req.query.query ?? '').trim().toLowerCase()
	const category = String(req.query.category ?? '').trim().toLowerCase()
	const sort = String(req.query.sort ?? '')
	const list = db.prepare('SELECT * FROM clubs WHERE visibility = 1 AND club_type != ?').all(SUBSCRIPTION_CLUB)
		.filter((r) => (!category || r.category.toLowerCase() === category) && (!term || r.name.toLowerCase().includes(term) || r.description.toLowerCase().includes(term)))
		.sort((a, b) => (sort === '1' ? b.created_at.localeCompare(a.created_at) : sort === '2' ? a.name.localeCompare(b.name) : b.member_count - a.member_count || b.created_at.localeCompare(a.created_at)))
	res.json({ Clubs: list.slice(0, take).map(toClub), ContinuationToken: null, TotalClubs: list.length })
})

clubs.get('/club/categoryTags', (_req, res) => res.json(CATEGORIES))

// ---- making and changing a club ----

clubs.post('/club/create', requireAccount, (req, res) => {
	const name = (formField(req, 'name') ?? '').trim()
	const description = formField(req, 'description') ?? ''
	if (!name) return refuse(res, 400, 'You must enter a name for your club.')
	const problem = nameProblem(name) ?? descriptionProblem(description)
	if (problem) return refuse(res, 400, problem)
	const made = db.prepare('SELECT COUNT(*) AS n FROM clubs WHERE creator_id = ? AND club_type != ?').get(req.accountId, SUBSCRIPTION_CLUB).n
	if (made >= MAX_CLUBS_PER_ACCOUNT) return refuse(res, 400, `You can only have ${MAX_CLUBS_PER_ACCOUNT} clubs.`)
	const club = createClub(req.accountId, {
		name, description, category: (formField(req, 'category') ?? '').trim() || 'Social', visibility: parseVisibility(formField(req, 'visibility')),
		joinability: parseJoinability(formField(req, 'joinability')), allowJuniors: parseBool(formField(req, 'allowJuniors')),
		mainImageName: formField(req, 'mainImageName'), minLevel: int(formField(req, 'minLevel')),
	})
	res.json(ok(details(club, req.accountId)))
})

clubs.put(['/club/:clubId(\\d+)/modifydetails', '/club/:clubId(\\d+)/modify'], requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	const name = (formField(req, 'name') ?? '').trim() || undefined
	const description = formField(req, 'description') || undefined
	const problem = (name && nameProblem(name)) ?? (description && descriptionProblem(description))
	if (problem) return refuse(res, 400, problem)
	const updated = updateClub(club.ClubId, {
		name, description, category: (formField(req, 'category') ?? '').trim() || undefined, visibility: parseVisibility(formField(req, 'visibility')),
		joinability: parseJoinability(formField(req, 'joinability')), allowJuniors: parseBool(formField(req, 'allowJuniors')),
		mainImageName: formField(req, 'mainImageName') || undefined, minLevel: int(formField(req, 'minLevel')), customTags: formList(req, 'customTags'),
	})
	res.json(ok(details(updated, req.accountId)))
})

clubs.get('/club/:clubId(\\d+)/details', optionalAccount, (req, res) => {
	const club = getClub(Number(req.params.clubId))
	if (!club) return res.status(404).end()
	res.json(details(club, req.accountId))
})

clubs.get('/club/:clubId(\\d+)/hasDisabledClubChat', (_req, res) => res.json(false))

// Members, optionally of one rank. sortBy 1 by account, 2 by join date, otherwise rank then join date.
clubs.get('/club/:clubId(\\d+)/members', (req, res) => {
	const type = int(req.query.membershipType)
	const order = req.query.sortBy === '1' ? 'account_id ASC' : req.query.sortBy === '2' ? 'created_at ASC' : 'membership_type DESC, created_at ASC'
	const rows = db.prepare(`SELECT * FROM club_members WHERE club_id = ? ${type === undefined ? '' : 'AND membership_type = ?'} ORDER BY ${order}`)
		.all(...(type === undefined ? [Number(req.params.clubId)] : [Number(req.params.clubId), type]))
	res.json(ok(rows.map((r) => ({ ClubMemberId: r.id, ClubId: r.club_id, AccountId: r.account_id, MembershipType: r.membership_type, CreatedAt: r.created_at }))))
})

clubs.put('/club/:clubId(\\d+)/minlevel', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	const minLevel = int(formField(req, 'minLevel'))
	if (minLevel === undefined || minLevel < 0) return refuse(res, 400, 'Invalid minLevel.')
	res.json(ok(details(updateClub(club.ClubId, { minLevel }), req.accountId)))
})

// The clubhouse room (DELETE clears it).
clubs.all('/club/:clubId(\\d+)/clubhouse', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	let roomId = null
	if (req.method !== 'DELETE') {
		const raw = (formField(req, 'roomId') ?? '').trim()
		if (raw && int(raw) === undefined) return refuse(res, 400, 'Invalid roomId.')
		roomId = raw ? int(raw) : null
	}
	res.json(ok(details(updateClub(club.ClubId, { clubhouseRoomId: roomId }), req.accountId)))
})

clubs.get('/club/:clubId(\\d+)/mainimage', optionalAccount, (req, res) => {
	const club = getClub(Number(req.params.clubId))
	if (!club) return res.status(404).end()
	res.json(ok(details(club, req.accountId)))
})

clubs.put('/club/:clubId(\\d+)/mainimage', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	const imageName = (formField(req, 'imageName') ?? '').trim()
	if (!imageName) return refuse(res, 400, 'imageName is required.')
	res.json(ok(details(updateClub(club.ClubId, { mainImageName: imageName }), req.accountId)))
})

// The gallery's three slots: PUT sets one (or adds at the end), DELETE removes one.
clubs.all('/club/:clubId(\\d+)/additionalimage/:index(\\d+)', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	const index = Number(req.params.index)
	if (index >= MAX_ADDITIONAL_IMAGES) return refuse(res, 400, `A club has ${MAX_ADDITIONAL_IMAGES} additional image slots (0-based).`)
	const imageName = req.method === 'DELETE' ? '' : (formField(req, 'imageName') ?? '').trim()
	const images = JSON.parse(row(club.ClubId).additional_images)
	if (!imageName) {
		if (index < images.length) images.splice(index, 1)
	} else if (index < images.length) {
		images[index] = imageName
	} else if (images.length < MAX_ADDITIONAL_IMAGES) {
		images.push(imageName)
	}
	db.prepare('UPDATE clubs SET additional_images = ? WHERE id = ?').run(JSON.stringify(images), club.ClubId)
	res.json(ok(details(getClub(club.ClubId), req.accountId)))
})

clubs.get('/club/:clubId(\\d+)', (req, res) => {
	const club = getClub(Number(req.params.clubId))
	if (!club) return res.status(404).end()
	res.json(club)
})

// Only the creator can delete a club. It goes from everyone's home club too.
clubs.delete('/club/:clubId(\\d+)', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Creator)
	if (!club) return
	for (const r of db.prepare("SELECT id FROM accounts WHERE json_extract(data, '$.homeClubId') = ?").all(club.ClubId)) mergeAccountData(r.id, { homeClubId: null })
	db.prepare('DELETE FROM clubs WHERE id = ?').run(club.ClubId)
	res.json(ok(null))
})

// ---- membership ----

/** Asking to join: an open club lets you straight in, ask-to-join leaves you pending, invite-only refuses. */
clubs.put('/club/:clubId(\\d+)/members/requesttojoin', requireAccount, (req, res) => {
	const club = getClub(Number(req.params.clubId))
	if (!club) return res.status(404).end()
	const current = membershipOf(club.ClubId, req.accountId)
	if (current === MEMBERSHIP.Banned) return refuse(res, 403, 'You are banned from this club.')
	if (current < MEMBERSHIP.Member && current !== MEMBERSHIP.PendingRequested) {
		if (club.Joinability === JOINABILITY.InviteOnly) return refuse(res, 400, 'This club is invite only.')
		setMembership(club.ClubId, req.accountId, club.Joinability === JOINABILITY.Open ? MEMBERSHIP.Member : MEMBERSHIP.PendingRequested)
		recount(club.ClubId)
	}
	res.json(ok(details(getClub(club.ClubId), req.accountId)))
})

// Co-owners set someone's rank: making them a member, moderator or co-owner (approving a request does
// this too). The creator's rank can't be changed.
clubs.put('/club/:clubId(\\d+)/members/invite', requireAccount, (req, res) => {
	const club = clubFor(req, res, MEMBERSHIP.Coowner)
	if (!club) return
	const accountId = int(formField(req, 'accountId'))
	if (!accountId || accountId <= 0) return refuse(res, 400, 'Invalid accountId.')
	const rawType = (formField(req, 'membershipType') ?? '').trim()
	const type = rawType === '' ? MEMBERSHIP.Member : Number.parseInt(rawType, 10)
	if (![MEMBERSHIP.Member, MEMBERSHIP.Moderator, MEMBERSHIP.Coowner].includes(type)) return refuse(res, 400, 'Invalid membershipType.')
	if (accountId === club.CreatorAccountId) return refuse(res, 400, 'You can’t change the club’s creator.')
	setMembership(club.ClubId, accountId, type)
	recount(club.ClubId)
	res.json(ok(details(getClub(club.ClubId), req.accountId)))
})

/** Leaving; the creator can't (they delete the club instead), and a ban stays on record. */
function leave(req, res, answer) {
	const club = getClub(Number(req.params.clubId))
	if (!club) return res.status(404).end()
	if (membershipOf(club.ClubId, req.accountId) === MEMBERSHIP.Creator) return refuse(res, 403, 'You created this club — delete it instead of leaving.')
	db.prepare('DELETE FROM club_members WHERE club_id = ? AND account_id = ? AND membership_type <> ?').run(club.ClubId, req.accountId, MEMBERSHIP.Banned)
	recount(club.ClubId)
	res.json(answer(getClub(club.ClubId)))
}
clubs.post('/club/:clubId(\\d+)/members/leave', requireAccount, (req, res) => leave(req, res, (club) => ok(details(club, req.accountId))))
clubs.post('/club/:clubId(\\d+)/leave', requireAccount, (req, res) => leave(req, res, (club) => club))

clubs.post('/club/:clubId(\\d+)/join', requireAccount, (req, res) => {
	const club = getClub(Number(req.params.clubId))
	if (!club) return res.status(404).end()
	const current = membershipOf(club.ClubId, req.accountId)
	if (current !== MEMBERSHIP.Banned && current < MEMBERSHIP.Member) {
		setMembership(club.ClubId, req.accountId, club.Joinability === JOINABILITY.Open ? MEMBERSHIP.Member : MEMBERSHIP.PendingRequested)
		recount(club.ClubId)
	}
	res.json(getClub(club.ClubId))
})

/** Public clubs with a clubhouse, for the "most active clubhouses" list. */
export const publicClubhouses = () =>
	db.prepare('SELECT id, clubhouse_room_id FROM clubs WHERE visibility = 1 AND club_type != ? AND clubhouse_room_id IS NOT NULL').all(SUBSCRIPTION_CLUB)
