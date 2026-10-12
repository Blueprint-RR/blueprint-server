// A room's own economy: currencies a room mints and awards (and sells for tokens through purchase
// offers), consumables it lists and gives out, and room keys players buy or are awarded. Ported from
// RecFlare's econ worker, its room-currency, room-consumable and room-key modules (MIT, djdevin).
//
// Room money never touches the balances table: that is keyed by currency type alone, so one room's
// coins would spend in every other room. Room balances are keyed by the currency's own id instead.
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { audit } from '../audit.js'
import { getAccount } from '../accounts.js'
import { db, now } from '../db.js'
import { canManageRoom, getRoomById } from '../rooms.js'
import { allInstances } from '../presence.js'
import { optionalAccount, requireAccount } from './common.js'
import { notifyPlayers } from './notify.js'
import { ALL_PLATFORMS, CURRENCY, balanceOf, credit, pushBalance, pushPurchase, spend } from './wallet.js'

export const roomEcon = Router()

const ROOM_CURRENCY_TYPE = 300
const MAX_KEYS_PER_ROOM = 10
const MAX_KEY_PRICE_TOKENS = 1000
const MAX_KEY_PRICE_ROOM_CURRENCY = 1_000_000_000
const KEY_STATUS = { OK: 0, Failed: 1 }
const KEY_TYPES = { Key: 0 }
const RESULT = { OK: 0, NotEnoughCredit: 2, AlreadyOwned: 3, NoItemAvailable: 4, RequestedPriceDoesNotMatch: 6 }
const NOTIFY = { LocalRoomKeyCreated: 120, RoomCurrencyCreated: 'RoomCurrencyCreated', RoomCurrencyModified: 'RoomCurrencyModified' }

// ---- reading requests (the client sends these form-encoded or as JSON) ----

const bodyOf = (req) => (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {})
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined)
/** An integer field, or undefined when absent or not a whole number. */
function int(v) {
	const s = str(v)?.trim()
	return s !== undefined && /^-?\d+$/.test(s) ? Number(s) : undefined
}
const envelope = (res, value, error) => res.json({ Value: value, Success: error === undefined, Error: error ?? null, error_id: null })

/** true if the caller may manage the room, false if not, null if there is no such room. */
function canManage(roomId, accountId) {
	const room = getRoomById(roomId)
	return room ? canManageRoom(room, accountId) : null
}

/** Everyone standing in the room, plus whoever made the change (they may be editing from outside it). */
function tellRoom(roomId, actorId, type, data) {
	const ids = new Set(allInstances().filter((i) => i.roomId === roomId).flatMap((i) => i.players))
	ids.add(actorId)
	notifyPlayers([...ids], type, data)
}

// ---- room currencies ----

const toCurrency = (r) => ({
	CurrencyId: r.currency_id, RoomId: r.room_id, Name: r.name, Description: r.description, CurrencyType: ROOM_CURRENCY_TYPE,
	Limit: r.limit_amount, Shape: r.shape, Color: r.color, ImageName: r.image_name, CreatedAt: r.created_at, ModifiedAt: r.modified_at,
})
const currencyRow = (id) => db.prepare('SELECT * FROM room_currencies WHERE lower(currency_id) = lower(?)').get(id)
export const getRoomCurrency = (id) => {
	const row = currencyRow(id)
	return row ? toCurrency(row) : null
}

roomEcon.get('/api/roomcurrencies/v1/currencies', (req, res) => {
	const roomId = int(req.query.roomId)
	if (roomId === undefined) return res.json([])
	res.json(db.prepare('SELECT * FROM room_currencies WHERE room_id = ? ORDER BY created_at, currency_id').all(roomId).map(toCurrency))
})

