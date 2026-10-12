// Builds static/storefronts/sf3.json, the main store, from RecFlare's dump of the real Rec Room store
// (apps/econ/static/storefronts/sf3-2025.json, MIT, djdevin). Only what was really sold, at its real price,
// and only items this build (20230616) is known to have (static/client-items.json, from 2023-era data: the
// old store, the other storefronts, the wardrobe, default items and quest rewards). Custom (UGC) listings
// and anything not sold for tokens are left out.
// Usage: node tools/build-store.mjs <path to sf3-2025.json>
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const dump = process.argv[2]
if (!dump) {
	console.error('usage: node tools/build-store.mjs <path to sf3-2025.json>')
	process.exit(1)
}

const base = (desc) => desc.split(',')[0]
const client = read(join(root, 'static', 'client-items.json'))
const knownItems = new Set(client.avatarItems)
const knownSkins = new Set(client.equipment)
const knownConsumables = new Set(client.consumables)

const TOKENS = 2
const tokenPrices = (list) => (list ?? []).filter((p) => p.CurrencyType === TOKENS).map((p) => ({ ...p, StorefrontSaleData: null }))
const src = read(dump)
const kept = []
const dropped = { unknown: 0, custom: 0, notForTokens: 0 }
for (const item of src.StoreItems) {
	const d = item.GiftDrop
	if (d.CustomAvatarItemId) { dropped.custom++; continue }
	const known = d.AvatarItemDesc ? knownItems.has(base(d.AvatarItemDesc))
		: d.EquipmentModificationGuid ? knownSkins.has(d.EquipmentModificationGuid)
			: d.ConsumableItemDesc ? knownConsumables.has(d.ConsumableItemDesc) : false
	if (!known) { dropped.unknown++; continue }
	const prices = tokenPrices(item.Prices)
	if (!prices.length) { dropped.notForTokens++; continue }
	const sub = tokenPrices(item.SubscriberPrices)
	kept.push({ ...item, IsFeatured: false, Prices: prices, SubscriberPrices: sub.length ? sub : prices.map((p) => ({ ...p })) })
}
const out = { NextUpdate: src.NextUpdate, StoreItems: kept, StorefrontType: 3, SubscriberDiscountPercent: src.SubscriberDiscountPercent ?? 10 }
writeFileSync(join(root, 'static', 'storefronts', 'sf3.json'), JSON.stringify(out, null, '\t') + '\n')
const kinds = { clothing: 0, skins: 0, consumables: 0 }
for (const i of kept) kinds[i.GiftDrop.AvatarItemDesc ? 'clothing' : i.GiftDrop.EquipmentModificationGuid ? 'skins' : 'consumables']++
console.log(`main store: ${kept.length} items (${kinds.clothing} clothing, ${kinds.skins} skins, ${kinds.consumables} consumables); left out ${dropped.unknown} this build doesn't have, ${dropped.custom} custom, ${dropped.notForTokens} not sold for tokens`)
