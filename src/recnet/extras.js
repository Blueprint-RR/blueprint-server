// The rest of what the game asks the API and Econ services for while it plays: levels, reputation,
// the community board, room filters, moderation checks, balances and the like. Most are plain reads
// with a fixed answer for now. Shapes follow RecFlare's api and econ workers (MIT, djdevin).
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { staticJson } from '../config.js'
import { presenceOf } from '../presence.js'
import { canManageRoom, findRoom } from '../rooms.js'
import { friendIds } from './social.js'
import { field, idList, optionalAccount, requireAccount } from './common.js'

export const apiExtras = Router()
export const econExtras = Router()

const communityBoard = staticJson('community-board.json')
const weeklyChallenge = staticJson('weekly-challenge.json')
const adCarousel = staticJson('ad-carousel-items.json')

// ---- levels and reputation ----

const progression = (id) => {
	const account = getAccount(id)
	return { PlayerId: id, Level: account?.level ?? 1, XP: account?.xp ?? 0 }
}

const reputation = (id) => ({
	AccountId: id, IsCheerful: true, Noteriety: 0, SelectedCheer: 0, CheerCredit: 20, CheerGeneral: 0, CheerHelpful: 0,
	CheerCreative: 0, CheerGreatHost: 0, CheerSportsman: 0, SubscriberCount: 0, SubscribedCount: 0,
})

/** Ids from ?id=, a form or JSON body ({ Ids } or a bare list). */
const askedIds = (req) => {
	const body = req.body
	return idList(req.query.id ?? (Array.isArray(body) ? body : body?.Ids ?? body?.ids ?? body?.id ?? body?.PlayerIds))
}

apiExtras.get('/api/players/v1/progression/:id', (req, res) => res.json(progression(Number(req.params.id))))
apiExtras.all(['/api/players/v1/progression/bulk', '/api/players/v2/progression/bulk', '/api/v1/progression/bulk'], (req, res) =>
	res.json(askedIds(req).map(progression))
)
apiExtras.get('/api/playerReputation/v1/:id', (req, res) => res.json(reputation(Number(req.params.id))))
apiExtras.all(['/api/playerReputation/v1/bulk', '/api/playerReputation/v2/bulk'], (req, res) => res.json(askedIds(req).map(reputation)))
apiExtras.post(['/api/PlayerCheer/v1/create', '/api/PlayerCheer/v1/SetSelectedCheer'], requireAccount, (_req, res) => res.json({ Success: true, Message: null }))

// On this build a 204 is the only safe "no event": RecFlare's bare 0 makes it fetch event 0 and throw.
apiExtras.get('/api/progressionEvents/active', (_req, res) => res.status(204).end())

// ---- the watch and the menus ----

apiExtras.get('/api/communityboard/v2/current', (_req, res) => res.json({
	...communityBoard,
	CurrentAnnouncement: { Message: 'Welcome to Blueprint', MoreInfoUrl: '' },
	InstagramImages: [],
	Videos: [],
}))
apiExtras.get(['/api/announcement/v1/get', '/announcements/v2/mine/unread', '/announcements/v2/subscription/mine/unread'], (_req, res) => res.json([]))
apiExtras.get('/api/rooms/v1/filters', (_req, res) => res.json({
	PinnedFilters: ['recroomoriginal', 'community', 'featured'],
	PopularFilters: ['pvp', 'quest', 'game', 'hangout', 'art'],
	TrendingFilters: ['quest', 'pvp', 'hangout', 'game', 'art', 'store'],
}))
apiExtras.get(['/api/roomkeys/v1/mine', '/api/roomkeys/v1/room'], (_req, res) => res.json([]))
apiExtras.get('/api/quickPlay/v1/getandclear', (_req, res) => res.json({ RoomName: null, ActionCode: null, TargetPlayerId: null }))
apiExtras.get('/api/rooms/v1/verifyRole', optionalAccount, (req, res) => {
	const room = findRoom(req.query.roomId ?? req.query.RoomId ?? '')
	res.json(!!room && req.accountId !== null && canManageRoom(room, req.accountId))
})
apiExtras.get('/api/keepsakes/globalconfig', (_req, res) => res.json({ KeepsakeFeatureEnabled: true, KeepsakeRoomLimit: 10, SocialXpBoostEnabled: false }))
apiExtras.get('/api/keepsakes/rooms/:roomId', (_req, res) => res.status(204).end())
apiExtras.get('/api/keepsakes/categories', (_req, res) => res.json({ Results: [], TotalResults: 0 }))
apiExtras.get('/api/CircuitChipLists/:list', (_req, res) => res.json([]))

