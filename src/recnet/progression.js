// Levels, XP and cheers. Ported from RecFlare's progression routes, reputation-db, progression-db and
// game rewards (MIT, djdevin).
//
// XP comes from game rewards (finishing a game or quest posts /api/gamerewards/v1/request): each
// claim pays GAME_REWARD_XP, once per reward type and activity an hour. Every level has its own XP
// cost; crossing one pays a level-up gift (a consumable or a piece of clothing of that level's
// rarity). The level and XP live on the account row, which the panel's player editor also sets.
import { Router } from 'express'
import { mayWear } from '../badges.js'
import { getAccount, onAccountChanged } from '../accounts.js'
import { staticJson } from '../config.js'
import { db, now } from '../db.js'
import { GAME_ROLES } from '../jwt.js'
import { say } from '../log.js'
import { presenceOf, playersIn } from '../presence.js'
import { field, idList, requireAccount } from './common.js'
import { connectedAccountIds, notifyPlayer, notifyPlayers } from './notify.js'
import { grantGiftDrop, storefront } from './store.js'
import { credit, ownedAvatarItems, ownedEquipment, pushGift } from './wallet.js'
import { subscribedCount, subscriberCounts } from './clubs.js'

export const progression = Router()

const NOTIFY = { MessageReceived: 2, LevelUpdate: 'PlayerProgressionLevelUpdate', ReputationUpdate: 'ReputationUpdate' }
const MESSAGE = { PlayerCheer: 50, PlayerCheerAnonymous: 51 }

// ---- levels ----

/** XP to leave each level, indexed by level. The game's own table; level 50 is the cap. */
const LEVEL_REQUIRED_XP = [
	0, 10, 10, 10, 20, 20, 20, 20, 20, 20, 20, 45, 45, 45, 45, 45, 45, 45, 45, 45, 45, 115, 115, 115,
	115, 115, 115, 115, 115, 115, 115, 360, 360, 360, 360, 360, 360, 360, 360, 360, 360, 1080, 1080,
	1080, 1080, 1080, 1080, 1080, 1080, 1080, 1080,
]
const MAX_LEVEL = LEVEL_REQUIRED_XP.length - 1
const CONSUMABLE = -1
/** What reaching each level pays: a consumable, or clothing of that rarity. */
const LEVEL_REWARDS = [
	0,
	CONSUMABLE, 10, CONSUMABLE, 10, CONSUMABLE, CONSUMABLE, CONSUMABLE, 10, CONSUMABLE, 10,
	10, 10, 10, 10, 10, 10, 10, 10, 10, 10,
	10, 20, 10, 20, 10, 20, 10, 20, 10, 20,
	30, 20, 20, 20, 30, 20, 20, 20, 20, 30,
	30, 30, 30, 30, 30, 30, 30, 30, 30, 50,
]

export function getProgression(accountId) {
	const account = getAccount(accountId)
	return { PlayerId: accountId, Level: account?.level ?? 1, XP: account?.xp ?? 0 }
}

/** Adds XP, levelling up as far as it reaches, and tells the player. Returns { progression, levelsReached }. */
export function addXp(accountId, xp) {
	const before = getProgression(accountId)
	if (!(xp > 0) || !getAccount(accountId)) return { progression: before, levelsReached: [] }
	let level = before.Level
	let remaining = before.XP + xp
	const reached = []
	while (level < MAX_LEVEL) {
		const cost = LEVEL_REQUIRED_XP[level] ?? 0
		if (cost <= 0 || remaining < cost) break
		remaining -= cost
		level += 1
		reached.push(level)
	}
	db.prepare('UPDATE accounts SET level = ?, xp = ? WHERE id = ?').run(level, remaining, accountId)
	const progression = { PlayerId: accountId, Level: level, XP: remaining }
	pushProgression(progression)
	for (const reached1 of reached) grantLevelUpGift(accountId, reached1)
	return { progression, levelsReached: reached }
}

