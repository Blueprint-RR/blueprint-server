// The weekly challenge on the watch: five challenges a week, each player's progress on them, and the
// week's reward for finishing enough of them. Ported from RecFlare's challenge-rotation.ts and the
// challenge routes in its econ worker (MIT, djdevin).
//
// A week is worked out from the calendar, not stored: the same five challenges for everyone, picked
// with a PRNG seeded by the week, so every request agrees on what this week holds. It turns over on
// Wednesday at 21:00 UTC, like Rec Room's did.
//
// The client evaluates each challenge's rule tree (Config) itself and reports back the tree with its
// running counts and whether it's done; the server keeps that and serves it back, so progress
// survives a restart. Only the rule shapes RecFlare had confirmed against live data are used.
//
// The reward is set on the panel's Weekly challenge page: a piece of clothing or an equipment skin, or
// (unset) a random skin that changes each week. Someone who already owns it gets a 4-star box instead.
import { db, getSetting, now, setSetting } from './db.js'
import { catalog } from './recnet/catalog.js'
import { grantGiftDrop } from './recnet/store.js'
import { credit, ownedAvatarItems, ownedEquipment, pushGift } from './recnet/wallet.js'
import { say } from './log.js'

const ROTATION_EPOCH_MS = Date.UTC(2020, 0, 1, 21, 0, 0) // a Wednesday, 21:00 UTC
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
// Generated ids start high so they can't meet a hand-written rotation's small ones.
const CHALLENGE_MAP_ID_BASE = 1000
const CHALLENGES_PER_WEEK = 5
const MAX_PER_KIND = 2
const EVENT_GAME_END = 2
const EVENT_ELIMINATED_AI = 5
const GAMES_TARGET = 5
const AI_TARGET = 10
const GIFT_MESSAGE = 'Weekly challenge complete!'
const FALLBACK_NAME = '4-Star Box'
const FALLBACK_RARITY = 30
const FALLBACK_TOKENS = 500 // if there's nothing left to roll for the box
const COACH = 1

