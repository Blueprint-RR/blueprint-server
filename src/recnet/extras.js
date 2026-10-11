// The rest of what the game asks the API and Econ services for while it plays: levels, reputation,
// the community board, room filters, moderation checks, balances and the like. Most are plain reads
// with a fixed answer for now. Shapes follow RecFlare's api and econ workers (MIT, djdevin).
import { Router } from 'express'
import { accountData, getAccount } from '../accounts.js'
import { db, now } from '../db.js'
import { staticJson } from '../config.js'
import { boardForGame } from '../board.js'
import { currentWeek, recordProgress } from '../challenges.js'
import { fileChatReport, fileReport } from '../cases.js'
import { censorSlurs, hasSlur } from '../slurs.js'
import { presenceOf } from '../presence.js'
import { canManageRoom, findRoom } from '../rooms.js'
import { friendIds } from './social.js'
import { field, idList, optionalAccount, requireAccount } from './common.js'

export const apiExtras = Router()
export const econExtras = Router()

const adCarousel = staticJson('ad-carousel-items.json')

// ---- levels and reputation: see progression.js ----

// On this build a 204 is the only safe "no event": RecFlare's bare 0 makes it fetch event 0 and throw.
apiExtras.get('/api/progressionEvents/active', (_req, res) => res.status(204).end())

// ---- the watch and the menus ----

apiExtras.get('/api/communityboard/v2/current', (_req, res) => res.json(boardForGame()))
apiExtras.get(['/api/announcement/v1/get', '/announcements/v2/mine/unread', '/announcements/v2/subscription/mine/unread'], (_req, res) => res.json([]))
apiExtras.get('/api/rooms/v1/filters', (_req, res) => res.json({
	PinnedFilters: ['recroomoriginal', 'community', 'featured'],
	PopularFilters: ['pvp', 'quest', 'game', 'hangout', 'art'],
	TrendingFilters: ['quest', 'pvp', 'hangout', 'game', 'art', 'store'],
}))
apiExtras.get('/api/quickPlay/v1/getandclear', (_req, res) => res.json({ RoomName: null, ActionCode: null, TargetPlayerId: null }))
apiExtras.get('/api/rooms/v1/verifyRole', optionalAccount, (req, res) => {
	const room = findRoom(req.query.roomId ?? req.query.RoomId ?? '')
	res.json(!!room && req.accountId !== null && canManageRoom(room, req.accountId))
})
apiExtras.get('/api/keepsakes/globalconfig', (_req, res) => res.json({ KeepsakeFeatureEnabled: true, KeepsakeRoomLimit: 10, SocialXpBoostEnabled: false }))
apiExtras.get('/api/keepsakes/rooms/:roomId', (_req, res) => res.status(204).end())
apiExtras.get('/api/keepsakes/categories', (_req, res) => res.json({ Results: [], TotalResults: 0 }))
apiExtras.get('/api/CircuitChipLists/:list', (_req, res) => res.json([]))

// Free text through the game's filter (chat, names, titles). Blueprint lets swearing and any Unicode
// through and swaps each slur for [REDACTED] (src/slurs.js). The game's ReplacementChar is ignored (it
// sends a character code, 42 for *), and so is PreRemoveBlockedCharacters: no character is ever removed
// for being unusual.
const sanitizeValue = (req) => field(req, 'Value') || field(req, 'value') || ''
apiExtras.post('/api/sanitize/v1', (req, res) => res.json(censorSlurs(sanitizeValue(req))))
apiExtras.post('/api/sanitize/v1/isPure', (req, res) => res.json({ IsPure: !hasSlur(sanitizeValue(req)) }))

// ---- moderation ----

