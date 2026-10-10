// The rest of what the game asks the API and Econ services for while it plays: levels, reputation,
// the community board, room filters, moderation checks, balances and the like. Most are plain reads
// with a fixed answer for now. Shapes follow RecFlare's api and econ workers (MIT, djdevin).
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { staticJson } from '../config.js'
import { canManageRoom, findRoom } from '../rooms.js'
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
apiExtras.get(['/api/playerevents/v1/all', '/api/playerevents/v1', '/api/playerevents/v1/clubs', '/api/playerevents/v1/bulk'], (_req, res) => res.json([]))
apiExtras.get('/api/playerevents/v1/tagfilters', (_req, res) => res.json({ PinnedFilters: [], PopularFilters: [], TrendingFilters: [] }))
apiExtras.get(['/api/images/v4/player/:id', '/api/images/v5/player/:id', '/api/images/v3/feed/player/:id', '/api/images/v4/room/:id'], (_req, res) => res.json([]))
apiExtras.get('/api/players/v1/playerPhotoTaggingSetting', (_req, res) => res.json({ Setting: 0 }))
apiExtras.get(['/api/inventions/v2/mine', '/api/inventions/v1/featured', '/api/inventions/v1/toptoday', '/api/inventions/v1/featureddormskins'], (_req, res) => res.json([]))
apiExtras.get('/api/inventions/v1/tagfilters', (_req, res) => res.json({ PinnedFilters: [], PopularFilters: [], TrendingFilters: [] }))
apiExtras.get(['/api/customAvatarItems/v1/isCreationAllowedForAccount', '/api/customAvatarItems/v1/isCreationEnabled', '/api/customAvatarItems/v1/isRenderingEnabled'], (_req, res) =>
	res.json({ success: true, value: false, error: null })
)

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
apiExtras.get('/api/PlayerReporting/v1/voteToKickReasons', (_req, res) => res.json([
	{ Reason: 'Toxic behavior', ReportCategory: 102 },
	{ Reason: 'Microphone spam', ReportCategory: 103 },
	{ Reason: 'Abusing bugs or exploits', ReportCategory: 103 },
]))
apiExtras.get(['/api/PlayerReporting/v1/hile', '/api/PlayerReporting/v1/referee'], (_req, res) => res.json(false))
apiExtras.get('/api/referee/files', (_req, res) => res.json([]))
apiExtras.post(['/api/PlayerReporting/v3/create', '/api/chatreport/createChatReport'], requireAccount, (_req, res) => res.json({ success: true, error: '' }))
apiExtras.get('/api/playerwarnings', (_req, res) => res.json([]))
apiExtras.all('/api/PlayerReporting/v1/deviceId', (_req, res) => res.status(200).end())

// ---- econ: money and the store ----

const ALL_PLATFORMS = -2
econExtras.get('/api/storefronts/v4/balance/:currencyType', requireAccount, (req, res) => {
	const currencyType = Number(req.params.currencyType)
	if (!Number.isInteger(currencyType)) return res.status(400).end()
	res.json([{ CurrencyType: currencyType, Platform: ALL_PLATFORMS, Balance: 0 }])
})
econExtras.get('/api/storefronts/v1/adcarouselitems', (_req, res) => res.json(adCarousel))
econExtras.get('/api/challenge/v2/getCurrent', (_req, res) => res.json({ ...weeklyChallenge, ServerTime: new Date().toISOString() }))
econExtras.post('/api/challenge/v2/updateProgress', (_req, res) => res.json({ success: true, error: '' }))
econExtras.all('/api/gamerewards/v1/request', (_req, res) => res.json([]))
econExtras.get('/api/gamerewards/v1/pending', (_req, res) => res.json([]))
econExtras.get('/api/CampusCard/v1/SignUpBonus', (_req, res) => res.json({ RRPlusSignUpBonusId: 3, MinFreeItemsPrice: 6000, MaxFreeItemsPrice: 10000 }))
econExtras.all('/api/CampusCard/v1/UpdateAndGetSubscription', (_req, res) => res.json({}))
econExtras.get('/api/subscriptionseasons/v1/seasons/current', (_req, res) => res.json([]))
econExtras.get(['/api/makerai/checkfreetrialeligibility', '/api/incentivizedreferrals/progress'], (_req, res) => res.json(false))
econExtras.get(['/api/itemWishlists/v1/wishlist/me', '/api/itemWishlists/v1/wishlist/:accountId'], (_req, res) => res.json([]))
econExtras.post('/api/avatar/v1/lockeditems/bulk', (_req, res) => res.json([]))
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