roomEcon.post('/api/roomcurrencies/v1/createCurrency', requireAccount, (req, res) => {
	const FAILED = 'Failed to create currency'
	const b = bodyOf(req)
	const roomId = int(b.RoomId)
	const name = str(b.Name)?.trim() ?? ''
	if (roomId === undefined || !name) return envelope(res, null, FAILED)
	const allowed = canManage(roomId, req.accountId)
	if (allowed === null) return envelope(res, null, FAILED)
	if (!allowed) return res.status(403).end()
	const at = now()
	const id = randomUUID()
	db.prepare(`INSERT INTO room_currencies (currency_id, room_id, name, description, limit_amount, shape, color, image_name, created_at, modified_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`).run(id, roomId, name, str(b.Description) ?? '', int(b.Limit) ?? 0, int(b.Shape) ?? 0, int(b.Color) ?? 0, at, at)
	const currency = getRoomCurrency(id)
	tellRoom(roomId, req.accountId, NOTIFY.RoomCurrencyCreated, currency)
	envelope(res, currency)
})

roomEcon.post('/api/roomcurrencies/v1/updateCurrency', requireAccount, (req, res) => {
	const FAILED = 'Failed to update currency'
	const b = bodyOf(req)
	const existing = getRoomCurrency(str(b.CurrencyId)?.trim() ?? '')
	if (!existing) return envelope(res, null, FAILED)
	const allowed = canManage(existing.RoomId, req.accountId)
	if (allowed === null) return envelope(res, null, FAILED)
	if (!allowed) return res.status(403).end()
	const name = str(b.Name)?.trim()
	if (name === '') return envelope(res, null, FAILED)
	// Fields the request leaves out stay as they were.
	const merged = {
		...existing, Name: name ?? existing.Name, Description: str(b.Description) ?? existing.Description, Limit: int(b.Limit) ?? existing.Limit,
		Shape: int(b.Shape) ?? existing.Shape, Color: int(b.Color) ?? existing.Color, ModifiedAt: now(),
	}
	db.prepare('UPDATE room_currencies SET name = ?, description = ?, limit_amount = ?, shape = ?, color = ?, modified_at = ? WHERE currency_id = ?')
		.run(merged.Name, merged.Description, merged.Limit, merged.Shape, merged.Color, merged.ModifiedAt, existing.CurrencyId)
	tellRoom(existing.RoomId, req.accountId, NOTIFY.RoomCurrencyModified, merged)
	envelope(res, merged)
})

/** Moves a player's holding of a room currency by delta, never below zero. { Balance, AmountAwarded }. */
export function awardRoomCurrency(currencyId, playerId, delta) {
	const read = () => db.prepare('SELECT amount FROM room_balances WHERE currency_id = ? AND player_id = ?').get(currencyId, playerId)?.amount ?? 0
	const before = read()
	db.prepare(`INSERT INTO room_balances (currency_id, player_id, amount) VALUES (?, ?, MAX(0, ?))
		ON CONFLICT(currency_id, player_id) DO UPDATE SET amount = MAX(0, room_balances.amount + ?)`).run(currencyId, playerId, delta, delta)
	const after = read()
	return { Balance: after, AmountAwarded: after - before }
}

export const roomBalanceOf = (currencyId, playerId) =>
	db.prepare('SELECT amount FROM room_balances WHERE currency_id = ? AND player_id = ?').get(currencyId, playerId)?.amount ?? 0

/** Takes amount of a room currency if the player holds that much. True if it was paid. */
function spendRoomCurrency(currencyId, playerId, amount) {
	return db.prepare('UPDATE room_balances SET amount = amount - ? WHERE currency_id = ? AND player_id = ? AND amount >= ?')
		.run(amount, currencyId, playerId, amount).changes > 0
}