// Free text through the game's swear filter. Blueprint does not filter: it hands the text back.
apiExtras.post('/api/sanitize/v1', (req, res) => res.json(field(req, 'Value') || field(req, 'value') || ''))
apiExtras.post('/api/sanitize/v1/isPure', (_req, res) => res.json({ IsPure: true }))

// ---- moderation ----

// The 2023 client's report categories differ from the 2025 ones RecFlare targets: here -1 is "Moderator"
// and 0 is "Unknown". Sending -1 as "not blocked" reads as a moderator block, and login fails with
// "code: block". This is Deluxe's 2023 answer; a ban is a moderator block for as long as it lasts.
const NOT_BLOCKED = { ReportCategory: 0, Duration: 0, GameSessionId: 0, Message: '' }
// The 2023 client POSTs this with a deviceToken form field; anything but an answer fails login the same way.
apiExtras.all('/api/PlayerReporting/v1/moderationBlockDetails', optionalAccount, (req, res) => {
	const account = req.accountId ? getAccount(req.accountId) : null
	if (account?.banned) return res.json({ ...NOT_BLOCKED, ReportCategory: -1, Duration: 2_000_000_000, IsBan: true, Message: 'Banned from Blueprint' })
	res.json(NOT_BLOCKED)
})
// The reasons the vote-to-kick menu offers (RecFlare's list).
apiExtras.get('/api/PlayerReporting/v1/voteToKickReasons', (_req, res) => res.json([
	{ Reason: 'Discriminatory language', ReportCategory: 102 },
	{ Reason: 'Discriminatory behavior', ReportCategory: 102 },
	{ Reason: 'Threats or encouraging suicide', ReportCategory: 102 },
	{ Reason: 'Toxic behavior', ReportCategory: 102 },
	{ Reason: 'Sexual behavior in public', ReportCategory: 101 },
	{ Reason: 'Sexual language in public', ReportCategory: 101 },
	{ Reason: 'Non-consensual sexual behavior', ReportCategory: 101 },
	{ Reason: 'Player in walls or floor', ReportCategory: 103 },
	{ Reason: 'Friendly fire', ReportCategory: 103 },
	{ Reason: 'Microphone spam', ReportCategory: 103 },
	{ Reason: 'Abusing bugs or exploits', ReportCategory: 103 },
	{ Reason: 'Spawn camping', ReportCategory: 103 },
	{ Reason: 'Inactive in games (AFK)', ReportCategory: 6 },
	{ Reason: 'Prefab swapping', ReportCategory: 6 },
	{ Reason: 'Not following game rules', ReportCategory: 6 },
]))

// Voice moderation settings. Nothing is configured.
apiExtras.get('/voice/config', (_req, res) => res.json({}))

// ---- friends online ----

apiExtras.post('/api/messages/v1/friendOnlineStatus', requireAccount, (req, res) => {
	const online = friendIds(req.accountId).filter((id) => presenceOf(id)).length
	res.json({ success: true, value: { FriendsOnlineCount: online } })
})
apiExtras.get('/api/messages/v1/favoriteFriendOnlineStatus', requireAccount, (_req, res) => res.json([]))

// ---- activities ----

// The Charades word bank (RecFlare's lists). Every activity gets it; on April 1st (UTC) the joke list.
const charades = staticJson('charades.json')
const charadesApril = staticJson('charades-april.json')
apiExtras.get('/api/activities/charades/v1/words/:activity', (_req, res) => {
	const d = new Date()
	res.json(d.getUTCMonth() === 3 && d.getUTCDate() === 1 ? charadesApril : charades)
})

// ---- gifts ----

