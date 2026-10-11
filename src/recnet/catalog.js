// Every item the game knows (static/catalog.json, built by tools/build-catalog.mjs): what the panel
// gifts from, and what a "devlocker" player has. A devlocker player owns the whole catalog without it
// being written to their inventory, so switching it off takes it all back and leaves what they own.
import { accountData, getAccount } from '../accounts.js'
import { staticJson } from '../config.js'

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