// A room pays players (or takes back: a negative Amount) its currency. Only its owners may.
roomEcon.post('/api/roomcurrencies/v1/awardCurrency/bulk', requireAccount, (req, res) => {
	if (!Array.isArray(req.body)) return res.json([])
	const allowedFor = new Map()
	res.json(req.body.map((entry) => {
		const currencyId = typeof entry?.CurrencyId === 'string' ? entry.CurrencyId.trim() : ''
		const playerId = Number(entry?.RecipientId)
		const amount = Number(entry?.Amount)
		const fail = (error) => ({ AccountId: Number.isInteger(playerId) ? playerId : 0, CurrencyId: currencyId, Success: false, Error: error, Response: null })
		if (!currencyId || !Number.isInteger(playerId) || !Number.isInteger(amount)) return fail('Invalid award')
		const currency = getRoomCurrency(currencyId)
		if (!currency) return fail('No such currency')
		if (!allowedFor.has(currency.CurrencyId)) allowedFor.set(currency.CurrencyId, canManage(currency.RoomId, req.accountId) === true)
		if (!allowedFor.get(currency.CurrencyId)) return fail('Not permitted')
		const { Balance, AmountAwarded } = awardRoomCurrency(currency.CurrencyId, playerId, amount)
		return {
			AccountId: playerId, CurrencyId: currency.CurrencyId, Success: true, Error: null,
			Response: { AccountId: playerId, CurrencyId: currency.CurrencyId, Balance, AmountAwarded, AwardedAt: now() },
		}
	}))
})

// What the caller holds of each room currency (of one room with ?roomId=), in the same shape a purchase answers
// its CurrencyBalanceResponse. This was an empty list (RecFlare's stub), so a room's coins never showed.
roomEcon.get('/api/roomcurrencies/v1/getAllBalances', optionalAccount, (req, res) => {
	if (req.accountId === null) return res.json([])
	const roomId = int(req.query.roomId)
	const rows = roomId === undefined
		? db.prepare('SELECT c.currency_id, b.amount FROM room_currencies c LEFT JOIN room_balances b ON b.currency_id = c.currency_id AND b.player_id = ? WHERE b.player_id IS NOT NULL ORDER BY c.created_at').all(req.accountId)
		: db.prepare('SELECT c.currency_id, b.amount FROM room_currencies c LEFT JOIN room_balances b ON b.currency_id = c.currency_id AND b.player_id = ? WHERE c.room_id = ? ORDER BY c.created_at').all(req.accountId, roomId)
	const at = now()
	res.json(rows.map((r) => ({ AccountId: req.accountId, CurrencyId: r.currency_id, Balance: r.amount ?? 0, ModifiedAt: at })))
})

// ---- purchase offers: a room selling its currency for tokens ----

function offersOf(row) {
	let list
	try {
		list = JSON.parse(row.purchase_offers ?? '[]')
	} catch {
		return []
	}
	if (!Array.isArray(list)) return []
	return list.map((o) => ({
		CurrencyPurchaseOfferId: String(o.CurrencyPurchaseOfferId ?? ''), CurrencyId: row.currency_id, Order: Number(o.Order ?? 0), Name: String(o.Name ?? ''),
		CurrencyAmount: Number(o.CurrencyAmount ?? 0), Price: Number(o.Price ?? 0), ModifiedAt: String(o.ModifiedAt ?? ''),
	}))
}
const storeOffers = (currencyId, offers) =>
	db.prepare('UPDATE room_currencies SET purchase_offers = ? WHERE currency_id = ?').run(JSON.stringify(offers.map(({ CurrencyId: _, ...o }) => o)), currencyId)

/** The offer with this id and the currency row that lists it, or null. */
function findOffer(offerId) {
	const id = offerId.toLowerCase()
	const rows = db.prepare(`SELECT c.* FROM room_currencies c, json_each(c.purchase_offers) o
		WHERE json_valid(c.purchase_offers) AND lower(json_extract(o.value, '$.CurrencyPurchaseOfferId')) = ? LIMIT 1`).all(id)
	if (!rows.length) return null
	const offer = offersOf(rows[0]).find((o) => o.CurrencyPurchaseOfferId.toLowerCase() === id)
	return offer ? { offer, row: rows[0] } : null
}

