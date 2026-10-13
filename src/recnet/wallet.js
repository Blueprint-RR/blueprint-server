// The economy's foundation: token balances, what a player owns (avatar items, equipment skins,
// consumables, custom avatar items), gift boxes, saved outfits, wishlists and influencer support.
// Ported from RecFlare's econ worker and its balance, inventory, equipment, consumables, gifts, outfits
// and wishlist modules (MIT, djdevin).
//
// The helpers here (credit, spend, grantItem, createGift...) are what the store and rewards build on.
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { say } from '../log.js'
import { accountData, getAccount, mergeAccountData } from '../accounts.js'
import { staticJson } from '../config.js'
import { db, getSetting, now } from '../db.js'
import { field, requireAccount } from './common.js'
import { connectedAccountIds, notifyPlayer, notifyPlayers } from './notify.js'
import { catalog, hasDevLocker, removedKeys } from './catalog.js'
import { toCustomItem } from './customitems.js'

export const wallet = Router()

export const CURRENCY = { LaserTagTickets: 0, RecCenterTokens: 2, LostSkullsGold: 3, DraculaSilver: 4, RecRoyaleSeason1: 5 }
const SPENDABLE = Object.values(CURRENCY)
export const ALL_PLATFORMS = -2
const NOTIFY = { BalanceUpdate: 61, BalancePurchase: 62, ConsumableAdded: 70, ConsumableRemoved: 71, GiftReceived: 31 }

const defaultAvatarItems = staticJson('default-avatar-items.json')

// ---- balances ----

/** The first read of a player's balance sets it up with the starting tokens. */
function ensureBalances(accountId) {
	db.prepare('INSERT OR IGNORE INTO balances (account_id, currency_type, amount) VALUES (?, ?, ?)')
		.run(accountId, CURRENCY.RecCenterTokens, Number(getSetting('startingTokens')) || 0)
}

export function balanceOf(accountId, currencyType = CURRENCY.RecCenterTokens) {
	ensureBalances(accountId)
	return db.prepare('SELECT amount FROM balances WHERE account_id = ? AND currency_type = ?').get(accountId, currencyType)?.amount ?? 0
}

/** Adds to a balance and tells the player's game. Returns the new balance. */
export function credit(accountId, amount, currencyType = CURRENCY.RecCenterTokens) {
	if (!Number.isInteger(amount) || amount <= 0) throw new Error('credit: amount must be a positive integer')
	ensureBalances(accountId)
	db.prepare(`INSERT INTO balances (account_id, currency_type, amount) VALUES (?, ?, ?)
		ON CONFLICT(account_id, currency_type) DO UPDATE SET amount = MIN(amount + excluded.amount, 2147483647)`).run(accountId, currencyType, amount) // the game's balances are 32-bit
	const balance = balanceOf(accountId, currencyType)
	notifyPlayer(accountId, NOTIFY.BalanceUpdate, { Balance: balance, CurrencyType: currencyType, Platform: ALL_PLATFORMS })
	return balance
}

/** Takes from a balance if there is enough. True if it was paid. */
export function spend(accountId, amount, currencyType = CURRENCY.RecCenterTokens) {
	if (!Number.isInteger(amount) || amount <= 0) throw new Error('spend: amount must be a positive integer')
	ensureBalances(accountId)
	return db.prepare('UPDATE balances SET amount = amount - ? WHERE account_id = ? AND currency_type = ? AND amount >= ?')
		.run(amount, accountId, currencyType, amount).changes > 0
}

/** Sets a balance outright (the panel's token editor) and tells the player's game. */
export function setBalance(accountId, amount, currencyType = CURRENCY.RecCenterTokens) {
	ensureBalances(accountId)
	db.prepare(`INSERT INTO balances (account_id, currency_type, amount) VALUES (?, ?, ?)
		ON CONFLICT(account_id, currency_type) DO UPDATE SET amount = excluded.amount`).run(accountId, currencyType, amount)
	notifyPlayer(accountId, NOTIFY.BalanceUpdate, { Balance: amount, CurrencyType: currencyType, Platform: ALL_PLATFORMS })
}

