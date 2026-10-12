// The store: buying store items for yourself or as gifts, the shopping bag (bulk purchase), custom
// avatar items (the creator is paid), and inventions (their maker is paid). Ported from RecFlare's
// econ worker (MIT, djdevin).
//
// What a store item gives is its GiftDrop: an avatar item, an equipment skin, a consumable, or a
// "query" drop that rolls a random item of a rarity the player doesn't own yet from the main store.
// Everything bought arrives as a gift box in the receiver's inbox.
import { Router } from 'express'
import { say } from '../log.js'
import { audit } from '../audit.js'
import { accountData, getAccount } from '../accounts.js'
import { db } from '../db.js'
import { storefront, storefrontTypes, storefrontVersion } from '../storefronts.js'
import { requireAccount } from './common.js'
import { catalog, hasDevLocker } from './catalog.js'
import { accountIdFromRequest } from '../jwt.js'
import { getCustomItem, purchaseInfoOf } from './customitems.js'
import { getInvention, grantInvention } from './inventions.js'
import {
	ALL_PLATFORMS, CURRENCY, balanceOf, consumableCount, createGift, credit, grantConsumable, grantCustomItem, grantEquipment, grantItem,
	ownedAvatarItems, ownedEquipment, ownsCustomItem, pushBalance, pushGift, pushPurchase, spend,
} from './wallet.js'

export const store = Router()

const nameOf = (id) => getAccount(id)?.username ?? 'account ' + id
const CURRENCY_NAMES = { 2: 'tokens', 0: 'tickets', 3: 'gold', 4: 'silver', 5: 'season tokens' }
const priced = (amount, currencyType) => `${amount} ${CURRENCY_NAMES[currencyType] ?? 'of currency ' + currencyType}`
const dropName = (d) => d.FriendlyName || d.AvatarItemDesc || d.EquipmentModificationGuid || d.ConsumableItemDesc || 'an item'
/** One purchase in the audit log: what, for how much, and who it went to. */
function auditPurchase(buyerId, receiverId, what, price, currencyType, details = {}) {
	audit('economy', `bought ${what} for ${priced(price, currencyType)}` + (receiverId !== buyerId ? ` as a gift for @${nameOf(receiverId)}` : ''), {
		actor: nameOf(buyerId), accountId: buyerId, data: { to: receiverId, price, currencyType, ...details },
	})
}

const COACH = 1
const ROLL_STOREFRONT = 3
const SPENDABLE = Object.values(CURRENCY)
const BULK_CAP = 200
const DEFAULT_MESSAGE = 'A gift for you <3'
const MAX_MESSAGE = 150
const CUSTOM_ITEM = 3 // UGC item type
const BY_GUID = 1 // purchase method type
const BY_NUMBER = 0
const RESULT = { OK: 0, NotEnoughCredit: 2, AlreadyOwned: 3, NoItemAvailable: 4, CouponNotApplicable: 5, RequestedPriceDoesNotMatch: 6, RequestedAmountNotAllowed: 7, PlayerNotEligible: 8 }

// ---- the catalogs ----

/** A storefront's catalog by type, as edited in the panel (src/storefronts.js), or null. */
export { storefront }

/** Every avatar item any storefront sells, once each: what "locked items" answers from. */
let avatarCatalog = null
let avatarCatalogVersion = -1
function catalogAvatarItems() {
	if (avatarCatalog && avatarCatalogVersion === storefrontVersion()) return avatarCatalog
	avatarCatalogVersion = storefrontVersion()
	const byDesc = new Map()
	for (const type of storefrontTypes()) {
		for (const item of storefront(type)?.StoreItems ?? []) {
			const d = item.GiftDrop
			if (!d.AvatarItemDesc || byDesc.has(d.AvatarItemDesc)) continue
			byDesc.set(d.AvatarItemDesc, {
				AvatarItemDesc: d.AvatarItemDesc, AvatarItemType: d.AvatarItemType ?? 0, PlatformMask: -1, FriendlyName: d.FriendlyName, Tooltip: d.Tooltip ?? null,
				Rarity: d.Rarity, TagList: d.TagList ?? null, AvatarItemId: d.AvatarItemId ?? null, IsBaseAvatarItem: false,
			})
		}
	}
	avatarCatalog = [...byDesc.values()]
	return avatarCatalog
}