// A gift box the game asks for when it wants to hand the player a reward (level-ups and the like).
// Always tokens, as RecFlare does until reward tables exist.
apiExtras.post('/api/avatar/v2/gifts/generate', requireAccount, (req, res) => {
	const amounts = [10, 25, 50, 100, 250, 500]
	res.json({
		Id: 0, FromPlayerId: 1, ConsumableItemDesc: '', AvatarItemDesc: '', FriendlyName: '', AvatarItemType: null,
		EquipmentPrefabName: '', EquipmentModificationGuid: '', CurrencyType: 2, Currency: amounts[Math.floor(Math.random() * amounts.length)],
		Xp: Number.parseInt(field(req, 'Xp'), 10) || 0, Level: 0, Platform: -1, PlatformsToSpawnOn: -1, BalanceType: 0,
		GiftContext: Number.parseInt(field(req, 'GiftContext'), 10) || 0, GiftRarity: 20, Message: field(req, 'Message'),
	})
})

// Which of these avatar items are locked. Nothing is locked until the store catalog is in.
// The cheat-flag checks. The game POSTs them (RecFlare's moderation routes); a bare false means not flagged.
apiExtras.all(['/api/PlayerReporting/v1/hile', '/api/PlayerReporting/v1/referee'], (_req, res) => res.json(false))
apiExtras.get('/api/referee/files', (_req, res) => res.json([]))
apiExtras.post(['/api/PlayerReporting/v3/create', '/api/chatreport/createChatReport'], requireAccount, (_req, res) => res.json({ success: true, error: '' }))
apiExtras.all('/api/PlayerReporting/v1/deviceId', (_req, res) => res.status(200).end())

// ---- econ: money and the store ----

econExtras.get('/api/storefronts/v1/adcarouselitems', (_req, res) => res.json(adCarousel))
econExtras.get('/api/challenge/v2/getCurrent', (_req, res) => res.json({ ...weeklyChallenge, ServerTime: new Date().toISOString() }))
econExtras.post('/api/challenge/v2/updateProgress', (_req, res) => res.json({ success: true, error: '' }))
econExtras.all('/api/gamerewards/v1/request', (_req, res) => res.json([]))
econExtras.get('/api/gamerewards/v1/pending', (_req, res) => res.json([]))
econExtras.get('/api/CampusCard/v1/SignUpBonus', (_req, res) => res.json({ RRPlusSignUpBonusId: 3, MinFreeItemsPrice: 6000, MaxFreeItemsPrice: 10000 }))
econExtras.all('/api/CampusCard/v1/UpdateAndGetSubscription', (_req, res) => res.json({}))
econExtras.get('/api/subscriptionseasons/v1/seasons/current', (_req, res) => res.json([]))
econExtras.get(['/api/makerai/checkfreetrialeligibility', '/api/incentivizedreferrals/progress'], (_req, res) => res.json(false))
econExtras.get(['/api/roomcurrencies/v1/currencies', '/econ/roomInventory/room/:roomId', '/econ/roomInventory/room/:roomId/player',
	'/econ/roomInventoryItemTags/room/:roomId', '/econ/roomGiftDropShops/room/:roomId', '/api/roomconsumables/v1/roomConsumable/room/:roomId',
	'/api/roomconsumables/v1/roomConsumable/room/:roomId/me', '/api/ugcPurchasables/v1/items/room/:roomId'], (_req, res) => res.json([]))
econExtras.get('/econ/roomOffer/room/:roomId/purchaseCounts', (_req, res) => res.json([]))
econExtras.get('/econ/roomEconConfig/:roomId', (_req, res) => res.json({}))
econExtras.post('/api/objectives/v1/updateobjective', (_req, res) => res.json({ success: true, error: '' }))
econExtras.post('/api/objectives/v1/cleargroup', (_req, res) => res.json([]))
econExtras.post(['/api/checklist/v1/complete', '/api/checklist/v2/complete'], requireAccount, (_req, res) =>
	res.json({ BalanceUpdates: [{ UpdateResponse: 303, Data: [] }], Balance: 0, CurrencyType: 2, BalanceType: -2 })
)