// The panel's level and XP editor shows in game at once too.
onAccountChanged((id, fields) => {
	if ('level' in fields || 'xp' in fields) pushProgression(getProgression(id))
	// no longer a developer: the developer badge comes off
	if ('role' in fields) {
		const pinned = db.prepare('SELECT selected_cheer FROM reputation WHERE account_id = ?').get(id)?.selected_cheer ?? 0
		if (pinned && badgeRefusal(id, pinned)) {
			db.prepare('UPDATE reputation SET selected_cheer = 0 WHERE account_id = ?').run(id)
			notifyPlayer(id, NOTIFY.ReputationUpdate, frame(getReputation(id)))
		}
	}
})

/**
 * A level change reaches the player, and every other game connected: the frame names whose level it is, and
 * without it other players kept showing the old level (a level set from the panel only showed for the player).
 */
function pushProgression(p) {
	const frame = { PlayerId: p.PlayerId, Level: p.Level, XP: p.XP }
	notifyPlayer(p.PlayerId, NOTIFY.LevelUpdate, frame)
	notifyPlayers(connectedAccountIds().filter((id) => id !== p.PlayerId), NOTIFY.LevelUpdate, frame)
}

/** A consumable any store sells, picked at random. */
function rollConsumable() {
	const pool = [3, 102, 103, 300, 400, 401, 500].flatMap((t) => storefront(t)?.StoreItems ?? []).map((i) => i.GiftDrop).filter((d) => d.ConsumableItemDesc)
	return pool[Math.floor(Math.random() * pool.length)] ?? null
}

function grantLevelUpGift(accountId, level) {
	const reward = LEVEL_REWARDS[level]
	if (!reward) return
	const drop = reward === CONSUMABLE ? rollConsumable() : { IsQuery: true, Rarity: reward, QueryRedirectRarity: reward, Context: 0 }
	if (!drop) return
	const message = `Level ${level}!`
	const granted = grantGiftDrop(accountId, drop, message, { avatarItemsOnly: reward !== CONSUMABLE, copies: 1 })
	pushGift(accountId, granted.id, granted.content)
}

progression.get('/api/players/v1/progression/:id(\\d+)', (req, res) => {
	const p = getProgression(Number(req.params.id))
	notifyPlayer(p.PlayerId, NOTIFY.LevelUpdate, { PlayerId: p.PlayerId, Level: p.Level, XP: p.XP }) // how a freshly connected client gets its level bar right
	res.json(p)
})
const askedIds = (req) => {
	const body = req.body
	return idList(req.query.id ?? (Array.isArray(body) ? body : body?.Ids ?? body?.ids ?? body?.id ?? body?.PlayerIds))
}
progression.all(['/api/players/v1/progression/bulk', '/api/players/v2/progression/bulk', '/api/v1/progression/bulk'], (req, res) =>
	res.json(askedIds(req).map(getProgression))
)

// ---- game rewards: where XP comes from ----

const GAME_REWARD_XP = 5
const REWARD_COOLDOWN_MS = 60 * 60 * 1000
const GIFT_CONTEXT_GAME_REWARDS = 50
const NEW_ACTIVITY_BONUS_TOKENS = 250
const questRewards = staticJson('quest-rewards.json')

/** Claims a reward if this type and activity wasn't paid in the last hour. The claim count, or null. */
function claimReward(accountId, rewardType, giftContext) {
	const cutoff = new Date(Date.now() - REWARD_COOLDOWN_MS).toISOString()
	const row = db.prepare(`INSERT INTO reward_status (account_id, reward_type, gift_context, granted_at, grant_count) VALUES (?, ?, ?, ?, 1)
		ON CONFLICT(account_id, reward_type, gift_context) DO UPDATE SET granted_at = excluded.granted_at, grant_count = reward_status.grant_count + 1
		WHERE reward_status.granted_at <= ? RETURNING grant_count`).get(accountId, rewardType, giftContext, now(), cutoff)
	return row?.grant_count ?? null
}

