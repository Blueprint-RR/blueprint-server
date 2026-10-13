// Every item the game knows (static/catalog.json, built by tools/build-catalog.mjs): what the panel
// gifts from, and what a "devlocker" player has. A devlocker player owns the whole catalog without it
// being written to their inventory, so switching it off takes it all back and leaves what they own.
import { accountData, getAccount } from '../accounts.js'
import { staticJson } from '../config.js'
import { db } from '../db.js'

export const catalog = staticJson('catalog.json')

// Plus every item the game's own wardrobe has that no store ever sold (the Bishop set and the like), from
// static/wardrobe.json (tools/build-wardrobe.py). They have no store names, so they go by their prefab's.
{
	const base = (desc) => desc.split(',')[0]
	const known = new Set(catalog.avatarItems.map((i) => base(i.AvatarItemDesc)))
	for (const [desc, name] of Object.entries(staticJson('wardrobe.json'))) {
		if (known.has(base(desc))) continue
		known.add(base(desc))
		catalog.avatarItems.push({ AvatarItemDesc: desc, AvatarItemType: 0, FriendlyName: name, Tooltip: '', Rarity: 0 })
	}
}

// ---- the items database, and taking items out of it (the panel's Items page) ----
// An item taken out is gone from the catalogue (gifting, the store's pickers, a devlocker's "everything") and from
// what players are told they own. Nothing is erased: the entry waits in removed_items, and putting it back restores
// it for everyone who had it.
const LISTS = { avatar: ['avatarItems', 'AvatarItemDesc'], equipment: ['equipment', 'ModificationGuid'], consumable: ['consumables', 'ConsumableItemDesc'] }
export const ITEM_KINDS = Object.keys(LISTS)
export const removedKeys = { avatar: new Set(), equipment: new Set(), consumable: new Set() }
function takeOut(kind, key) {
	const [list, field] = LISTS[kind]
	const at = catalog[list].findIndex((i) => i[field] === key)
	return at < 0 ? null : catalog[list].splice(at, 1)[0]
}
for (const row of db.prepare('SELECT kind, key FROM removed_items').all()) {
	if (!LISTS[row.kind]) continue
	takeOut(row.kind, row.key)
	removedKeys[row.kind].add(row.key)
}

/** A page of the items database. -> { total, items: [{ kind, key, name, rarity, tooltip }] } */
export function listItems(kind, text, offset = 0, limit = 60) {
	const [list, field] = LISTS[kind] ?? LISTS.avatar
	const q = String(text ?? '').trim().toLowerCase()
	const found = catalog[list].filter((i) => !q || (i.FriendlyName ?? '').toLowerCase().includes(q) || String(i[field]).toLowerCase().includes(q) || String(i.PrefabName ?? '').toLowerCase().includes(q))
	return { total: found.length, items: found.slice(offset, offset + limit).map((i) => ({ kind, key: i[field], name: i.FriendlyName || '(unnamed)', rarity: i.Rarity ?? 0, tooltip: i.Tooltip ?? '', tool: i.PrefabName ?? '' })) }
}

/** Takes an item out of the game. -> { item } or { error } */
export function removeItem(kind, key, by = '') {
	if (!LISTS[kind]) return { error: 'No such kind of item.' }
	key = String(key ?? '')
	// what the panel made lives on its own page: taken out here it would come back at the next change there
	if (kind === 'equipment' && db.prepare('SELECT 1 FROM custom_skins WHERE guid = ?').get(key)) return { error: 'That is one of your custom skins: delete it on the Skins page.' }
	if (kind === 'avatar' && db.prepare('SELECT 1 FROM custom_looks WHERE guid = ?').get(key.split(',').slice(1).join(','))) return { error: 'That is one of your custom looks: delete it on the Clothing page.' }
	const item = takeOut(kind, key)
	if (!item) return { error: 'No such item.' }
	db.prepare('INSERT OR REPLACE INTO removed_items (kind, key, name, data, removed_by, removed_at) VALUES (?, ?, ?, ?, ?, ?)')
		.run(kind, key, item.FriendlyName || '(unnamed)', JSON.stringify(item), by, new Date().toISOString())
	removedKeys[kind].add(key)
	return { item }
}

/** Puts back an item that was taken out. -> { item } or { error } */
export function restoreItem(kind, key) {
	const row = LISTS[kind] && db.prepare('SELECT data FROM removed_items WHERE kind = ? AND key = ?').get(kind, String(key ?? ''))
	if (!row) return { error: 'That item was not taken out.' }
	const item = JSON.parse(row.data)
	const [list, field] = LISTS[kind]
	if (!catalog[list].some((i) => i[field] === item[field])) catalog[list].push(item)
	db.prepare('DELETE FROM removed_items WHERE kind = ? AND key = ?').run(kind, String(key))
	removedKeys[kind].delete(String(key))
	return { item }
}

export const removedItems = () => db.prepare('SELECT kind, key, name, removed_by AS removedBy, removed_at AS removedAt FROM removed_items ORDER BY removed_at DESC').all()

export const hasDevLocker = (accountId) => {
	const account = accountId === null || accountId === undefined ? null : getAccount(accountId)
	return !!account && accountData(account).devLocker === true
}

/** Catalog items by search text, for the panel. kind: avatar, equipment or consumable. */
export function searchCatalog(kind, text, limit = 50) {
	const list = kind === 'equipment' ? catalog.equipment : kind === 'consumable' ? catalog.consumables : catalog.avatarItems
	const q = String(text ?? '').trim().toLowerCase()
	const key = (i) => i.AvatarItemDesc ?? i.ModificationGuid ?? i.ConsumableItemDesc
	return list.filter((i) => !q || i.FriendlyName.toLowerCase().includes(q) || key(i).toLowerCase() === q).slice(0, limit)
}