// The rooms challenges can name, with the scenes their games run in (they match static/ImportRooms.json).
// Add new ones at the end: a challenge's id is its place in the list below.
const ROOMS = [
	{ key: 'GoldenTrophy', name: 'Quest for the Golden Trophy', link: '^GoldenTrophy', scenes: ['91e16e35-f48f-4700-ab8a-a1b79e50e51b'], kinds: ['win', 'ai'], quest: true },
	{ key: 'Jumbotron', name: 'The Rise of Jumbotron', link: '^TheRiseofJumbotron', scenes: ['acc06e66-c2d0-4361-b0cd-46246a4c455c'], kinds: ['win', 'ai'], quest: true },
	{ key: 'CrimsonCauldron', name: 'Curse of the Crimson Cauldron', link: '^CrimsonCauldron', scenes: ['949fa41f-4347-45c0-b7ac-489129174045'], kinds: ['win', 'ai'], quest: true },
	{ key: 'IsleOfLostSkulls', name: 'The Isle of Lost Skulls', link: '^IsleOfLostSkulls', scenes: ['7e01cfe0-820a-406f-b1b3-0a5bf575235c'], kinds: ['win', 'ai'], quest: true },
	{ key: 'Crescendo', name: 'Crescendo of the Blood Moon', link: '^Crescendo', scenes: ['49cb8993-a956-43e2-86f4-1318f279b22a'], kinds: ['win', 'ai'], quest: true },
	{ key: 'Clearcut', name: 'Paintball: Clear Cut', link: '^Paintball.Clearcut', scenes: ['380d18b5-de9c-49f3-80f7-f4a95c1de161'], kinds: ['games', 'win'] },
	{ key: 'River', name: 'Paintball: River', link: '^Paintball.River', scenes: ['e122fe98-e7db-49e8-a1b1-105424b6e1f0'], kinds: ['games', 'win'] },
	{ key: 'Homestead', name: 'Paintball: Homestead', link: '^Paintball.Homestead', scenes: ['a785267d-c579-42ea-be43-fec1992d1ca7'], kinds: ['games', 'win'] },
	{ key: 'Quarry', name: 'Paintball: Quarry', link: '^Paintball.Quarry', scenes: ['ff4c6427-7079-4f59-b22a-69b089420827'], kinds: ['games', 'win'] },
	{ key: 'Spillway', name: 'Paintball: Spillway', link: '^Paintball.Spillway', scenes: ['58763055-2dfb-4814-80b8-16fac5c85709'], kinds: ['games', 'win'] },
	{ key: 'Dodgeball', name: 'Dodgeball', link: '^Dodgeball', scenes: ['3d474b26-26f7-45e9-9a36-9b02847d5e6f'], kinds: ['games', 'win'] },
	{ key: 'Soccer', name: 'Soccer', link: '^Soccer', scenes: ['6d5eea4b-f069-4ed0-9916-0e2f07df0d03'], kinds: ['games', 'win'] },
	{ key: 'Hangar', name: 'Laser Tag: Hangar', link: '^LaserTag.Hangar', scenes: ['239e676c-f12f-489f-bf3a-d4c383d692c3'], kinds: ['games', 'win'] },
	{ key: 'CyberJunkCity', name: 'Laser Tag: CyberJunk City', link: '^LaserTag.CyberJunkCity', scenes: ['9d6456ce-6264-48b4-808d-2d96b3d91038'], kinds: ['games', 'win'] },
	{ key: 'Paddleball', name: 'Paddleball', link: '^Paddleball', scenes: ['d89f74fa-d51e-477a-a425-025a891dd499'], kinds: ['games', 'win'] },
	{ key: 'FrontierSolos', name: 'Rec Royale: Solos', link: '^RecRoyaleSolos', scenes: ['b010171f-4875-4e89-baba-61e878cd41e1'], kinds: ['games', 'win'] },
	{ key: 'FrontierSquads', name: 'Rec Royale: Squads', link: '^RecRoyaleSquads', scenes: ['253fa009-6e65-4c90-91a1-7137a56a267f'], kinds: ['games', 'win'] },
	{ key: 'Bowling', name: 'Bowling', link: '^Bowling', scenes: ['ae929543-9a07-41d5-8ee9-dbbee8c36800'], kinds: ['games'] },
	{ key: 'DiscGolfLake', name: 'Disc Golf: Lake', link: '^DiscGolfLake', scenes: ['f6f7256c-e438-4299-b99e-d20bef8cf7e0'], kinds: ['games'] },
	{ key: 'DiscGolfPropulsion', name: 'Disc Golf: Propulsion', link: '^DiscGolfPropulsion', scenes: ['d9378c9f-80bc-46fb-ad1e-1bed8a674f55'], kinds: ['games'] },
	{ key: 'Charades', name: 'Charades', link: null, scenes: ['a673712c-877f-4749-b69a-4a4c6310d545', '4078dfed-24bb-4db7-863f-578ba48d726b'], kinds: ['games'] },
	{ key: 'StuntRunner', name: 'Stunt Runner', link: '^StuntRunner', scenes: ['b7281665-a715-4051-826b-8e08e69c6172'], kinds: ['games'] },
]

// Every (room, kind) pair; the place in this list (from 1) is the challenge's id, the same every week.
const CANDIDATES = ROOMS.flatMap((room) => room.kinds.map((kind) => ({ kind, room }))).map((c, i) => ({ ...c, challengeId: i + 1 }))

export const weekIndex = (at = new Date()) => Math.floor((at.getTime() - ROTATION_EPOCH_MS) / WEEK_MS)
export const weekMapId = (at = new Date()) => CHALLENGE_MAP_ID_BASE + weekIndex(at)

/** mulberry32: a small seeded PRNG, so a week comes out the same everywhere. */
function mulberry32(seed) {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}
const seedFor = (mapId, salt) => Math.imul(mapId ^ salt, 2654435761) >>> 0

function shuffle(items, random) {
	const out = [...items]
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1))
		;[out[i], out[j]] = [out[j], out[i]]
	}
	return out
}