roomEcon.get('/api/roomcurrencies/v1/getPurchaseOffersBatch', (req, res) => {
	const raw = [req.query.ids ?? []].flat().flatMap((v) => String(v).split(',')).map((v) => v.trim()).filter(Boolean)
	const groups = []
	for (const id of new Set(raw)) {
		const row = currencyRow(id)
		if (row) groups.push({ CurrencyId: row.currency_id, PurchaseOffers: offersOf(row).sort((a, b) => a.Order - b.Order) })
	}
	res.json(groups)
})

roomEcon.post('/api/roomcurrencies/v1/createPurchaseOffer', requireAccount, (req, res) => {
	const FAILED = 'Failed to create purchase offer'
	const b = bodyOf(req)
	const amount = int(b.Amount)
	const price = int(b.Price)
	const row = currencyRow(str(b.CurrencyId)?.trim() ?? '')
	if (!row || amount === undefined || price === undefined) return envelope(res, null, FAILED)
	const allowed = canManage(row.room_id, req.accountId)
	if (allowed === null) return envelope(res, null, FAILED)
	if (!allowed) return res.status(403).end()
	const offer = { CurrencyPurchaseOfferId: randomUUID(), CurrencyId: row.currency_id, Order: int(b.Order) ?? 0, Name: str(b.Name) ?? '', CurrencyAmount: amount, Price: price, ModifiedAt: now() }
	storeOffers(row.currency_id, [...offersOf(row), offer])
	envelope(res, offer)
})

roomEcon.post('/api/roomcurrencies/v1/deletePurchaseOffer', requireAccount, (req, res) => {
	const FAILED = 'Failed to delete purchase offer'
	const found = findOffer(str(bodyOf(req).PurchaseOfferId)?.trim() ?? '')
	if (!found) return envelope(res, null, FAILED)
	const allowed = canManage(found.row.room_id, req.accountId)
	if (allowed === null) return envelope(res, null, FAILED)
	if (!allowed) return res.status(403).end()
	storeOffers(found.row.currency_id, offersOf(found.row).filter((o) => o.CurrencyPurchaseOfferId !== found.offer.CurrencyPurchaseOfferId))
	envelope(res, found.offer)
})

// Buying room currency with tokens. The tokens go to the room's creator; its owners take for free.
roomEcon.post('/api/roomCurrencies/v2/purchase', requireAccount, (req, res) => {
	// nothing moved: the real token balance goes back, so the game doesn't keep what it took off on screen
	const refuse = (error) => {
		pushBalance(req.accountId)
		return res.json({ Value: null, Success: false, Error: error, error_id: null })
	}
	const b = bodyOf(req)
	const found = findOffer(str(b.PurchaseOfferId)?.trim() ?? '')
	if (!found) return refuse('No such purchase offer')
	const { offer, row } = found
	if (!Number.isInteger(offer.CurrencyAmount) || offer.CurrencyAmount <= 0 || !Number.isInteger(offer.Price) || offer.Price < 0) return refuse('Purchase offer is not available')
	if (int(b.RequestedAmount) !== offer.CurrencyAmount) return refuse('Requested amount does not match')
	const room = getRoomById(row.room_id)
	if (!room) return refuse('Purchase offer is not available')
	const owner = canManageRoom(room, req.accountId)
	if (!owner && int(b.RequestedPrice) !== offer.Price) return refuse('Requested price does not match')
	const charged = offer.Price > 0 && !owner
	if (charged && !spend(req.accountId, offer.Price)) return refuse('Not enough tokens')
	const { Balance } = awardRoomCurrency(offer.CurrencyId, req.accountId, offer.CurrencyAmount)
	audit('economy', `bought ${offer.CurrencyAmount} ${row.name} in ${room.Name} for ${charged ? offer.Price + ' tokens' : 'nothing (they run the room)'}`, {
		actor: getAccount(req.accountId)?.username ?? null, accountId: req.accountId, data: { roomId: room.RoomId, currencyId: offer.CurrencyId, price: charged ? offer.Price : 0 },
	})
	if (charged) {
		credit(room.CreatorAccountId, offer.Price)
		pushPurchase(req.accountId, -offer.Price)
	}
	res.json({
		Value: {
			CurrencyBalanceResponse: { AccountId: req.accountId, CurrencyId: offer.CurrencyId, Balance, ModifiedAt: now() },
			TokenBalanceResponse: { Balance: balanceOf(req.accountId), CurrencyType: CURRENCY.RecCenterTokens, Platform: ALL_PLATFORMS },
		},
		Success: true, Error: null, error_id: null,
	})
})