// The 2023 client's report categories differ from the 2025 ones RecFlare targets: here -1 is "Moderator"
// and 0 is "Unknown". Sending -1 as "not blocked" reads as a moderator block, and login fails with
// "code: block". This is Deluxe's 2023 answer; a ban is a moderator block for as long as it lasts.
const NOT_BLOCKED = { ReportCategory: 0, Duration: 0, GameSessionId: 0, Message: '' }
// The 2023 client POSTs this with a deviceToken form field; anything but an answer fails login the same way.
apiExtras.all('/api/PlayerReporting/v1/moderationBlockDetails', optionalAccount, (req, res) => {
	const account = req.accountId ? getAccount(req.accountId) : null
	if (account?.banned) {
		// Duration is the seconds left, which the game counts down; a ban for good is the longest it takes.
		const left = account.banned_until ? Math.max(1, Math.floor((Date.parse(account.banned_until) - Date.now()) / 1000)) : 2_147_483_647
		return res.json({ ...NOT_BLOCKED, ReportCategory: -1, Duration: left, IsBan: true, Message: account.ban_reason || 'Banned from Blueprint' })
	}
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
// Reports become cases on the panel's Cases page. The answer is the same either way, so a report of
// nobody (or of yourself) isn't distinguishable from one that was filed.
apiExtras.post('/api/PlayerReporting/v3/create', requireAccount, (req, res) => {
	fileReport(req.accountId, {
		reportedId: field(req, 'PlayerIdReported'), category: field(req, 'ReportCategory'), details: field(req, 'Details'),
		roomId: field(req, 'RoomId'), roomInstanceType: field(req, 'RoomInstanceType'),
	})
	res.json({ success: true, error: '' })
})
apiExtras.post('/api/chatreport/createChatReport', requireAccount, (req, res) => {
	fileChatReport(req.accountId, { messageId: field(req, 'ChatMessageId'), category: field(req, 'ReportCategory'), details: field(req, 'ReportDescription') })
	res.json({ success: true, error: '' })
})
apiExtras.all('/api/PlayerReporting/v1/deviceId', (_req, res) => res.status(200).end())

// ---- econ: money and the store ----

econExtras.get('/api/storefronts/v1/adcarouselitems', (_req, res) => res.json(adCarousel))
// The weekly challenge (src/challenges.js): this week's five, with the caller's progress stamped in.
econExtras.get('/api/challenge/v2/getCurrent', optionalAccount, (req, res) => res.json(currentWeek(req.accountId ?? null)))
// The client reports a challenge's rule tree with its running counts, and whether it's done. The reply
// echoes what's now stored (completion sticks for the week).
econExtras.post('/api/challenge/v2/updateProgress', requireAccount, (req, res) => {
	const challengeMapId = Number(field(req, 'ChallengeMapId')) || 0
	const challengeId = Number(field(req, 'ChallengeId')) || 0
	const config = typeof req.body?.Config === 'string' ? req.body.Config : null
	const complete = /^true$/i.test(field(req, 'Complete'))
	const stored = recordProgress(req.accountId, { challengeMapId, challengeId, complete, config })
	res.json({ ChallengeMapId: challengeMapId, ChallengeId: challengeId, Config: stored.config ?? '', Complete: stored.complete })
})
econExtras.get('/api/gamerewards/v1/pending', (_req, res) => res.json([]))
econExtras.get('/api/CampusCard/v1/SignUpBonus', (_req, res) => res.json({ RRPlusSignUpBonusId: 3, MinFreeItemsPrice: 6000, MaxFreeItemsPrice: 10000 }))
// Rec Room Plus (the client's CampusCard): set per player in the panel (hasPlus), read live, so it shows
// without a new login. A subscription nothing sold: Gold, yearly, on every platform.
econExtras.all('/api/CampusCard/v1/UpdateAndGetSubscription', optionalAccount, (req, res) => {
	const account = req.accountId ? getAccount(req.accountId) : null
	if (!account || accountData(account).hasPlus !== true) return res.json({})
	const at = new Date()
	const expires = new Date(at)
	expires.setUTCFullYear(expires.getUTCFullYear() + 1)
	res.json({
		Subscription: {
			SubscriptionId: 1, RecNetPlayerId: account.id, PlatformType: -1, PlatformId: '', PlatformPurchaseId: '', Level: 0, Period: 1,
			ExpirationDate: expires.toISOString(), IsAutoRenewing: true, CreatedAt: at.toISOString(), ModifiedAt: at.toISOString(),
		},
		PlatformAccountSubscribedPlayerId: null,
	})
})
// How much a kind of reward pays, asked by the daily challenges screen (currency 2 is tokens; 100 is one
// daily challenge, 101 all of them). Not documented anywhere; answered as the bare amount.
const BALANCE_ADD = { 100: 25, 101: 100 }
econExtras.get('/api/storefronts/v1/balanceAddType/:currencyType/:addType', (req, res) =>
	res.json(Number(req.params.currencyType) === 2 ? BALANCE_ADD[Number(req.params.addType)] ?? 0 : 0))
econExtras.get('/api/subscriptionseasons/v1/seasons/current', (_req, res) => res.json([]))
econExtras.get('/api/makerai/checkfreetrialeligibility', (_req, res) => res.json(false))
econExtras.get('/api/incentivizedreferrals/progress', (_req, res) => res.json({ success: true, value: { ReferralsVerifiedCount: 0, PlayerReferralRewards: [] } }))
econExtras.get(['/econ/roomInventory/room/:roomId', '/econ/roomInventory/room/:roomId/player',
	'/econ/roomInventoryItemTags/room/:roomId', '/econ/roomGiftDropShops/room/:roomId',
	'/api/roomconsumables/v1/roomConsumable/room/:roomId/me', '/api/ugcPurchasables/v1/items/room/:roomId'], (_req, res) => res.json([]))
econExtras.get('/econ/roomOffer/room/:roomId/purchaseCounts', (_req, res) => res.json([]))
econExtras.get('/econ/roomEconConfig/:roomId', (_req, res) => res.json({}))
// A daily objective's progress, as the client now sees it. Kept per player (myprogress serves it back);
// the reply is the objective's group in the client's camelCase. A group is never completed here, so the
// client's reward-claim flow (whose rewards aren't known) doesn't start.
econExtras.post('/api/objectives/v1/updateobjective', requireAccount, (req, res) => {
	const num = (name) => Number.parseInt(field(req, name), 10) || 0
	const yes = (name) => /^true$/i.test(field(req, name))
	const group = num('Group')
	db.prepare(`INSERT INTO objective_progress (account_id, grp, idx, progress, visual_progress, completed, claimed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (account_id, grp, idx) DO UPDATE SET progress = excluded.progress, visual_progress = excluded.visual_progress,
			completed = MAX(objective_progress.completed, excluded.completed), claimed = MAX(objective_progress.claimed, excluded.claimed), updated_at = excluded.updated_at`)
		.run(req.accountId, group, num('Index'), num('Progress'), num('VisualProgress'), yes('IsCompleted') ? 1 : 0, yes('HasClaimedReward') ? 1 : 0, now())
	res.json({ group, isCompleted: false, clearedAt: new Date().toISOString() })
})
// Clearing a group starts its objectives over.
econExtras.all('/api/objectives/v1/cleargroup', requireAccount, (req, res) => {
	const group = Number.parseInt(field(req, 'group') || field(req, 'Group') || String(req.query.group ?? ''), 10)
	if (Number.isInteger(group)) db.prepare('DELETE FROM objective_progress WHERE account_id = ? AND grp = ?').run(req.accountId, group)
	// The group's state, like updateobjective answers. A bare [] fails to parse ("Local objective state will not be reflected").
	res.json({ group: Number.isInteger(group) ? group : 0, isCompleted: false, clearedAt: new Date().toISOString() })
})
econExtras.post(['/api/checklist/v1/complete', '/api/checklist/v2/complete'], requireAccount, (_req, res) =>
	res.json({ BalanceUpdates: [{ UpdateResponse: 303, Data: [] }], Balance: 0, CurrencyType: 2, BalanceType: -2 })
)