/** Tells the player's game what their balance really is. */
export function pushBalance(accountId, currencyType = CURRENCY.RecCenterTokens) {
	notifyPlayer(accountId, NOTIFY.BalanceUpdate, { Balance: balanceOf(accountId, currencyType), CurrencyType: currencyType, Platform: ALL_PLATFORMS })
}

/** Tells the player's game a purchase moved their balance (so it animates the change). */
export function pushPurchase(accountId, delta, currencyType = CURRENCY.RecCenterTokens) {
	notifyPlayer(accountId, NOTIFY.BalancePurchase, { BalanceAddType: 1400, Delta: delta, Balance: balanceOf(accountId, currencyType), Platform: ALL_PLATFORMS, CurrencyType: currencyType })
}

// ---- owned things ----

export const ownedAvatarItems = (accountId) =>
	db.prepare('SELECT data FROM owned_avatar_items WHERE account_id = ? ORDER BY avatar_item_desc').all(accountId).map((r) => JSON.parse(r.data))
		.filter((i) => !removedKeys.avatar.has(i.AvatarItemDesc)) // (taken out of the game in the panel: kept, not shown)

export function grantItem(accountId, item) {
	db.prepare(`INSERT INTO owned_avatar_items (account_id, avatar_item_desc, data) VALUES (?, ?, ?)
		ON CONFLICT(account_id, avatar_item_desc) DO UPDATE SET data = excluded.data`).run(accountId, item.AvatarItemDesc, JSON.stringify(item))
}

// What a player owns is saved as it was when they got it. A skin can change afterwards (a custom skin renamed or
// moved to another item in the panel), so what the catalogue says now wins: otherwise the game files it under the
// old item with the old name.
export function ownedEquipment(accountId) {
	const now = new Map(catalog.equipment.map((e) => [e.ModificationGuid, e]))
	return db.prepare('SELECT data FROM owned_equipment WHERE account_id = ? ORDER BY modification_guid').all(accountId).filter((r) => !removedKeys.equipment.has(JSON.parse(r.data).ModificationGuid)).map((r) => {
		const owned = JSON.parse(r.data), live = now.get(owned.ModificationGuid)
		return live ? { ...owned, PrefabName: live.PrefabName, FriendlyName: live.FriendlyName, Tooltip: live.Tooltip ?? owned.Tooltip, Rarity: live.Rarity ?? owned.Rarity } : owned
	})
}

/** Grants an equipment skin, keeping whether the player had it favourited. */
export function grantEquipment(accountId, equipment) {
	const had = db.prepare('SELECT data FROM owned_equipment WHERE account_id = ? AND modification_guid = ?').get(accountId, equipment.ModificationGuid)
	const favorited = had ? JSON.parse(had.data).Favorited === true : false
	db.prepare(`INSERT INTO owned_equipment (account_id, modification_guid, data) VALUES (?, ?, ?)
		ON CONFLICT(account_id, modification_guid) DO UPDATE SET data = excluded.data`).run(accountId, equipment.ModificationGuid, JSON.stringify({ ...equipment, Favorited: favorited }))
}

export function grantCustomItem(accountId, customAvatarItemId) {
	db.prepare('INSERT OR IGNORE INTO owned_custom_items (account_id, custom_avatar_item_id, acquired_at) VALUES (?, ?, ?)').run(accountId, customAvatarItemId, now())
}

export const ownsCustomItem = (accountId, id) =>
	!!db.prepare('SELECT 1 FROM owned_custom_items WHERE account_id = ? AND lower(custom_avatar_item_id) = lower(?)').get(accountId, id)

/** A new stack of a consumable; returns its id. */
export function grantConsumable(accountId, desc, count) {
	return Number(db.prepare('INSERT INTO consumables (account_id, consumable_item_desc, count, created_at) VALUES (?, ?, ?, ?)').run(accountId, desc, count, now()).lastInsertRowid)
}

