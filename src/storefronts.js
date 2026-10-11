// The store's storefronts: what each one sells and for how much. The originals ship in static/storefronts;
// the panel's edits are saved as a whole copy in data/storefronts (kept across restarts and updates), and
// that copy is what the game sees. Resetting a storefront deletes the copy.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, ROOT, staticJson } from './config.js'

const ORIGINAL_DIR = join(ROOT, 'static', 'storefronts')
const EDITED_DIR = join(DATA_DIR, 'storefronts')
const file = (type) => `sf${type}.json`

// What each storefront is, where known. 3 is the main store; the rest sell from kiosks and gift-drop shops.
export const STOREFRONT_NAMES = { 3: 'Main store' }

const cache = new Map()
let version = 0
/** Goes up on every edit, so anything built from the storefronts knows to build again. */
export const storefrontVersion = () => version

/** Every storefront there is, by type. */
export function storefrontTypes() {
	const types = new Set()
	for (const dir of [ORIGINAL_DIR, EDITED_DIR]) {
		if (!existsSync(dir)) continue
		for (const name of readdirSync(dir)) {
			const m = /^sf(\d+)\.json$/.exec(name)
			if (m) types.add(Number(m[1]))
		}
	}
	return [...types].sort((a, b) => a - b)
}

export const isEdited = (type) => existsSync(join(EDITED_DIR, file(type)))

/** A storefront as the game gets it (the panel's copy if there is one), or null. */
export function storefront(type) {
	if (!Number.isInteger(type)) return null
	if (!cache.has(type)) {
		let sf = null
		if (isEdited(type)) sf = JSON.parse(readFileSync(join(EDITED_DIR, file(type)), 'utf8'))
		else if (existsSync(join(ORIGINAL_DIR, file(type)))) sf = staticJson(`storefronts/${file(type)}`)
		cache.set(type, sf && Array.isArray(sf.StoreItems) ? sf : null)
	}
	return cache.get(type)
}

/** Saves the panel's copy of a storefront. */
export function saveStorefront(type, sf) {
	mkdirSync(EDITED_DIR, { recursive: true })
	writeFileSync(join(EDITED_DIR, file(type)), JSON.stringify(sf))
	cache.set(type, sf)
	version++
}

/** Back to the original; a storefront the panel made is gone. */
export function resetStorefront(type) {
	rmSync(join(EDITED_DIR, file(type)), { force: true })
	cache.delete(type)
	version++
}