/** One of the activity's reward items the player doesn't own yet, or null. */
function pickQuestReward(accountId, giftContext) {
	const rows = Object.hasOwn(questRewards, giftContext) ? questRewards[giftContext] : []
	const items = new Set(ownedAvatarItems(accountId).map((i) => i.AvatarItemDesc))
	const guids = new Set(ownedEquipment(accountId).map((e) => e.ModificationGuid))
	const pool = rows.filter((r) => !(r.AvatarItemDesc && items.has(r.AvatarItemDesc)) && !(r.EquipmentModificationGuid && guids.has(r.EquipmentModificationGuid)))
	return pool[Math.floor(Math.random() * pool.length)] ?? null
}

progression.post('/api/gamerewards/v1/request', requireAccount, (req, res) => {
	const rewardType = field(req, 'rewardType')
	if (!rewardType) return res.json([])
	const giftContext = field(req, 'giftContext')
	const claimed = claimReward(req.accountId, rewardType, giftContext)
	if (claimed === null) return res.json([])
	const message = field(req, 'Message') || 'Reward earned!'
	const quest = pickQuestReward(req.accountId, giftContext)
	const drop = quest
		? { AvatarItemDesc: quest.AvatarItemDesc, ConsumableItemDesc: quest.ConsumableItemDesc, EquipmentPrefabName: quest.EquipmentPrefabName,
			EquipmentModificationGuid: quest.EquipmentModificationGuid, Rarity: quest.GiftRarity, Context: quest.Context, Currency: quest.Currency,
			CurrencyType: quest.CurrencyType, Xp: GAME_REWARD_XP, AvatarItemType: 0 }
		: { Rarity: 0, Context: GIFT_CONTEXT_GAME_REWARDS, Xp: GAME_REWARD_XP }
	const granted = grantGiftDrop(req.accountId, drop, message)
	pushGift(req.accountId, granted.id, granted.content)
	// The first reward ever from an activity also pays a token bonus.
	if (giftContext && claimed === 1 && db.prepare('SELECT COUNT(*) AS n FROM reward_status WHERE account_id = ? AND gift_context = ?').get(req.accountId, giftContext).n === 1) {
		const bonus = grantGiftDrop(req.accountId, { Rarity: 0, Context: 51, Currency: NEW_ACTIVITY_BONUS_TOKENS, CurrencyType: 2 }, 'New activity bonus!')
		credit(req.accountId, NEW_ACTIVITY_BONUS_TOKENS)
		pushGift(req.accountId, bonus.id, bonus.content)
	}
	if (quest?.Currency > 0 && quest.CurrencyType === 2) credit(req.accountId, quest.Currency)
	addXp(req.accountId, GAME_REWARD_XP)
	res.json([])
})

// ---- reputation and cheers ----

const CHEER_COLUMN = { 0: 'cheer_general', 10: 'cheer_helpful', 20: 'cheer_sportsman', 30: 'cheer_great_host', 40: 'cheer_creative' }
const NO_CHEER = -1
const DAILY_CHEER_CREDIT = 20
const CHEER_WINDOW_MS = 24 * 60 * 60 * 1000

function cheerCredit(accountId) {
	const row = db.prepare('SELECT cheers_left, created FROM player_cheer WHERE player_id = ?').get(accountId)
	if (!row || Date.parse(row.created) <= Date.now() - CHEER_WINDOW_MS) return DAILY_CHEER_CREDIT
	return row.cheers_left
}

export function getReputation(accountId) {
	const r = db.prepare('SELECT * FROM reputation WHERE account_id = ?').get(accountId) ?? {}
	return {
		AccountId: accountId, IsCheerful: true, Noteriety: 0, SelectedCheer: r.selected_cheer ?? 0, CheerCredit: cheerCredit(accountId),
		CheerGeneral: r.cheer_general ?? 0, CheerHelpful: r.cheer_helpful ?? 0, CheerCreative: r.cheer_creative ?? 0,
		CheerGreatHost: r.cheer_great_host ?? 0, CheerSportsman: r.cheer_sportsman ?? 0, SubscriberCount: subscriberCounts(accountId).shown, SubscribedCount: subscribedCount(accountId),
	}
}