export const consumableCount = (accountId, desc) =>
	db.prepare('SELECT COALESCE(SUM(count), 0) AS n FROM consumables WHERE account_id = ? AND consumable_item_desc = ?').get(accountId, desc).n

/** The player's consumables, one entry per kind with every stack's id. */
function consumablesOf(accountId) {
	const byDesc = new Map()
	for (const r of db.prepare('SELECT * FROM consumables WHERE account_id = ? ORDER BY id').all(accountId)) {
		const entry = byDesc.get(r.consumable_item_desc)
		if (!entry) {
			byDesc.set(r.consumable_item_desc, {
				Ids: [r.id], CreatedAts: [r.created_at], ConsumableItemDesc: r.consumable_item_desc, Count: r.count, InitialCount: r.count,
				IsActive: false, ActiveDurationMinutes: 0, IsTransferable: false,
			})
		} else {
			entry.Ids.push(r.id)
			entry.CreatedAts.push(r.created_at)
			entry.Count += r.count
			entry.InitialCount += r.count
		}
	}
	return [...byDesc.values()]
}

// ---- gifts ----

/** Puts a gift box in the player's inbox. Its contents should already have been granted. Returns its id. */
export function createGift(accountId, content) {
	return Number(db.prepare('INSERT INTO gifts (account_id, data, created_at) VALUES (?, ?, ?)').run(accountId, JSON.stringify(content), now()).lastInsertRowid)
}

const giftsOf = (accountId) =>
	db.prepare('SELECT * FROM gifts WHERE account_id = ? ORDER BY id').all(accountId).map((r) => ({ ...JSON.parse(r.data), Id: r.id, CreatedAt: r.created_at }))

/** Shows a gift box arriving in the player's game right away. */
/**
 * Shows a gift box in the player's game now. The item is already theirs; a box shown live is taken off
 * their gift list too (after a few seconds), since the game doesn't mark a live box opened and would show it again later.
 * Someone not in the game isn't sent anything: they find the box in their gift list at login.
 */
const LIVE_GIFT_GRACE_MS = 10_000
export function pushGift(accountId, giftId, content) {
	if (!connectedAccountIds().includes(accountId)) return
	// taken off the list a little later: right after the live box the game may still read the list once
	if (giftId) setTimeout(() => db.prepare('DELETE FROM gifts WHERE id = ? AND account_id = ?').run(giftId, accountId), LIVE_GIFT_GRACE_MS).unref()
	// what opening the box would have told the game
	if (content.ConsumableItemDesc) {
		notifyPlayers([accountId], NOTIFY.ConsumableAdded, {
			Id: content.ConsumableMappingId ?? 0, ConsumableItemDesc: content.ConsumableItemDesc, CreatedAt: now(), Count: content.ConsumableCount,
			InitialCount: content.ConsumablePreExistingCount ?? 0, IsActive: false, ActiveDurationMinutes: 0, IsTransferable: false,
		})
	}
	notifyPlayers([accountId], NOTIFY.GiftReceived, {
		Id: giftId, FromGiftDropId: 0, FromPlayerId: content.FromPlayerId ?? 1, ConsumableItemDesc: content.ConsumableItemDesc, AvatarItemDesc: content.AvatarItemDesc,
		AvatarItemType: content.AvatarItemType, CustomAvatarItemId: content.CustomAvatarItemId ?? undefined, EquipmentPrefabName: content.EquipmentPrefabName,
		EquipmentModificationGuid: content.EquipmentModificationGuid, CurrencyType: content.CurrencyType, Currency: content.Currency, Xp: content.Xp, Level: 0,
		Platform: -1, PlatformsToSpawnOn: -1, BalanceType: ALL_PLATFORMS, GiftContext: content.GiftContext ?? 0, GiftRarity: content.GiftRarity, Message: content.Message,
	})
}

// ---- routes: what the player has ----

wallet.get('/api/storefronts/v4/balance/:currencyType', requireAccount, (req, res) => {
	const currencyType = Number.parseInt(req.params.currencyType, 10)
	if (Number.isNaN(currencyType)) return res.status(400).end()
	const amount = SPENDABLE.includes(currencyType) ? balanceOf(req.accountId, currencyType) : 0
	res.json([{ CurrencyType: currencyType, Platform: ALL_PLATFORMS, Balance: amount }])
})