roomEcon.get('/econ/roomOffer/room/:roomId', (_req, res) => res.json([]))

// ---- room consumables ----

const toConsumable = (r) => ({
	RoomConsumableId: r.room_consumable_id, RoomId: r.room_id, Name: r.name, Description: r.description, ImageName: r.image_name, Price: r.price,
	PurchaseCurrencyId: r.purchase_currency_id, ModifiedAt: r.modified_at, MaximumCountPerPurchase: r.max_per_purchase,
})
const consumableRow = (id) => db.prepare('SELECT * FROM room_consumables WHERE lower(room_consumable_id) = lower(?)').get(id)

roomEcon.get('/api/roomconsumables/v1/roomConsumable/room/:roomId', (req, res) => {
	const roomId = int(req.params.roomId)
	if (roomId === undefined) return res.json([])
	res.json(db.prepare('SELECT * FROM room_consumables WHERE room_id = ? ORDER BY created_at, room_consumable_id').all(roomId).map(toConsumable))
})

// Create (no RoomConsumableId) or replace a room's listing.
roomEcon.put('/api/roomconsumables/v1/roomConsumable', requireAccount, (req, res) => {
	const FAILED = 'Failed to save consumable'
	const b = bodyOf(req)
	const name = str(b.Name)?.trim() ?? ''
	if (!name) return envelope(res, null, FAILED)
	const existingId = typeof b.RoomConsumableId === 'string' && b.RoomConsumableId ? b.RoomConsumableId : null
	const existing = existingId ? consumableRow(existingId) : null
	if (existingId && !existing) return envelope(res, null, FAILED)
	const roomId = existing ? existing.room_id : int(b.RoomId)
	if (roomId === undefined) return envelope(res, null, FAILED)
	const allowed = canManage(roomId, req.accountId)
	if (allowed === null) return envelope(res, null, FAILED)
	if (!allowed) return res.status(403).end()
	const pc = b.PriceAndCurrency && typeof b.PriceAndCurrency === 'object' ? b.PriceAndCurrency : {}
	const at = now()
	const id = existing?.room_consumable_id ?? randomUUID()
	db.prepare(`INSERT INTO room_consumables (room_consumable_id, room_id, name, description, image_name, price, purchase_currency_id, max_per_purchase, created_at, modified_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(room_consumable_id) DO UPDATE SET name = excluded.name, description = excluded.description, image_name = excluded.image_name,
			price = excluded.price, purchase_currency_id = excluded.purchase_currency_id, max_per_purchase = excluded.max_per_purchase, modified_at = excluded.modified_at`)
		.run(id, roomId, name, str(b.Description) ?? '', typeof b.ImageName === 'string' ? b.ImageName : null, int(pc.Price) ?? 0,
			typeof pc.CurrencyId === 'string' ? pc.CurrencyId : null, int(b.MaximumCountPerPurchase) ?? 0, at, at)
	envelope(res, toConsumable(consumableRow(id)))
})