// ---- granting what a gift drop holds ----

const toAvatarItem = (d) => ({ AvatarItemType: d.AvatarItemType, AvatarItemDesc: d.AvatarItemDesc, PlatformMask: -1, FriendlyName: d.FriendlyName, Tooltip: d.Tooltip ?? '', Rarity: d.Rarity })
const toEquipment = (d) => ({ ModificationGuid: d.EquipmentModificationGuid, PrefabName: d.EquipmentPrefabName, FriendlyName: d.FriendlyName, Tooltip: d.Tooltip ?? '', Rarity: d.Rarity, PlatformMask: -1, Favorited: false })
/** A box's avatar item type: null unless it holds an avatar item (or the client looks for type 0). */
const boxItemType = (d) => (d.AvatarItemDesc || d.CustomAvatarItemId ? d.AvatarItemType ?? 0 : null)

/** A random store item of this rarity the player doesn't have yet, or null. */
function rollDrop(accountId, rarity, avatarItemsOnly = false) {
	const haveItem = new Set(ownedAvatarItems(accountId).map((i) => i.AvatarItemDesc))
	const haveEquipment = new Set(avatarItemsOnly ? [] : ownedEquipment(accountId).map((e) => e.ModificationGuid))
	const pool = (storefront(ROLL_STOREFRONT)?.StoreItems ?? []).map((i) => i.GiftDrop).filter((d) => {
		if (d.IsQuery === true || d.Rarity !== rarity) return false
		if (d.AvatarItemDesc) return !haveItem.has(d.AvatarItemDesc)
		if (avatarItemsOnly) return false
		if (d.EquipmentModificationGuid) return !haveEquipment.has(d.EquipmentModificationGuid)
		return false
	})
	return pool[Math.floor(Math.random() * pool.length)] ?? null
}

/**
 * Gives a player what a gift drop holds and (unless skipGiftBox) puts the box in their inbox.
 * Returns { id, drop, content } where drop is what was actually given (a query drop is rolled first).
 */
export function grantGiftDrop(accountId, drop, message, { fromPlayerId = COACH, giftContext = null, copies = 1, skipGiftBox = false, avatarItemsOnly = false } = {}) {
	let d = drop
	if (drop.IsQuery === true) d = rollDrop(accountId, drop.QueryRedirectRarity ?? drop.Rarity, avatarItemsOnly) ?? drop
	if (d.AvatarItemDesc) grantItem(accountId, toAvatarItem(d))
	if (d.EquipmentModificationGuid) grantEquipment(accountId, toEquipment(d))
	if (d.CustomAvatarItemId) grantCustomItem(accountId, d.CustomAvatarItemId)
	let count = 0
	let mappingId = 0
	let preExisting = 0
	if (d.ConsumableItemDesc) {
		count = copies
		preExisting = consumableCount(accountId, d.ConsumableItemDesc)
		mappingId = grantConsumable(accountId, d.ConsumableItemDesc, count)
	}
	const content = {
		FromPlayerId: fromPlayerId, GiftContext: giftContext ?? d.Context ?? 0, ConsumableItemDesc: d.ConsumableItemDesc ?? '', ConsumableCount: count,
		ConsumableMappingId: mappingId, ConsumablePreExistingCount: preExisting, AvatarItemDesc: d.AvatarItemDesc ?? '', AvatarItemType: boxItemType(d),
		CurrencyType: d.CurrencyType ?? 0, Currency: d.Currency ?? 0, Xp: d.Xp ?? 0, PackageType: 0, Message: message,
		EquipmentPrefabName: d.EquipmentPrefabName ?? '', EquipmentModificationGuid: d.EquipmentModificationGuid ?? '', GiftRarity: d.Rarity ?? 0,
		Platform: -1, PlatformsToSpawnOn: -1, BalanceType: null,
	}
	const id = skipGiftBox ? 0 : createGift(accountId, content)
	return { id, drop: d, content }
}