/** The camelCase projection /api/avatar/v4/items serves. */
const toV4 = (item) => ({
	avatarItemId: typeof item.AvatarItemId === 'number' ? item.AvatarItemId : 0, avatarItemDesc: String(item.AvatarItemDesc ?? ''),
	friendlyName: String(item.FriendlyName ?? ''), tooltip: String(item.Tooltip ?? ''), tagList: String(item.TagList ?? ''),
	avatarItemType: typeof item.AvatarItemType === 'number' ? item.AvatarItemType : 0, rarity: typeof item.Rarity === 'number' ? item.Rarity : 0,
	isBaseAvatarItem: item.IsBaseAvatarItem === true,
})

// Everything the player can wear: what they own, then the defaults everyone has.
wallet.get('/api/avatar/v4/items', requireAccount, (req, res) => {
	const items = [...ownedAvatarItems(req.accountId), ...defaultAvatarItems]
	if (hasDevLocker(req.accountId)) {
		const have = new Set(items.map((i) => i.AvatarItemDesc))
		for (const i of catalog.avatarItems) if (!have.has(i.AvatarItemDesc)) items.push({ ...i, PlatformMask: -1 })
	}
	res.json(items.map(toV4))
})

// Custom avatar items they bought, plus the ones they made.
wallet.get('/econ/customAvatarItems/v1/owned', requireAccount, (req, res) => {
	const items = db.prepare(`SELECT i.data FROM custom_avatar_items i LEFT JOIN owned_custom_items o ON o.custom_avatar_item_id = i.id AND o.account_id = ?
		WHERE o.account_id IS NOT NULL OR i.creator_id = ? ORDER BY COALESCE(o.acquired_at, i.created_at), i.id`).all(req.accountId, req.accountId)
		.map(toCustomItem)
	res.json({ Results: items, TotalResults: items.length })
})

wallet.get('/api/equipment/v2/getUnlocked', requireAccount, (req, res) => {
	const owned = ownedEquipment(req.accountId)
	if (hasDevLocker(req.accountId)) {
		const have = new Set(owned.map((e) => e.ModificationGuid))
		for (const e of catalog.equipment) if (!have.has(e.ModificationGuid)) owned.push({ ...e, PlatformMask: -1, Favorited: false })
	}
	res.json(owned)
})

// Favouriting equipment: the client sends the entries it changed (PUT or POST, same body).
wallet.all('/api/equipment/v1/update', requireAccount, (req, res) => {
	if (!Array.isArray(req.body)) return res.status(400).end()
	for (const e of req.body) {
		if (!e || typeof e !== 'object' || typeof e.ModificationGuid !== 'string' || !e.ModificationGuid) continue
		let row = db.prepare('SELECT data FROM owned_equipment WHERE account_id = ? AND modification_guid = ?').get(req.accountId, e.ModificationGuid)
		if (!row && hasDevLocker(req.accountId)) {
			// favouriting a devlocker skin keeps it as really owned, so the favourite sticks
			const skin = catalog.equipment.find((c) => c.ModificationGuid === e.ModificationGuid)
			if (skin) {
				grantEquipment(req.accountId, { ...skin, PlatformMask: -1 })
				row = db.prepare('SELECT data FROM owned_equipment WHERE account_id = ? AND modification_guid = ?').get(req.accountId, e.ModificationGuid)
			}
		}
		if (!row) continue
		db.prepare('UPDATE owned_equipment SET data = ? WHERE account_id = ? AND modification_guid = ?')
			.run(JSON.stringify({ ...JSON.parse(row.data), Favorited: e.Favorited === true }), req.accountId, e.ModificationGuid)
	}
	res.status(200).end()
})

