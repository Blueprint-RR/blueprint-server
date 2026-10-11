// Builds static/catalog.json: every avatar item, equipment skin and consumable the game knows, from
// our storefront files plus RecFlare's full store dump and skin capture (MIT, djdevin).
// Usage: node tools/build-catalog.mjs <recflare econ static/db dir>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dumpDir = process.argv[2]
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const drops = []
for (const f of readdirSync(join(root, 'static', 'storefronts'))) drops.push(...read(join(root, 'static', 'storefronts', f)).StoreItems.map((i) => i.GiftDrop))
if (dumpDir) drops.push(...read(join(dumpDir, 'Watch_EnumValue_3.json')).StoreItems.map((i) => i.GiftDrop))

const avatar = new Map()
const equipment = new Map()
const consumables = new Map()
for (const d of drops) {
	if (d.IsQuery === true) continue
	const base = { FriendlyName: d.FriendlyName ?? '', Tooltip: d.Tooltip ?? '', Rarity: d.Rarity ?? 0 }
	if (d.AvatarItemDesc && !avatar.has(d.AvatarItemDesc)) avatar.set(d.AvatarItemDesc, { AvatarItemDesc: d.AvatarItemDesc, AvatarItemType: d.AvatarItemType ?? 0, ...base })
	else if (d.EquipmentModificationGuid && !equipment.has(d.EquipmentModificationGuid)) {
		equipment.set(d.EquipmentModificationGuid, { PrefabName: d.EquipmentPrefabName, ModificationGuid: d.EquipmentModificationGuid, ...base })
	} else if (d.ConsumableItemDesc && !consumables.has(d.ConsumableItemDesc)) consumables.set(d.ConsumableItemDesc, { ConsumableItemDesc: d.ConsumableItemDesc, ...base })
}
if (dumpDir) {
	for (const s of read(join(dumpDir, 'skins.json'))) {
		if (!equipment.has(s.ModificationGuid)) equipment.set(s.ModificationGuid, { PrefabName: s.PrefabName, ModificationGuid: s.ModificationGuid, FriendlyName: s.FriendlyName ?? '', Tooltip: s.Tooltip ?? '', Rarity: s.Rarity ?? 0 })
	}
}
const out = { avatarItems: [...avatar.values()], equipment: [...equipment.values()], consumables: [...consumables.values()] }
writeFileSync(join(root, 'static', 'catalog.json'), JSON.stringify(out))
console.log(`catalog: ${out.avatarItems.length} avatar items, ${out.equipment.length} equipment skins, ${out.consumables.length} consumables`)