const sceneNode = (scenes) => ({ ct: 7, vs: scenes.map((l) => ({ l })) })

/** The rule tree the client evaluates: finish games in a room, win one, or defeat enemies in it. */
const defaultCount = (kind) => (kind === 'games' ? GAMES_TARGET : kind === 'ai' ? AI_TARGET : 1)

function configFor(kind, room, count = defaultCount(kind)) {
	const scene = sceneNode(room.scenes)
	if (kind === 'games') return { ct: 1, ipc: false, ctc: [{ ct: 0, ipc: false, wc: [{ ct: 6, vs: [EVENT_GAME_END] }, scene] }], t: count }
	if (kind === 'win') return { ct: 0, ipc: false, wc: [{ ct: 6, vs: [EVENT_GAME_END] }, { ct: 9, vs: [true], v: 'won' }, scene] }
	return { ct: 1, ipc: false, ctc: [{ ct: 0, ipc: false, wc: [{ ct: 6, vs: [EVENT_ELIMINATED_AI] }, scene] }], t: count }
}

function copyFor(kind, room, plain = false, count = defaultCount(kind)) {
	const where = plain ? room.name : room.link ?? room.name
	const games = count === 1 ? 'game' : 'games'
	if (kind === 'games') return { Description: `Complete ${count} ${games} in ${where}`, Tooltip: `Play ${count} ${games} of ${room.name} through to the end. Winning is optional.` }
	if (kind === 'win') {
		return room.quest
			? { Description: plain ? `Complete ${room.name}` : `Complete the ${where} quest`, Tooltip: `See ${room.name} through to a win.` }
			: { Description: `Win a game in ${where}`, Tooltip: `Come out on top of a game of ${room.name}.` }
	}
	const enemies = count === 1 ? 'enemy' : 'enemies'
	return { Description: `Defeat ${count} ${enemies} in ${where}`, Tooltip: `Take out ${count} ${enemies} in ${room.name}. They don't have to be in one run.` }
}

const nameFor = (kind, room, count = defaultCount(kind)) => (kind === 'games' ? `Complete${count}Games${room.key}` : kind === 'win' ? `Win${room.key}` : `Defeat${count}AI${room.key}`)

/** One challenge as the week serves it. */
const toChallenge = ({ challengeId, kind, room }, count = defaultCount(kind)) => ({
	ChallengeId: challengeId, Name: nameFor(kind, room, count), Config: JSON.stringify(configFor(kind, room, count)), ...copyFor(kind, room, false, count), Complete: false,
})

/** Five challenges: no room twice, and no more than two of one kind (relaxed only if it must be). */
function pickChallenges(random) {
	const picked = []
	const rooms = new Set()
	const kinds = new Map()
	const shuffled = shuffle(CANDIDATES, random)
	for (const pass of [0, 1]) {
		for (const c of shuffled) {
			if (picked.length === CHALLENGES_PER_WEEK) break
			if (rooms.has(c.room.key)) continue
			if (pass === 0 && (kinds.get(c.kind) ?? 0) >= MAX_PER_KIND) continue
			picked.push(c)
			rooms.add(c.room.key)
			kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1)
		}
	}
	return picked.map((c) => toChallenge(c))
}

const MAX_COUNT = 100
/** The panel's picks ([{ id, count }]) that still name a challenge, with counts in range. */
function chosenChallenges() {
	const list = getSetting('weeklyChallenge')?.challenges
	if (!Array.isArray(list)) return null
	const seen = new Set()
	const out = []
	for (const pick of list) {
		const c = CANDIDATES[Number(pick?.id) - 1]
		if (!c || seen.has(c.challengeId)) continue
		seen.add(c.challengeId)
		const count = c.kind === 'win' ? 1 : Math.min(Math.max(Number.parseInt(pick.count, 10) || defaultCount(c.kind), 1), MAX_COUNT)
		out.push({ c, count })
	}
	return out.length ? out.slice(0, CHALLENGES_PER_WEEK) : null
}