// The caller's own stock of a room's consumables (RecFlare answers an empty list; Blueprint had no route).
roomEcon.get('/api/roomconsumables/v1/roomConsumable/room/:roomId/me', optionalAccount, (req, res) => {
	const roomId = int(req.params.roomId)
	if (req.accountId === null || roomId === undefined) return res.json([])
	const rows = db.prepare(`SELECT c.room_consumable_id, i.quantity FROM room_consumables c JOIN room_inventory i ON i.consumable_id = c.room_consumable_id
		WHERE c.room_id = ? AND i.player_id = ? AND i.quantity > 0 ORDER BY c.created_at`).all(roomId, req.accountId)
	res.json(rows.map((r) => ({ PlayerId: req.accountId, ConsumableId: r.room_consumable_id, RoomConsumableId: r.room_consumable_id, Quantity: r.quantity })))
})

// The client gives the caller consumables: { Requests: { <consumable id>: { Quantity } } }.
roomEcon.post('/api/roomconsumables/v1/roomConsumable/awardBulk', requireAccount, (req, res) => {
	const requests = req.body?.Requests
	if (!requests || typeof requests !== 'object' || Array.isArray(requests)) return res.json([])
	res.json(Object.entries(requests).map(([consumableId, request]) => {
		const quantity = Number(request?.Quantity)
		if (!Number.isInteger(quantity)) return { ConsumableId: consumableId, Success: false, Error: 'Invalid quantity', Response: null }
		const row = consumableRow(consumableId)
		if (!row) return { ConsumableId: consumableId, Success: false, Error: 'No such consumable', Response: null }
		db.prepare(`INSERT INTO room_inventory (player_id, consumable_id, quantity) VALUES (?, ?, MAX(0, ?))
			ON CONFLICT(player_id, consumable_id) DO UPDATE SET quantity = MAX(0, room_inventory.quantity + ?)`).run(req.accountId, row.room_consumable_id, quantity, quantity)
		const owned = db.prepare('SELECT quantity FROM room_inventory WHERE player_id = ? AND consumable_id = ?').get(req.accountId, row.room_consumable_id)?.quantity ?? 0
		return { ConsumableId: consumableId, Success: true, Error: null, Response: { PlayerId: req.accountId, ConsumableId: consumableId, Quantity: owned, AwardedAt: now() } }
	}))
})

// ---- room keys ----

const toKey = (r) => ({
	RoomKeyId: r.id, ReplicationId: r.replication_id, RoomId: r.room_id, Name: r.name, Description: r.description, Price: r.price,
	PurchaseCurrencyId: r.purchase_currency_id, CreatedAt: r.created_at, ImageName: r.image_name || null, Type: r.key_type,
})
const getKey = (id) => {
	const row = Number.isInteger(id) ? db.prepare('SELECT * FROM room_keys WHERE id = ?').get(id) : null
	return row ? toKey(row) : null
}
const keyEnvelope = (res, key) => res.json({ Status: key ? KEY_STATUS.OK : KEY_STATUS.Failed, RoomKey: key })
/** Records the player as holding the key. False if they already did. */
const claimKey = (accountId, keyId) =>
	db.prepare('INSERT OR IGNORE INTO room_key_holders (room_key_id, account_id, awarded_at) VALUES (?, ?, ?)').run(keyId, accountId, now()).changes > 0
const releaseKey = (accountId, keyId) => db.prepare('DELETE FROM room_key_holders WHERE room_key_id = ? AND account_id = ?').run(keyId, accountId)

roomEcon.get('/api/roomkeys/v1/mine', requireAccount, (req, res) => {
	res.json(db.prepare('SELECT k.* FROM room_keys k JOIN room_key_holders h ON h.room_key_id = k.id WHERE h.account_id = ? ORDER BY h.awarded_at').all(req.accountId).map(toKey))
})

roomEcon.get('/api/roomkeys/v1/room', (req, res) => {
	const roomId = int(req.query.roomId)
	if (roomId === undefined) return res.json([])
	res.json(db.prepare('SELECT * FROM room_keys WHERE room_id = ? ORDER BY id').all(roomId).map(toKey))
})