/** The frame the client reads: the reputation without the fields it doesn't carry. */
const frame = ({ Noteriety: _n, SubscriberCount: _a, SubscribedCount: _b, ...rest }) => rest

progression.get('/api/playerReputation/v1/:id(\\d+)', (req, res) => res.json(getReputation(Number(req.params.id))))
progression.all(['/api/playerReputation/v1/bulk', '/api/playerReputation/v2/bulk'], (req, res) => res.json(askedIds(req).map(getReputation)))

const cheerResult = (res, message = null) => res.json({ Success: message === null, Message: message })
const intField = (req, name) => (/^-?\d+$/.test(field(req, name).trim()) ? Number(field(req, name)) : null)

const CHEER_NAMES = { none: -1, general: 0, helpful: 10, sportmanship: 20, sportsmanship: 20, greathost: 30, creative: 40 }
/** A cheer category sent as its number or its name. */
const cheerCategory = (req) => cheerCategoryOf(field(req, 'CheerCategory'))
/** A cheer category from its number or its name ("helpful", "Great Host"); null when it's neither. */
export const cheerCategoryOf = (value) => {
	const text = String(value ?? '').trim()
	return /^-?\d+$/.test(text) ? Number(text) : CHEER_NAMES[text.toLowerCase().replace(/[^a-z]/g, '')] ?? null
}

progression.post('/api/PlayerCheer/v1/SetSelectedCheer', requireAccount, (req, res) => {
	const category = cheerCategory(req)
	if (category === null) say('cheer', `SetSelectedCheer sent no category we know: ${JSON.stringify(req.body)} ${req.originalUrl}`)
	// A cheer badge is yours once someone has cheered you that way (or the panel granted it). The
	// developer's Rec Room logo (and any other badge beyond the five cheers) is for developers only.
	if (category === null || category < NO_CHEER || category > 100_000) return cheerResult(res, 'CheerCategory is not a cheer category')
	const why = badgeRefusal(req.accountId, category)
	if (why) {
		say('cheer', `account ${req.accountId} can't pin cheer ${category}: ${why}`)
		return cheerResult(res, why)
	}
	const selected = category === NO_CHEER ? 0 : category
	say('cheer', `account ${req.accountId} pinned cheer ${category} (sent ${JSON.stringify(field(req, 'CheerCategory'))})`)
	db.prepare('INSERT INTO reputation (account_id, selected_cheer) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET selected_cheer = excluded.selected_cheer')
		.run(req.accountId, selected)
	notifyPlayer(req.accountId, NOTIFY.ReputationUpdate, frame(getReputation(req.accountId)))
	cheerResult(res)
})

progression.post('/api/PlayerCheer/v1/create', requireAccount, (req, res) => {
	const toId = intField(req, 'PlayerIdTo')
	if (toId === null) return cheerResult(res, 'PlayerIdTo is required')
	cheerResult(res, giveCheer(req.accountId, toId, cheerCategory(req), { anonymous: /^(true|1)$/i.test(field(req, 'Anonymous').trim()) }))
})

export const DEV_BADGE = 9000

// lunar's own badge (number 9064) was taken out (2026-10-14): a pin of it left in the table comes off
db.prepare('UPDATE reputation SET selected_cheer = 0 WHERE selected_cheer = 9064').run()

/** Null if this player may pin this badge, otherwise why not. */
export function badgeRefusal(accountId, category) {
	if (category === NO_CHEER) return null
	if (category in CHEER_COLUMN) {
		const r = db.prepare(`SELECT ${CHEER_COLUMN[category]} AS n FROM reputation WHERE account_id = ?`).get(accountId)
		return (r?.n ?? 0) > 0 ? null : "You haven't been given that cheer yet"
	}
	const custom = mayWear(accountId, category)
	if (custom !== null) return custom ? null : "You haven't been given that badge"
	if (category !== DEV_BADGE) return 'There is no such badge'
	const account = getAccount(accountId)
	return (GAME_ROLES[account?.role] ?? []).includes('developer') ? null : 'That badge is for developers'
}