/** This week's challenges: the panel's picks, or five chosen by the week. */
function weekChallenges(mapId) {
	const chosen = chosenChallenges()
	return chosen ? chosen.map(({ c, count }) => toChallenge(c, count)) : pickChallenges(mulberry32(seedFor(mapId, 0)))
}

/** Every challenge the panel can pick from. */
export const challengeOptions = () => CANDIDATES.map((c) => ({
	id: c.challengeId, kind: c.kind, room: c.room.name, quest: !!c.room.quest, description: copyFor(c.kind, c.room, true).Description, defaultCount: defaultCount(c.kind),
}))

// ---- the reward ----

export function challengeSettings() {
	const s = getSetting('weeklyChallenge') ?? {}
	const required = Number.isInteger(s.required) ? Math.min(Math.max(s.required, 1), CHALLENGES_PER_WEEK) : 3
	return { reward: s.reward ?? null, required, challenges: Array.isArray(s.challenges) ? s.challenges : null }
}

/** The catalog entry a reward names ({ kind: 'avatar' | 'equipment', key }), or null. */
function catalogItem(reward) {
	if (!reward) return null
	if (reward.kind === 'avatar') return catalog.avatarItems.find((i) => i.AvatarItemDesc === reward.key) ?? null
	if (reward.kind === 'equipment') return catalog.equipment.find((i) => i.ModificationGuid === reward.key) ?? null
	return null
}

/** This week's reward as { kind, key, name, item, random }: the panel's pick, or a skin chosen by the week. */
export function weeklyReward(mapId = weekMapId()) {
	const set = challengeSettings().reward
	const item = catalogItem(set)
	if (item) return { kind: set.kind, key: set.kind === 'avatar' ? item.AvatarItemDesc : item.ModificationGuid, name: item.FriendlyName, item, random: false }
	const pool = catalog.equipment
	if (!pool.length) return null
	const pick = pool[Math.floor(mulberry32(seedFor(mapId, 0x9e3779b9))() * pool.length)]
	return { kind: 'equipment', key: pick.ModificationGuid, name: pick.FriendlyName, item: pick, random: true }
}

const rarityOf = (item) => (Number.isInteger(item?.Rarity) && item.Rarity >= 0 ? item.Rarity : FALLBACK_RARITY)

/** The reward in the shape the week's Gift block takes. */
function giftBlock(reward) {
	const avatar = reward?.kind === 'avatar'
	return {
		GiftDropId: 0, AvatarItemDesc: avatar ? reward.key : '', AvatarItemType: avatar ? reward.item.AvatarItemType ?? 0 : 0, ConsumableItemDesc: '',
		EquipmentPrefabName: !avatar && reward ? reward.item.PrefabName : '', EquipmentModificationGuid: !avatar && reward ? reward.key : '',
		StorefrontType: 0, Xp: 0, Level: 0, GiftContext: 0, GiftRarity: rarityOf(reward?.item),
	}
}

/** The reward as a store gift drop, for handing over. */
function rewardDrop(reward) {
	const avatar = reward.kind === 'avatar'
	return {
		FriendlyName: reward.name, Tooltip: reward.item.Tooltip ?? '', ConsumableItemDesc: '',
		AvatarItemDesc: avatar ? reward.key : '', AvatarItemType: avatar ? reward.item.AvatarItemType ?? 0 : null,
		EquipmentPrefabName: avatar ? '' : reward.item.PrefabName, EquipmentModificationGuid: avatar ? '' : reward.key,
		Rarity: rarityOf(reward.item), Context: 0, Currency: 0, CurrencyType: 0,
	}
}

const ownsReward = (accountId, reward) => reward.kind === 'avatar'
	? ownedAvatarItems(accountId).some((i) => i.AvatarItemDesc === reward.key)
	: ownedEquipment(accountId).some((e) => e.ModificationGuid === reward.key)

// ---- the week, and each player's progress ----