/** The gift box the client reads back in a purchase answer. */
const giftPackage = (id, playerId, content) => ({
	Id: id, PlayerId: playerId, FromPlayerId: content.FromPlayerId, ConsumableItemDesc: content.ConsumableItemDesc, AvatarItemType: content.AvatarItemType,
	AvatarItemDesc: content.AvatarItemDesc, CustomAvatarItemId: content.CustomAvatarItemId ?? null, EquipmentPrefabName: content.EquipmentPrefabName,
	EquipmentModificationGuid: content.EquipmentModificationGuid, CurrencyType: content.CurrencyType, Currency: content.Currency, Xp: content.Xp,
	GiftContext: content.GiftContext, GiftRarity: content.GiftRarity, Message: content.Message, Signature: null, IsSignatureValid: false,
	Platform: -1, PlatformsToSpawnOn: -1, BalanceType: ALL_PLATFORMS,
})

// ---- prices and gifts ----

/** Rec Room Plus (set per player in the panel). The game applies the discount itself and posts what it shows. */
const isSubscriber = (accountId) => accountData(getAccount(accountId) ?? {}).hasPlus === true
const SUBSCRIBER_DISCOUNT_PERCENT = 10

/**
 * { charge } if the requested price is one the buyer could have been shown; 'no-currency' or 'mismatch' otherwise.
 * Anyone may pay the listed price. A Plus subscriber's game discounts some items itself and posts the result,
 * so for them anything from the listed price down to the subscriber price (or 10% off, whichever is lower)
 * is charged as asked. Refusing that answered every Plus player's purchase with "An error occurred".
 * Ported from RecFlare's priceCheck.
 */
function priceCheck(item, currencyType, requested, subscriber = false) {
	const listed = item.Prices.find((p) => p.CurrencyType === currencyType)
	if (!listed) return 'no-currency'
	if (!Number.isInteger(requested)) return 'mismatch'
	if (requested === listed.Price) return { charge: requested }
	if (!subscriber) return 'mismatch'
	const sub = item.SubscriberPrices?.find((p) => p.CurrencyType === currencyType)
	const floor = Math.min(Math.floor((listed.Price * (100 - SUBSCRIBER_DISCOUNT_PERCENT)) / 100), sub?.Price ?? listed.Price)
	return requested >= floor && requested < listed.Price ? { charge: requested } : 'mismatch'
}

/**
 * Whether a gift's receiver already has what this drop holds: clothing or an equipment skin they own, or
 * everything when they have the dev locker. Consumables and random boxes can always be given again.
 */
export function receiverOwns(receiverId, drop) {
	if (drop.IsQuery === true || drop.ConsumableItemDesc) return false
	if (!drop.AvatarItemDesc && !drop.EquipmentModificationGuid) return false
	if (hasDevLocker(receiverId)) return true
	if (drop.AvatarItemDesc) return ownedAvatarItems(receiverId).some((i) => i.AvatarItemDesc === drop.AvatarItemDesc)
	return ownedEquipment(receiverId).some((e) => e.ModificationGuid === drop.EquipmentModificationGuid)
}

function giftMessage(gift) {
	if (typeof gift?.Message !== 'string') return DEFAULT_MESSAGE
	let text = gift.Message.slice(0, MAX_MESSAGE)
	const last = text.charCodeAt(text.length - 1)
	if (gift.Message.length > MAX_MESSAGE && last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1) // don't split an emoji
	return text
}

const giftOf = (body) => (typeof body?.Gift === 'object' && body.Gift !== null ? body.Gift : null)
const receiverOf = (gift, buyerId) => (Number.isInteger(gift?.ToPlayerId) ? gift.ToPlayerId : buyerId)
/** Gifts say who sent them unless sent anonymously, in which case they're from Coach. */
const senderOf = (gift, buyerId) => (gift !== null && gift.Anonymous !== true ? buyerId : COACH)
const contextOf = (gift) => (Number.isInteger(gift?.GiftContext) ? gift.GiftContext : null)

// ---- buying one store item ----