/** One player cheers another: spends a credit, counts it, and plays it. Null, or why it was refused. */
export function giveCheer(fromId, toId, category, { anonymous = false } = {}) {
	if (toId === fromId) return 'You cannot cheer yourself'
	if (category === null || !(category in CHEER_COLUMN)) return 'CheerCategory is not a cheer category'
	if (!getAccount(toId)) return 'No such player'

	// A day's credit: the first cheer opens a 24-hour window and it refills when that has passed.
	const cutoff = new Date(Date.now() - CHEER_WINDOW_MS).toISOString()
	const left = db.prepare(`INSERT INTO player_cheer (player_id, cheers_left, created) VALUES (?, ?, ?)
		ON CONFLICT(player_id) DO UPDATE SET
			cheers_left = CASE WHEN player_cheer.created <= ? THEN ? ELSE player_cheer.cheers_left - 1 END,
			created = CASE WHEN player_cheer.created <= ? THEN excluded.created ELSE player_cheer.created END
		WHERE player_cheer.created <= ? OR player_cheer.cheers_left > 0 RETURNING cheers_left`)
		.get(fromId, DAILY_CHEER_CREDIT - 1, now(), cutoff, DAILY_CHEER_CREDIT - 1, cutoff, cutoff)
	if (!left) return 'You are out of cheers for today'

	const column = CHEER_COLUMN[category]
	db.prepare(`INSERT INTO reputation (account_id, ${column}) VALUES (?, 1) ON CONFLICT(account_id) DO UPDATE SET ${column} = reputation.${column} + 1`).run(toId)
	notifyPlayer(toId, NOTIFY.MessageReceived, {
		FromPlayerId: anonymous ? 0 : fromId, ToPlayerId: toId, Type: anonymous ? MESSAGE.PlayerCheerAnonymous : MESSAGE.PlayerCheer, Data: String(category),
	})
	// The cheer plays in front of the room, so everyone there hears the new numbers.
	const cheered = frame(getReputation(toId))
	notifyPlayer(toId, NOTIFY.ReputationUpdate, cheered)
	const instance = presenceOf(fromId)?.roomInstance
	if (instance) notifyPlayers(playersIn(instance.roomInstanceId).filter((id) => id !== toId), NOTIFY.ReputationUpdate, cheered)
	notifyPlayer(fromId, NOTIFY.ReputationUpdate, frame(getReputation(fromId)))
	return null
}

/** The panel sets the cheers a player has received: { general, helpful, sportsman, greatHost, creative }. */
export function setCheerCounts(accountId, counts) {
	const columns = { general: 'cheer_general', helpful: 'cheer_helpful', sportsman: 'cheer_sportsman', greatHost: 'cheer_great_host', creative: 'cheer_creative' }
	for (const [key, column] of Object.entries(columns)) {
		const n = Number(counts?.[key])
		if (!Number.isSafeInteger(n) || n < 0) continue
		db.prepare(`INSERT INTO reputation (account_id, ${column}) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET ${column} = excluded.${column}`).run(accountId, n)
	}
	// a pinned badge they no longer have comes off
	const pinned = db.prepare('SELECT selected_cheer FROM reputation WHERE account_id = ?').get(accountId)?.selected_cheer ?? 0
	if (pinned && badgeRefusal(accountId, pinned)) db.prepare('UPDATE reputation SET selected_cheer = 0 WHERE account_id = ?').run(accountId)
	notifyPlayer(accountId, NOTIFY.ReputationUpdate, frame(getReputation(accountId)))
}

/** For the panel: the cheers received, by name. */
export function cheerCounts(accountId) {
	const r = getReputation(accountId)
	return { general: r.CheerGeneral, helpful: r.CheerHelpful, sportsman: r.CheerSportsman, greatHost: r.CheerGreatHost, creative: r.CheerCreative, selected: r.SelectedCheer }
}