function statuses(accountId, mapId) {
	const rows = db.prepare('SELECT challenge_id, complete, config FROM challenge_status WHERE account_id = ? AND challenge_map_id = ?').all(accountId, mapId)
	return new Map(rows.map((r) => [r.challenge_id, { complete: r.complete === 1, config: r.config }]))
}

function sameTarget(stored, authored) {
	try { return JSON.parse(stored).t === JSON.parse(authored).t } catch { return false }
}

const isoNoZone = (ms) => new Date(ms).toISOString().slice(0, 19)

/** The week as GET /api/challenge/v2/getCurrent serves it, with this player's progress if there is one. */
export function currentWeek(accountId = null, at = new Date()) {
	const index = weekIndex(at)
	const mapId = CHALLENGE_MAP_ID_BASE + index
	const start = ROTATION_EPOCH_MS + index * WEEK_MS
	const reward = weeklyReward(mapId)
	const mine = accountId === null ? new Map() : statuses(accountId, mapId)
	return {
		ChallengeMapId: mapId,
		CompletedRequired: false,
		StartAt: isoNoZone(start),
		EndAt: isoNoZone(start + WEEK_MS),
		ServerTime: at.toISOString().slice(0, -1) + '0000Z',
		Challenges: weekChallenges(mapId).map((c) => {
			const s = mine.get(c.ChallengeId)
			if (!s) return c
			// the player's running counts, unless the panel has changed how many it takes since
			return { ...c, Complete: s.complete, Config: s.config && sameTarget(s.config, c.Config) ? s.config : c.Config }
		}),
		Gift: giftBlock(reward),
		FallbackGiftName: FALLBACK_NAME,
		ChallengeThemeString: reward?.name ?? '',
	}
}

/**
 * A progress report from the client. Completion sticks for the week; a report with no tree keeps the
 * stored one. Hands over the reward when this report finishes enough of the week. Returns the row.
 */
export function recordProgress(accountId, { challengeMapId, challengeId, complete, config }) {
	if (!challengeId) return { complete, config }
	const row = db.prepare(`INSERT INTO challenge_status (account_id, challenge_id, challenge_map_id, complete, config, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (account_id, challenge_id) DO UPDATE SET
			complete = CASE WHEN challenge_status.challenge_map_id = excluded.challenge_map_id THEN MAX(challenge_status.complete, excluded.complete) ELSE excluded.complete END,
			config = CASE WHEN challenge_status.challenge_map_id = excluded.challenge_map_id THEN COALESCE(excluded.config, challenge_status.config) ELSE excluded.config END,
			challenge_map_id = excluded.challenge_map_id,
			updated_at = excluded.updated_at
		RETURNING complete, config`).get(accountId, challengeId, challengeMapId, complete ? 1 : 0, config, now())
	const stored = { complete: row.complete === 1, config: row.config }
	if (stored.complete && challengeMapId === weekMapId()) awardIfEarned(accountId)
	return stored
}

/** The week's reward, once, to a player who has finished enough of this week's challenges. */
export function awardIfEarned(accountId, at = new Date()) {
	try {
		const week = currentWeek(accountId, at)
		const done = week.Challenges.filter((c) => c.Complete).length
		if (done < Math.min(challengeSettings().required, week.Challenges.length)) return null
		const claimed = db.prepare(`INSERT INTO challenge_gift (account_id, challenge_map_id, granted_at) VALUES (?, ?, ?)
			ON CONFLICT (account_id, challenge_map_id) DO NOTHING RETURNING granted_at`).get(accountId, week.ChallengeMapId, now())
		if (!claimed) return null
		const reward = weeklyReward(week.ChallengeMapId)
		const duplicate = !reward || ownsReward(accountId, reward)
		const fallback = { FriendlyName: FALLBACK_NAME, IsQuery: true, Rarity: FALLBACK_RARITY, Context: 0, Currency: FALLBACK_TOKENS, CurrencyType: 2 }
		const granted = grantGiftDrop(accountId, duplicate ? fallback : rewardDrop(reward), GIFT_MESSAGE, { fromPlayerId: COACH })
		// a box with nothing left to roll is tokens instead
		if (duplicate && granted.drop === fallback) credit(accountId, FALLBACK_TOKENS)
		db.prepare('UPDATE challenge_gift SET gift_id = ? WHERE account_id = ? AND challenge_map_id = ?').run(granted.id, accountId, week.ChallengeMapId)
		pushGift(accountId, granted.id, granted.content)
		say('challenge', `account ${accountId} finished the weekly challenge: ${duplicate ? FALLBACK_NAME : reward.name}`)
		return granted
	} catch (err) {
		say('ERROR', 'weekly challenge reward for account ' + accountId + ': ' + (err.stack ?? err))
		return null
	}
}