store.post('/api/storefronts/v2/buyItem', requireAccount, (req, res) => {
	const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null
	if (!b) return res.status(400).json({ error: 'Invalid request body' })
	if (![b.StorefrontType, b.PurchasableItemId, b.CurrencyType, b.RequestedPrice].every(Number.isInteger)) {
		return res.status(400).json({ error: 'StorefrontType, PurchasableItemId, CurrencyType and RequestedPrice are required' })
	}
	const item = storefront(b.StorefrontType)?.StoreItems.find((i) => i.PurchasableItemId === b.PurchasableItemId) ?? null
	if (!item) {
		say('store', `account ${req.accountId} tried to buy item ${b.PurchasableItemId} from storefront ${b.StorefrontType}, which ${storefront(b.StorefrontType) ? "doesn't sell it" : "doesn't exist here"}`)
		if (SPENDABLE.includes(b.CurrencyType)) pushBalance(req.accountId, b.CurrencyType)
		return res.status(404).json({ error: 'Item not found' })
	}
	// Every refusal below leaves the balance alone and tells the game the real one: the client takes the
	// price off on screen before it hears back, and a refused buy left players looking at a wrong (even
	// negative) balance until they relogged.
	const refuse = (status, error) => {
		if (SPENDABLE.includes(b.CurrencyType)) pushBalance(req.accountId, b.CurrencyType)
		return res.status(status).json({ error })
	}
	const refuseAs = (code) => {
		pushBalance(req.accountId, b.CurrencyType)
		return res.json({ BalanceUpdates: [{ UpdateResponse: code, Data: [] }], Balance: 0, CurrencyType: b.CurrencyType, BalanceType: ALL_PLATFORMS })
	}
	const checked = priceCheck(item, b.CurrencyType, b.RequestedPrice, isSubscriber(req.accountId))
	if (checked === 'no-currency') return refuse(400, 'Currency type not available for this item')
	if (checked === 'mismatch') {
		say('store', `account ${req.accountId} asked to pay ${b.RequestedPrice} for item ${b.PurchasableItemId} in storefront ${b.StorefrontType}; it costs ${item.Prices.map((p) => p.Price + ' (currency ' + p.CurrencyType + ')').join(', ')}`)
		return refuse(409, 'Price has changed')
	}
	if (!SPENDABLE.includes(b.CurrencyType)) return refuse(400, 'Currency type is not spendable')
	const gift = giftOf(b)
	const receiverId = receiverOf(gift, req.accountId)
	if (receiverId !== req.accountId && !getAccount(receiverId)) return refuse(404, 'No such player to gift to')
	if (receiverId !== req.accountId && receiverOwns(receiverId, item.GiftDrop)) return refuseAs(RESULT.AlreadyOwned)
	// Refused as the store's own "not enough credit", never an HTTP error, so the game says why.
	if (checked.charge > 0 && !spend(req.accountId, checked.charge, b.CurrencyType)) return refuseAs(RESULT.NotEnoughCredit)
	const message = giftMessage(gift)
	const granted = grantGiftDrop(receiverId, item.GiftDrop, message, { fromPlayerId: senderOf(gift, req.accountId), giftContext: contextOf(gift) })
	if (receiverId !== req.accountId) pushGift(receiverId, granted.id, granted.content)
	if (checked.charge > 0) pushPurchase(req.accountId, -checked.charge, b.CurrencyType)
	auditPurchase(req.accountId, receiverId, dropName(granted.drop), checked.charge, b.CurrencyType, {
		storefront: b.StorefrontType, item: b.PurchasableItemId, balanceAfter: balanceOf(req.accountId, b.CurrencyType),
	})
	res.json({
		BalanceUpdates: [{ UpdateResponse: RESULT.OK, Data: [{ Id: granted.id, ...stripPackage(granted.content) }] }],
		Balance: -checked.charge, CurrencyType: b.CurrencyType, BalanceType: ALL_PLATFORMS,
	})
})