roomEcon.post('/api/roomkeys/v1/create', requireAccount, (req, res) => {
	const b = bodyOf(req)
	const roomId = int(b.RoomId)
	const name = str(b.Name)?.trim() ?? ''
	const price = Math.max(0, int(b.Price) ?? 0)
	if (roomId === undefined || !name || price > MAX_KEY_PRICE_TOKENS) return keyEnvelope(res, null)
	const allowed = canManage(roomId, req.accountId)
	if (allowed === null) return keyEnvelope(res, null)
	if (!allowed) return res.status(403).end()
	if (db.prepare('SELECT COUNT(*) AS n FROM room_keys WHERE room_id = ?').get(roomId).n >= MAX_KEYS_PER_ROOM) return keyEnvelope(res, null)
	const id = Number(db.prepare(`INSERT INTO room_keys (replication_id, room_id, key_type, name, description, price, purchase_currency_id, image_name, created_at)
		VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`).run(randomUUID(), roomId, KEY_TYPES[str(b.Type)?.trim()] ?? 0, name, str(b.Description) ?? '', price, now()).lastInsertRowid)
	const key = getKey(id)
	tellRoom(roomId, req.accountId, NOTIFY.LocalRoomKeyCreated, key)
	keyEnvelope(res, key)
})

// Edits one key ("all" is its fields). An empty PurchaseCurrencyId prices it in tokens again.
roomEcon.put('/api/roomkeys/v1/updateAll', requireAccount, (req, res) => {
	const b = bodyOf(req)
	const existing = getKey(int(b.RoomKeyId))
	if (!existing) return keyEnvelope(res, null)
	const allowed = canManage(existing.RoomId, req.accountId)
	if (allowed === null) return keyEnvelope(res, null)
	if (!allowed) return res.status(403).end()
	const name = str(b.Name)?.trim()
	if (name === '') return keyEnvelope(res, null)
	let price = existing.Price
	if (str(b.Price) !== undefined) {
		price = int(b.Price)
		if (price === undefined || price < 0) return keyEnvelope(res, null)
	}
	let currencyId = existing.PurchaseCurrencyId
	const posted = str(b.PurchaseCurrencyId)?.trim()
	if (posted === '') currencyId = null
	else if (posted !== undefined && posted !== currencyId) {
		const currency = getRoomCurrency(posted)
		if (!currency || currency.RoomId !== existing.RoomId) return keyEnvelope(res, null)
		currencyId = currency.CurrencyId
	}
	if (price > (currencyId === null ? MAX_KEY_PRICE_TOKENS : MAX_KEY_PRICE_ROOM_CURRENCY)) return keyEnvelope(res, null)
	const image = str(b.ImageName)?.trim()
	db.prepare('UPDATE room_keys SET name = ?, description = ?, price = ?, purchase_currency_id = ?, image_name = ? WHERE id = ?').run(
		name ?? existing.Name, str(b.Description) ?? existing.Description, price, currencyId, image === undefined ? existing.ImageName : image || null, existing.RoomKeyId)
	keyEnvelope(res, getKey(existing.RoomKeyId))
})

// The client awards the caller keys: a bare array of { RoomKeyId, AccountId }.
roomEcon.post('/api/roomkeys/v1/awardbulk', requireAccount, (req, res) => {
	if (!Array.isArray(req.body)) return res.json([])
	res.json(req.body.map((entry) => {
		const key = getKey(entry?.RoomKeyId)
		if (!key) return { Value: null, Success: false, Error: Number.isInteger(entry?.RoomKeyId) ? 'No such room key' : 'Invalid room key', error_id: null }
		claimKey(req.accountId, key.RoomKeyId)
		return { Value: { RoomKeyId: key.RoomKeyId, AccountId: req.accountId }, Success: true, Error: null, error_id: null }
	}))
})