// Devlocker consumables: one stack of 999 of every kind, never really stored, so switching devlocker off
// takes them away again. Their ids sit far above any real stack's; using one doesn't run it down.
const DEVLOCKER_STACK_BASE = 1_900_000_000
const DEVLOCKER_COUNT = 999
const isDevLockerStack = (id) => id >= DEVLOCKER_STACK_BASE && id < DEVLOCKER_STACK_BASE + catalog.consumables.length

wallet.get('/api/consumables/v2/getUnlocked', requireAccount, (req, res) => {
	const list = consumablesOf(req.accountId).filter((c) => !removedKeys.consumable.has(c.ConsumableItemDesc))
	if (hasDevLocker(req.accountId)) {
		const at = new Date(0).toISOString()
		catalog.consumables.forEach((c, i) => {
			const entry = list.find((e) => e.ConsumableItemDesc === c.ConsumableItemDesc)
			if (entry) {
				entry.Ids.push(DEVLOCKER_STACK_BASE + i)
				entry.CreatedAts.push(at)
				entry.Count += DEVLOCKER_COUNT
				entry.InitialCount += DEVLOCKER_COUNT
			} else {
				list.push({
					Ids: [DEVLOCKER_STACK_BASE + i], CreatedAts: [at], ConsumableItemDesc: c.ConsumableItemDesc, Count: DEVLOCKER_COUNT,
					InitialCount: DEVLOCKER_COUNT, IsActive: false, ActiveDurationMinutes: 0, IsTransferable: false,
				})
			}
		})
	}
	res.json(list)
})

// Using some of a stack (JSON { Id, DeltaCount }). An emptied stack goes, and the game is told.
wallet.post('/api/consumables/v1/consume', requireAccount, (req, res) => {
	const id = typeof req.body?.Id === 'number' ? req.body.Id : NaN
	const delta = typeof req.body?.DeltaCount === 'number' ? req.body.DeltaCount : 1
	if (isDevLockerStack(id) && hasDevLocker(req.accountId)) return res.json({ error: '', success: true, value: null })
	const row = Number.isNaN(id) || delta <= 0 ? null : db.prepare('SELECT * FROM consumables WHERE id = ? AND account_id = ?').get(id, req.accountId)
	if (row) {
		const remaining = row.count - delta
		if (remaining > 0) db.prepare('UPDATE consumables SET count = ? WHERE id = ?').run(remaining, id)
		else db.prepare('DELETE FROM consumables WHERE id = ?').run(id)
		notifyPlayer(req.accountId, NOTIFY.ConsumableRemoved, {
			Id: id, ConsumableItemDesc: row.consumable_item_desc, CreatedAt: row.created_at, Count: Math.max(remaining, 0), InitialCount: row.count,
			IsActive: false, ActiveDurationMinutes: 0, IsTransferable: false,
		})
	}
	res.json({ error: '', success: true, value: null })
})

// Turning a consumable on (a boost with a timer). Nothing times them yet, so it is accepted and dropped.
wallet.post('/api/consumables/v1/updateActive', requireAccount, (_req, res) => res.status(200).end())

// ---- gifts ----

wallet.get('/api/avatar/v2/gifts', requireAccount, (req, res) => res.json(giftsOf(req.accountId)))

// Opening a gift box clears it. A consumable in it is announced so the game adds it to the inventory.
wallet.post('/api/avatar/v2/gifts/consume', requireAccount, (req, res) => {
	const giftId = Number.parseInt(field(req, 'Id'), 10) || 0
	if (giftId !== 0) {
		const row = db.prepare('SELECT * FROM gifts WHERE id = ?').get(giftId)
		if (row && row.account_id !== req.accountId) return res.status(403).end()
		if (row) {
			db.prepare('DELETE FROM gifts WHERE id = ?').run(giftId)
			const gift = JSON.parse(row.data)
			if (gift.ConsumableItemDesc) {
				notifyPlayer(req.accountId, NOTIFY.ConsumableAdded, {
					Id: gift.ConsumableMappingId ?? 0, ConsumableItemDesc: gift.ConsumableItemDesc, CreatedAt: now(), Count: gift.ConsumableCount,
					InitialCount: gift.ConsumablePreExistingCount ?? 0, IsActive: false, ActiveDurationMinutes: 0, IsTransferable: false,
				})
			}
		}
	}
	res.json({ error: '', success: true, value: null })
})