/** A box's fields as a balance update carries them. */
function stripPackage(c) {
	return {
		FromPlayerId: c.FromPlayerId, ConsumableItemDesc: c.ConsumableItemDesc, AvatarItemDesc: c.AvatarItemDesc, AvatarItemType: c.AvatarItemType,
		EquipmentPrefabName: c.EquipmentPrefabName, EquipmentModificationGuid: c.EquipmentModificationGuid, CurrencyType: c.CurrencyType, Currency: c.Currency,
		Xp: c.Xp, Level: 0, Platform: -1, PlatformsToSpawnOn: -1, BalanceType: ALL_PLATFORMS, GiftContext: c.GiftContext, GiftRarity: c.GiftRarity, Message: c.Message,
	}
}

// ---- the shopping bag ----

const methodOf = (raw) => {
	const id = typeof raw === 'object' && raw !== null ? raw : {}
	return { Type: Number.isInteger(id.Type) ? id.Type : BY_NUMBER, NumberId: Number.isInteger(id.NumberId) ? id.NumberId : null, Guid: typeof id.Guid === 'string' ? id.Guid : null }
}

/** One bag line resolved to what it buys, or { method, code, error } for why it can't be bought. */
function resolveLine(line, sf, currencyType, buyerId, subscriber) {
	const method = methodOf(line.ItemPurchaseMethodId)
	const fail = (code, error) => ({ method, code, error })
	// a 0 is what the game's number fields hold when unset: no coupon, and one copy
	if (line.CouponConsumablePlayerMappingId != null && line.CouponConsumablePlayerMappingId !== 0) return fail(RESULT.CouponNotApplicable, 'Coupons are not supported')
	const count = line.DuplicateItemCount === 0 ? 1 : line.DuplicateItemCount ?? 1
	if (!Number.isInteger(count) || count < 1) return fail(RESULT.RequestedAmountNotAllowed, 'DuplicateItemCount must be a positive integer')
	const gift = typeof line.Gift === 'object' && line.Gift !== null ? line.Gift : null
	if (method.Type === BY_GUID) {
		const item = method.Guid ? getCustomItem(method.Guid.toLowerCase()) : null
		if (!item || item.Accessibility === 0) return fail(RESULT.NoItemAvailable, 'Item not found')
		const receiverId = receiverOf(gift, buyerId)
		if (item.CreatorAccountId === receiverId) return fail(RESULT.PlayerNotEligible, receiverId === buyerId ? 'Cannot buy your own item' : 'The recipient created this item')
		if (ownsCustomItem(receiverId, item.CustomAvatarItemId)) return fail(RESULT.AlreadyOwned, 'Already owned')
		if (currencyType !== CURRENCY.RecCenterTokens) return fail(RESULT.NoItemAvailable, 'Currency type not available for this item')
		if (count !== 1) return fail(RESULT.RequestedAmountNotAllowed, 'This item can only be bought once per line')
		// the listed price, or (for Plus) whatever the game discounted it to, down to 10% off, as for store items
		const checked = priceCheck({ Prices: [{ CurrencyType: CURRENCY.RecCenterTokens, Price: item.Price }] }, currencyType, line.RequestedPrice, subscriber)
		if (checked === 'mismatch') return fail(RESULT.RequestedPriceDoesNotMatch, Number.isInteger(line.RequestedPrice) ? `Price has changed (asked to pay ${line.RequestedPrice}, it costs ${item.Price})` : 'RequestedPrice is required')
		return { kind: 'custom', method, custom: item, price: checked.charge, count: 1, gift }
	}
	if (method.Type !== BY_NUMBER || method.NumberId === null) return fail(RESULT.NoItemAvailable, 'Only storefront item ids and custom avatar item guids can be bought')
	if (!sf) return fail(RESULT.NoItemAvailable, 'No such storefront')
	const item = sf.StoreItems.find((i) => i.PurchasableItemId === method.NumberId)
	if (!item) return fail(RESULT.NoItemAvailable, 'Item not found')
	if (count > 1 && !item.GiftDrop.ConsumableItemDesc) return fail(RESULT.RequestedAmountNotAllowed, 'This item can only be bought once per line')
	const checked = priceCheck(item, currencyType, line.RequestedPrice, subscriber)
	if (checked === 'no-currency') return fail(RESULT.NoItemAvailable, 'Currency type not available for this item')
	if (checked === 'mismatch') return fail(RESULT.RequestedPriceDoesNotMatch, Number.isInteger(line.RequestedPrice) ? 'Price has changed' : 'RequestedPrice is required')
	const receiverId = receiverOf(gift, buyerId)
	if (receiverId !== buyerId && receiverOwns(receiverId, item.GiftDrop)) return fail(RESULT.AlreadyOwned, 'They already own it')
	return { kind: 'catalog', method, item, price: checked.charge, count, gift }
}