/** For the panel: the week, its reward, the setting, and who has finished it. */
export function challengeOverview(at = new Date()) {
	const week = currentWeek(null, at)
	const reward = weeklyReward(week.ChallengeMapId)
	const finished = db.prepare(`SELECT g.account_id, g.granted_at, a.username, a.display_name FROM challenge_gift g LEFT JOIN accounts a ON a.id = g.account_id
		WHERE g.challenge_map_id = ? ORDER BY g.granted_at`).all(week.ChallengeMapId)
	const started = db.prepare('SELECT COUNT(DISTINCT account_id) AS n FROM challenge_status WHERE challenge_map_id = ?').get(week.ChallengeMapId).n
	return {
		week: { mapId: week.ChallengeMapId, startAt: week.StartAt + 'Z', endAt: week.EndAt + 'Z', challenges: week.Challenges.map((c) => {
			const { kind, room } = CANDIDATES[c.ChallengeId - 1]
			const count = JSON.parse(c.Config).t ?? 1
			return { id: c.ChallengeId, count, description: copyFor(kind, room, true, count).Description, tooltip: c.Tooltip }
		}) },
		chosen: chosenChallenges() !== null,
		options: challengeOptions(),
		reward: reward ? { kind: reward.kind, key: reward.key, name: reward.name, random: reward.random } : null,
		required: challengeSettings().required,
		started,
		finished: finished.map((f) => ({ id: f.account_id, username: f.username, displayName: f.display_name, at: f.granted_at })),
	}
}

/** Sets the reward ({ kind, key } or null for a random skin each week) and how many challenges earn it. */
export function saveChallengeSettings({ reward, required, challenges }) {
	const next = { ...challengeSettings() }
	if (reward !== undefined) {
		if (reward === null) next.reward = null
		else {
			const item = catalogItem(reward)
			if (!item) return { error: 'Pick a piece of clothing or an equipment skin from the list.' }
			next.reward = { kind: reward.kind, key: reward.key }
		}
	}
	if (challenges !== undefined) {
		if (challenges === null) next.challenges = null
		else {
			if (!Array.isArray(challenges) || !challenges.length) return { error: 'Pick at least one challenge, or go back to random ones.' }
			if (challenges.length > CHALLENGES_PER_WEEK) return { error: `Up to ${CHALLENGES_PER_WEEK} challenges a week.` }
			const ids = challenges.map((c) => Number(c?.id))
			if (ids.some((id) => !CANDIDATES[id - 1])) return { error: 'One of those challenges is unknown.' }
			if (new Set(ids).size !== ids.length) return { error: 'The same challenge is in there twice.' }
			const counts = challenges.map((c) => (c?.count === undefined || c?.count === '' ? null : Number(c.count)))
			if (counts.some((n) => n !== null && (!Number.isInteger(n) || n < 1 || n > MAX_COUNT))) return { error: `Counts are whole numbers from 1 to ${MAX_COUNT}.` }
			next.challenges = challenges.map((c, i) => ({ id: ids[i], ...(counts[i] !== null ? { count: counts[i] } : {}) }))
		}
	}
	if (required !== undefined) {
		const n = Number(required)
		if (!Number.isInteger(n) || n < 1 || n > CHALLENGES_PER_WEEK) return { error: `How many challenges earn it: 1 to ${CHALLENGES_PER_WEEK}.` }
		next.required = n
	}
	setSetting('weeklyChallenge', next)
	return { ok: true }
}