roomEcon.post('/api/roomkeys/v1/owns/bulk', requireAccount, (req, res) => {
	if (!Array.isArray(req.body)) return res.json([])
	const owns = db.prepare('SELECT 1 FROM room_key_holders WHERE room_key_id = ? AND account_id = ?')
	res.json(req.body.filter((e) => Number.isInteger(e?.AccountId) && Number.isInteger(e?.RoomKeyId))
		.map((e) => ({ AccountId: e.AccountId, RoomKeyId: e.RoomKeyId, DoesPlayerOwnRoomKey: !!owns.get(e.RoomKeyId, e.AccountId) })))
})

// Buying a key priced in tokens. The tokens go to the room's creator.
roomEcon.get('/api/storefronts/v1/buyRoomKey', requireAccount, (req, res) => {
	const key = getKey(int(req.query.RoomKeyId))
	const answer = (code) => res.json({
		RoomKeyResponse: { Status: code === RESULT.OK ? KEY_STATUS.OK : KEY_STATUS.Failed, RoomKey: code === RESULT.OK ? key : null },
		BalanceUpdateResponse: { BalanceUpdates: [{ UpdateResponse: code, Data: key }], Balance: balanceOf(req.accountId), CurrencyType: CURRENCY.RecCenterTokens, Platform: ALL_PLATFORMS },
	})
	const refuse = (code) => {
		pushBalance(req.accountId)
		return answer(code)
	}
	if (!key || key.PurchaseCurrencyId !== null) return refuse(RESULT.NoItemAvailable)
	if ((int(req.query.RequestedPrice) ?? 0) !== key.Price) return refuse(RESULT.RequestedPriceDoesNotMatch)
	const room = getRoomById(key.RoomId)
	if (!room) return refuse(RESULT.NoItemAvailable)
	if (!claimKey(req.accountId, key.RoomKeyId)) return refuse(RESULT.AlreadyOwned)
	if (key.Price > 0 && room.CreatorAccountId !== req.accountId) {
		if (!spend(req.accountId, key.Price)) {
			releaseKey(req.accountId, key.RoomKeyId)
			return refuse(RESULT.NotEnoughCredit)
		}
		credit(room.CreatorAccountId, key.Price)
		pushPurchase(req.accountId, -key.Price)
	}
	audit('economy', `bought the room key "${key.Name}" in ${room.Name} for ${room.CreatorAccountId === req.accountId ? 'nothing (their room)' : key.Price + ' tokens'}`, {
		actor: getAccount(req.accountId)?.username ?? null, accountId: req.accountId, data: { roomId: room.RoomId, roomKeyId: key.RoomKeyId },
	})
	answer(RESULT.OK)
})

// Buying a key priced in the room's own currency.
roomEcon.post('/api/storefronts/v1/PurchaseRoomKeyWithCurrency', requireAccount, (req, res) => {
	const b = bodyOf(req)
	const requested = str(b.RequestedPurchaseCurrencyId)?.trim() ?? ''
	const key = getKey(int(b.RoomKeyId))
	const currencyId = key?.PurchaseCurrencyId ?? requested
	const answer = (sold) => res.json({
		Balance: { AccountId: req.accountId, CurrencyId: currencyId, Balance: roomBalanceOf(currencyId, req.accountId), ModifiedAt: now() },
		RoomKeyResponse: { Status: sold ? KEY_STATUS.OK : KEY_STATUS.Failed, RoomKey: sold ? key : null },
	})
	if (!key || key.PurchaseCurrencyId === null) return answer(false)
	if (requested.toLowerCase() !== key.PurchaseCurrencyId.toLowerCase()) return answer(false)
	if (int(b.RequestedPrice) !== key.Price) return answer(false)
	if (!claimKey(req.accountId, key.RoomKeyId)) return answer(false)
	if (key.Price > 0 && !spendRoomCurrency(key.PurchaseCurrencyId, req.accountId, key.Price)) {
		releaseKey(req.accountId, key.RoomKeyId)
		return answer(false)
	}
	answer(true)
})