store.post('/api/items/bulkpurchase', requireAccount, (req, res) => {
	const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null
	// a refused bag moves nothing; the real balance is pushed so the game doesn't keep the price it took off on screen
	const refuse = (error, status = 200) => {
		say('store', `account ${req.accountId}'s bag was refused: ${error} (${JSON.stringify(req.body).slice(0, 600)})`)
		if (SPENDABLE.includes(b?.CurrencyType)) pushBalance(req.accountId, b.CurrencyType)
		return res.status(status).json({ Success: false, Error: error, error_id: null, Value: null })
	}
	if (!b) return refuse('Invalid request body', 400)
	const lines = b.PurchaseItemRequests
	if (!Array.isArray(lines) || lines.length === 0) return refuse('PurchaseItemRequests must be a non-empty array', 400)
	// custom items aren't in any storefront, so a bag of only those needs no storefront number
	const onlyCustom = lines.every((l) => methodOf(l?.ItemPurchaseMethodId).Type === BY_GUID)
	if ((!Number.isInteger(b.StorefrontType) && !onlyCustom) || !Number.isInteger(b.CurrencyType)) return refuse('StorefrontType and CurrencyType are required', 400)
	if (!SPENDABLE.includes(b.CurrencyType)) return refuse('Currency type is not spendable', 400)
	const allowPartial = b.AllowPartialSuccess === true
	const skipGiftBox = b.BypassGiftPackages === true
	const sf = storefront(b.StorefrontType)
	if (!sf) say('store', `account ${req.accountId} checked out a bag from storefront ${b.StorefrontType}, which doesn't exist here`)
	const subscriber = isSubscriber(req.accountId)
	const resolved = lines.map((line) => resolveLine(line, sf, b.CurrencyType, req.accountId, subscriber))
	const buyable = resolved.filter((r) => r.kind)
	if (buyable.reduce((n, l) => n + l.count, 0) > BULK_CAP) return refuse(`A bulk purchase is capped at ${BULK_CAP} items`, 400)
	const firstFailure = resolved.find((r) => !r.kind)
	for (const r of resolved.filter((x) => !x.kind)) {
		say('store', `account ${req.accountId} couldn't buy ${r.method.Type === BY_GUID ? 'custom item ' + r.method.Guid : 'item ' + r.method.NumberId} from storefront ${b.StorefrontType}: ${r.error} (bag line ${JSON.stringify(lines[resolved.indexOf(r)])})`)
	}
	if (!allowPartial && firstFailure) return refuse(firstFailure.error)
	for (const line of buyable) {
		const to = line.gift?.ToPlayerId
		if (Number.isInteger(to) && to !== req.accountId && !getAccount(to)) return refuse('No such player to gift to', 404)
	}
	// What fits in the balance, in bag order.
	const balance = balanceOf(req.accountId, b.CurrencyType)
	const affordable = []
	let total = 0
	for (const line of buyable) {
		const cost = line.price * line.count
		if (total + cost > balance) continue
		total += cost
		affordable.push(line)
	}
	if (!allowPartial && affordable.length !== buyable.length) return refuse('Insufficient balance')
	if (affordable.length === 0) return refuse(firstFailure?.error ?? 'Insufficient balance')
	if (total > 0 && !spend(req.accountId, total, b.CurrencyType)) return refuse('Insufficient balance')

	const packages = new Map()
	for (const line of affordable) {
		const receiverId = receiverOf(line.gift, req.accountId)
		const fromPlayerId = senderOf(line.gift, req.accountId)
		const message = giftMessage(line.gift)
		const giftContext = contextOf(line.gift)
		if (line.kind === 'custom') {
			grantCustomItem(receiverId, line.custom.CustomAvatarItemId)
			if (line.price > 0) credit(line.custom.CreatorAccountId, line.price, b.CurrencyType) // the creator is paid
			if (skipGiftBox) {
				packages.set(line, null)
				continue
			}
			const content = {
				FromPlayerId: fromPlayerId, GiftContext: giftContext ?? 0, ConsumableItemDesc: '', ConsumableCount: 0, AvatarItemDesc: '', AvatarItemType: 0,
				CustomAvatarItemId: line.custom.CustomAvatarItemId, CurrencyType: 0, Currency: 0, Xp: 0, PackageType: 0, Message: message,
				EquipmentPrefabName: '', EquipmentModificationGuid: '', GiftRarity: 0, Platform: -1, PlatformsToSpawnOn: -1, BalanceType: null,
			}
			const id = createGift(receiverId, content)
			if (receiverId !== req.accountId) pushGift(receiverId, id, content)
			packages.set(line, giftPackage(id, receiverId, content))
			continue
		}
		const granted = grantGiftDrop(receiverId, line.item.GiftDrop, message, { fromPlayerId, giftContext, copies: line.count, skipGiftBox })
		if (receiverId !== req.accountId && !skipGiftBox) pushGift(receiverId, granted.id, granted.content)
		packages.set(line, skipGiftBox ? null : giftPackage(granted.id, receiverId, granted.content))
	}
	const bought = new Set(affordable)
	const updates = resolved.map((line) => {
		if (!line.kind) return { UpdateResponse: line.code, Data: { GiftPackage: null, PurchasableItemId: line.method.NumberId, CustomAvatarItem: null } }
		const sold = bought.has(line)
		return {
			UpdateResponse: sold ? RESULT.OK : RESULT.NotEnoughCredit,
			Data: { GiftPackage: packages.get(line) ?? null, PurchasableItemId: line.method.NumberId, CustomAvatarItem: sold && line.kind === 'custom' ? line.custom : null },
		}
	})
	if (total > 0) pushPurchase(req.accountId, -total, b.CurrencyType)
	for (const line of affordable) {
		const what = line.kind === 'custom' ? `custom item "${line.custom.Name}" (made by @${nameOf(line.custom.CreatorAccountId)})` : dropName(line.item.GiftDrop) + (line.count > 1 ? ' x' + line.count : '')
		auditPurchase(req.accountId, receiverOf(line.gift, req.accountId), what, line.price * line.count, b.CurrencyType, { storefront: b.StorefrontType, bag: true })
	}
	res.json({ Success: true, Error: null, error_id: null, Value: { Balance: balanceOf(req.accountId, b.CurrencyType), CurrencyType: b.CurrencyType, Platform: ALL_PLATFORMS, BalanceUpdates: updates } })
})