// ---- saved outfits ----

wallet.get('/api/avatar/v3/saved', requireAccount, (req, res) =>
	res.json(db.prepare('SELECT data FROM outfits WHERE account_id = ? ORDER BY slot').all(req.accountId).map((r) => JSON.parse(r.data))))

/** Stores the posted outfit in its slot; null if the body isn't one. */
function saveOutfit(req) {
	const body = req.body
	if (!body || typeof body !== 'object' || Array.isArray(body) || !Number.isInteger(body.Slot)) return null
	db.prepare('INSERT INTO outfits (account_id, slot, data) VALUES (?, ?, ?) ON CONFLICT(account_id, slot) DO UPDATE SET data = excluded.data')
		.run(req.accountId, body.Slot, JSON.stringify(body))
	return body
}
wallet.post('/api/avatar/v3/saved/set', requireAccount, (req, res) => {
	const outfit = saveOutfit(req)
	if (!outfit) return res.status(400).end()
	res.json(outfit)
})
wallet.post('/api/avatar/v4/saved/set', requireAccount, (req, res) => {
	const outfit = saveOutfit(req)
	if (!outfit) return res.status(400).end()
	res.json({ Success: true, Slot: outfit.Slot })
})

// ---- wishlists ----

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A store item id or a custom avatar item guid, whichever was sent; null for neither. */
function wishTarget(purchasable, custom) {
	const id = String(purchasable ?? '').trim()
	if (/^\d+$/.test(id) && Number(id) > 0) return { purchasable: Number(id), custom: null }
	const guid = String(custom ?? '').trim()
	return GUID.test(guid) ? { purchasable: null, custom: guid.toLowerCase() } : null
}
const wishColumn = (t) => (t.purchasable !== null ? ['purchasable_item_id', t.purchasable] : ['custom_avatar_item_id', t.custom])
const toWish = (r) => ({ WishlistItemId: r.id, AccountId: r.player_id, PurchasableItemId: r.purchasable_item_id ?? 0, CustomAvatarItemId: r.custom_avatar_item_id, CreatedAt: r.created_at })
const wishlistOf = (playerId) => db.prepare('SELECT * FROM wishlist WHERE player_id = ? ORDER BY created_at DESC, id').all(playerId).map(toWish)
const wishEnvelope = (res, value, error) => res.json({ Value: value, Success: error === undefined, Error: error ?? null, error_id: null })
const bodyTarget = (req) => wishTarget(field(req, 'purchasableItemId') || field(req, 'PurchasableItemId'), field(req, 'customAvatarItemId') || field(req, 'CustomAvatarItemId'))

wallet.get('/api/itemWishlists/v1/wishlist/me', requireAccount, (req, res) => res.json(wishlistOf(req.accountId)))
wallet.get('/api/itemWishlists/v1/wishlist/:accountId(\\d+)', requireAccount, (req, res) => res.json(wishlistOf(Number(req.params.accountId))))

wallet.post('/api/itemWishlists/v1/wishlist/add', requireAccount, (req, res) => {
	const target = bodyTarget(req)
	if (!target) return wishEnvelope(res, null, 'No item was specified.')
	const [column, value] = wishColumn(target)
	let row = db.prepare(`SELECT * FROM wishlist WHERE player_id = ? AND ${column} = ?`).get(req.accountId, value)
	if (!row) {
		db.prepare('INSERT OR IGNORE INTO wishlist (id, player_id, purchasable_item_id, custom_avatar_item_id, created_at) VALUES (?, ?, ?, ?, ?)')
			.run(randomUUID(), req.accountId, target.purchasable, target.custom, now())
		row = db.prepare(`SELECT * FROM wishlist WHERE player_id = ? AND ${column} = ?`).get(req.accountId, value)
	}
	wishEnvelope(res, toWish(row))
})

