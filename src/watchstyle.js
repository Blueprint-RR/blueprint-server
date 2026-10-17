// Watch styles: how each player's watch (and every other menu drawn from the same theme) looks.
//
// The game takes every menu colour, text size and layer depth from one palette (Blueprint/kb/systems/rrui.md,
// "Themes"). The Blueprint patch re-colours that palette from a handful of choices: six colours, a text size, how
// far things stand off the page, the size of the whole menu, bold text. Those choices are a "style".
//
//   here    the presets everyone can pick from, the server's default (what a player who never chose gets), and
//           each player's own saved style
//   patch   GET /blueprint/watchstyle/v1?hub=<id> when the game signs in, PUT to save; the editing happens in the
//           watch (Settings > Visuals, at the bottom)
//
// The game's requests carry no token the patch can read, so the patch says who it is with the id of the game's own
// live-updates connection (hubAccount): it is only good while that game is
// connected, and only the server and that game know it.
import { Router } from 'express'
import { db, getSetting, setSetting } from './db.js'
import { hubAccount } from './recnet/notify.js'

const COLOURS = ['Background', 'Panel', 'Accent', 'Accent2', 'Text', 'TextOnAccent']
const preset = (name, [Background, Panel, Accent, Accent2, Text, TextOnAccent], extra = {}) =>
	({ preset: name, original: false, colors: { Background, Panel, Accent, Accent2, Text, TextOnAccent }, textScale: 1, depth: 1, menuScale: 1, bold: false, ...extra })

/** What every player can start from. "original" is the game's own look, untouched. */
export const WATCH_PRESETS = {
	blueprint: { label: 'Blueprint', ...preset('blueprint', ['#070b1a', '#101936', '#0a6cff', '#00c8ff', '#e9eeff', '#ffffff']) },
	midnight: { label: 'Midnight', ...preset('midnight', ['#08080c', '#15151d', '#8b5cf6', '#22d3ee', '#ececf4', '#ffffff']) },
	sunset: { label: 'Sunset', ...preset('sunset', ['#1b1016', '#2a1a22', '#ff6a3d', '#ffc857', '#ffeee6', '#ffffff']) },
	mint: { label: 'Mint', ...preset('mint', ['#0c1614', '#152522', '#2fd38a', '#0f9f7a', '#e6fff6', '#06281c']) },
	paper: { label: 'Paper', ...preset('paper', ['#f3f5fb', '#ffffff', '#2f6bff', '#0aa975', '#1b2236', '#ffffff']) },
	original: { label: 'Rec Room', ...preset('original', ['#f9f3ef', '#ffffff', '#f15a25', '#0aa975', '#393939', '#ffffff'], { original: true }) },
}

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v)
const clamp = (v, min, max, fallback) => (isNumber(v) ? Math.min(max, Math.max(min, Math.round(v * 1000) / 1000)) : fallback)

/** A style as sent by a game or the panel -> a clean one, or null when it isn't a style at all. */
export function cleanWatchStyle(input) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return null
	const base = WATCH_PRESETS[input.preset] ?? WATCH_PRESETS.blueprint
	const colors = {}
	for (const key of COLOURS) {
		const value = input.colors?.[key]
		colors[key] = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : base.colors[key]
	}
	return {
		preset: typeof input.preset === 'string' && /^[\w-]{1,24}$/.test(input.preset) ? input.preset : 'custom',
		original: input.original === true, colors,
		textScale: clamp(input.textScale, 0.8, 1.3, 1), depth: clamp(input.depth, 0, 1.5, 1), menuScale: clamp(input.menuScale, 0.8, 1.2, 1),
		bold: input.bold === true,
		// the animated background behind the watch's pages (the patch's WatchAnim): which pattern, and how much of it shows
		anim: ANIMS.includes(input.anim) ? input.anim : 'none', animStrength: clamp(input.animStrength, 0, 1, 0.4),
		// how the watch's home page arranges its main buttons (the patch's WatchLayout)
		layout: LAYOUTS.includes(input.layout) ? input.layout : 'classic',
	}
}
const LAYOUTS = ['classic', 'grid', 'compact']
const ANIMS = ['none', 'ripples', 'tide', 'blueprint', 'drift', 'circuit', 'beams', 'stars']

/** The preset a player who never chose gets (a panel setting; "blueprint" until someone changes it). */
export const defaultWatchPreset = () => (getSetting('watchStylePreset') in WATCH_PRESETS ? getSetting('watchStylePreset') : 'blueprint')
export function setDefaultWatchPreset(name) {
	if (!(name in WATCH_PRESETS)) return false
	setSetting('watchStylePreset', name)
	return true
}
const plain = ({ label: _label, ...style }) => style

export function watchStyleOf(accountId) {
	const row = db.prepare('SELECT style FROM watch_styles WHERE account_id = ?').get(accountId)
	return row ? cleanWatchStyle(JSON.parse(row.style)) : null
}
export function saveWatchStyle(accountId, style) {
	db.prepare('INSERT INTO watch_styles (account_id, style, updated_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET style = excluded.style, updated_at = excluded.updated_at')
		.run(accountId, JSON.stringify(style), new Date().toISOString())
}
export const forgetWatchStyle = (accountId) => db.prepare('DELETE FROM watch_styles WHERE account_id = ?').run(accountId).changes > 0

export const watchStyleFeed = Router()

// Everything the patch needs in one answer. Without ?hub= (or with one the server doesn't know): the presets and the
// default only, so the menus are themed before the game has signed in.
watchStyleFeed.get('/v1', (req, res) => {
	const accountId = hubAccount(String(req.query.hub ?? ''))
	res.setHeader('Cache-Control', 'no-store')
	res.json({
		signedIn: accountId !== null,
		style: accountId === null ? null : watchStyleOf(accountId),
		default: plain(WATCH_PRESETS[defaultWatchPreset()]),
		presets: Object.entries(WATCH_PRESETS).map(([key, p]) => ({ key, label: p.label, style: plain(p) })),
	})
})

watchStyleFeed.put('/v1', (req, res) => {
	const accountId = hubAccount(String(req.query.hub ?? ''))
	if (accountId === null) return res.status(401).json({ error: 'The server does not know this game. Styles save once the game is signed in.' })
	const style = cleanWatchStyle(req.body)
	if (!style) return res.status(400).json({ error: 'That is not a watch style.' })
	saveWatchStyle(accountId, style)
	res.json({ style })
})

// Back to the server's default.
watchStyleFeed.delete('/v1', (req, res) => {
	const accountId = hubAccount(String(req.query.hub ?? ''))
	if (accountId === null) return res.status(401).json({ error: 'The server does not know this game.' })
	forgetWatchStyle(accountId)
	res.json({ style: null, default: plain(WATCH_PRESETS[defaultWatchPreset()]) })
})