// ---- custom avatar items as store listings ----

/** The custom avatar item ids named in a JSON { Ids: [{ itemType, itemId }] } body. */
const customIdsOf = (body) => (Array.isArray(body?.Ids) ? body.Ids : []).flatMap((ref) => (ref && ref.itemType === CUSTOM_ITEM && typeof ref.itemId === 'string' ? [ref.itemId] : []))

store.post('/api/items/purchaseInfos', requireAccount, (req, res) => {
	if (!Array.isArray(req.body?.Ids)) return res.status(400).json({ error: 'Ids is required' })
	res.json(customIdsOf(req.body).map(getCustomItem).filter(Boolean).map(purchaseInfoOf))
})

// A room's shop listings for these custom items.
store.post('/api/ugcPurchasables/v1/items/bulk', requireAccount, (req, res) => {
	if (!Array.isArray(req.body?.Ids)) return res.status(400).json({ error: 'Ids is required' })
	const roomId = typeof req.body.RoomId === 'number' ? req.body.RoomId : 0
	res.json(customIdsOf(req.body).map(getCustomItem).filter(Boolean).map((item) => ({
		ItemType: CUSTOM_ITEM, ItemId: item.CustomAvatarItemId, Name: item.Name, Description: item.Description,
		ImageName: item.ThumbnailImageFilename ?? item.CurrentSaves[0]?.ThumbnailFileName ?? '', RoomId: roomId, Price: item.Price, PurchaseCurrencyId: null,
		CreatedAt: item.CreatedAt, ModifiedAt: item.ModifiedAt,
	})))
})