wallet.post('/api/itemWishlists/v1/wishlist/remove', requireAccount, (req, res) => {
	const target = bodyTarget(req)
	if (!target) return wishEnvelope(res, null, 'No item was specified.')
	const [column, value] = wishColumn(target)
	const row = db.prepare(`SELECT * FROM wishlist WHERE player_id = ? AND ${column} = ?`).get(req.accountId, value)
	if (row) db.prepare('DELETE FROM wishlist WHERE id = ?').run(row.id)
	wishEnvelope(res, row ? toWish(row) : null)
})

// Which of these players have the item on their wishlist (gift ideas).
wallet.post('/api/itemWishlists/v1/isonwishlist/bulk', requireAccount, (req, res) => {
	const ids = [req.body?.accountIds, req.body?.AccountIds].flat().filter((v) => v !== undefined)
		.flatMap((v) => String(v).split(',')).map((v) => Number.parseInt(v.trim(), 10)).filter(Number.isInteger)
	const first = (v) => (Array.isArray(v) ? v[0] : v)
	const target = wishTarget(first(req.body?.purchasableItemId ?? req.body?.PurchasableItemId), first(req.body?.customAvatarItemId ?? req.body?.CustomAvatarItemId))
	if (!target || !ids.length) return res.json(ids.map(() => false))
	const [column, value] = wishColumn(target)
	const wished = new Set(db.prepare(`SELECT player_id FROM wishlist WHERE ${column} = ? AND player_id IN (${ids.map(() => '?').join(',')})`).all(value, ...ids).map((r) => r.player_id))
	res.json(ids.map((id) => wished.has(id)))
})

// ---- influencers: creators a player can choose to support ----
// An account is an influencer when its data says isInfluencer (set from the panel's extra data).

const supportedBy = (accountId) => accountData(getAccount(accountId) ?? {}).supportedInfluencerId ?? 0

wallet.get('/api/influencerpartnerprogram/influencers', requireAccount, (_req, res) => {
	const ids = db.prepare("SELECT id FROM accounts WHERE json_extract(data, '$.isInfluencer') = 1 ORDER BY id").all().map((r) => r.id)
	res.json({ InfluencerIds: ids, ContinuationToken: null })
})
wallet.get('/api/influencerpartnerprogram/influencer', requireAccount, (req, res) => {
	const accountId = Number.parseInt(String(req.query.accountId ?? ''), 10)
	if (!Number.isInteger(accountId)) return res.status(400).end()
	res.json(supportedBy(accountId))
})
wallet.get('/api/influencerpartnerprogram/myinfluencer', requireAccount, (req, res) => res.json(supportedBy(req.accountId)))

// The influencer's id, under whichever name the client sends it.
const influencerOf = (req) => Number.parseInt(['influencerAccountId', 'InfluencerAccountId', 'influencerId', 'InfluencerId', 'accountId', 'AccountId', 'id']
	.map((n) => field(req, n)).find((v) => /^\d+$/.test(v.trim())) ?? '', 10)

wallet.post('/api/influencerpartnerprogram/support', requireAccount, (req, res) => {
	const influencerId = influencerOf(req)
	const refuse = (why) => { say('influencer', `account ${req.accountId} can't support: ${why} (${JSON.stringify(req.body)} ${req.originalUrl})`); res.status(400).end() }
	if (!Number.isInteger(influencerId) || influencerId === req.accountId) return refuse('no influencer id')
	if (accountData(getAccount(influencerId) ?? {}).isInfluencer !== true) return refuse(`account ${influencerId} isn't an influencer`)
	mergeAccountData(req.accountId, { supportedInfluencerId: influencerId })
	res.json({ Success: true, Error: null, error_id: null })
})

wallet.post('/api/influencerpartnerprogram/remove', requireAccount, (req, res) => {
	const influencerId = influencerOf(req)
	if (!Number.isInteger(influencerId)) return res.status(400).end()
	if (supportedBy(req.accountId) === influencerId) mergeAccountData(req.accountId, { supportedInfluencerId: null })
	res.json({ Success: true, Error: null, error_id: null })
})