// ---- "locked" avatar items: store items the avatar editor shows greyed out ----

const lockedItems = (req, res) => {
	if (hasDevLocker(accountIdFromRequest(req))) return res.json([]) // a devlocker player has everything
	const requested = Array.isArray(req.body?.AvatarItemDescriptions) ? req.body.AvatarItemDescriptions.filter((d) => typeof d === 'string') : []
	if (!requested.length) return res.json([])
	const wanted = new Set(requested)
	res.json(catalogAvatarItems().filter((item) => wanted.has(item.AvatarItemDesc)))
}
store.post('/api/avatar/v1/lockeditems/bulk', lockedItems)

// ---- buying an invention ----

/** Pays for an invention (the maker is paid) and gives it to the buyer; { invention, balance } or an error answer. */
function buyInvention(req, res, inventionId, requestedPrice) {
	const invention = getInvention(inventionId)
	if (!invention) return res.status(404).json({ error: 'Invention not found' })
	if (!invention.IsPublished) return res.status(403).json({ error: 'Invention is not for sale' })
	if (invention.CreatorPlayerId === req.accountId) return res.status(400).json({ error: 'Cannot buy your own invention' })
	if (db.prepare('SELECT 1 FROM owned_inventions WHERE account_id = ? AND invention_id = ?').get(req.accountId, inventionId)) return res.status(409).json({ error: 'Already owned' })
	if (invention.Price !== requestedPrice) return res.status(409).json({ error: 'Price has changed' })
	if (invention.Price > 0 && !spend(req.accountId, invention.Price)) {
		pushBalance(req.accountId)
		return res.status(400).json({ error: 'Insufficient balance' })
	}
	grantInvention(req.accountId, inventionId)
	auditPurchase(req.accountId, req.accountId, `the invention "${invention.Name}" (made by @${nameOf(invention.CreatorPlayerId)})`, invention.Price, CURRENCY.RecCenterTokens, { inventionId })
	if (invention.Price > 0) {
		credit(invention.CreatorPlayerId, invention.Price)
		pushPurchase(req.accountId, -invention.Price)
	}
	return { invention: getInvention(inventionId), balance: balanceOf(req.accountId) }
}

store.get('/api/storefronts/v2/buyInvention', requireAccount, (req, res) => {
	const inventionId = Number.parseInt(String(req.query.inventionId ?? ''), 10)
	if (Number.isNaN(inventionId)) return res.status(400).json({ error: 'inventionId is required' })
	const done = buyInvention(req, res, inventionId, Number.parseInt(String(req.query.requestedPrice ?? '0'), 10) || 0)
	if (!done?.invention) return
	res.json({
		BalanceUpdateResponse: { Balance: done.balance, BalanceType: ALL_PLATFORMS, CurrencyType: CURRENCY.RecCenterTokens, BalanceUpdates: [{ UpdateResponse: 0, Data: done.invention }] },
		InventionResponse: { Status: 0, Invention: done.invention, InventionVersion: done.invention.CurrentVersion },
	})
})

store.post('/api/storefronts/v3/buyInvention', requireAccount, (req, res) => {
	if (!Number.isInteger(req.body?.InventionId)) return res.status(400).json({ error: 'InventionId is required' })
	const done = buyInvention(req, res, req.body.InventionId, Number.isInteger(req.body.RequestedPrice) ? req.body.RequestedPrice : 0)
	if (!done?.invention) return
	res.json({
		InventionResponse: { Value: { Status: 0, Invention: done.invention, InventionVersion: null, TagsResponse: null }, Success: true, Error: null, error_id: null },
		BalanceUpdateResponse: { BalanceUpdates: [{ UpdateResponse: 0, Data: done.invention }], Balance: done.balance, CurrencyType: CURRENCY.RecCenterTokens, Platform: ALL_PLATFORMS },
	})
})
