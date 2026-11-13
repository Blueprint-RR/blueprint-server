// What a holotar recording carries beyond Rec Room's own head and hands (patch: holotar/HolotarTrack.cs): Mario's
// pose, a Skate 3 board, the tools in the recorder's hands. Kept per recording, under the name the game gave the
// holotar's own upload, as the JSON the patch sends:
//
//   PUT /blueprint/holotars/v1/:name     (body: the track, JSON)
//   GET /blueprint/holotars/v1/:name     -> the track, or 404 for a recording without one
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import express, { Router } from 'express'
import { DATA_DIR } from './config.js'

const dir = join(DATA_DIR, 'holotars')
mkdirSync(dir, { recursive: true })
const MAX_BYTES = 16 * 1024 * 1024
// the game's blob names are file names (letters, digits, dots, dashes, underscores): anything else isn't one
const file = (name) => (/^[A-Za-z0-9._-]{1,200}$/.test(name) && !name.includes('..') ? join(dir, name + '.json') : null)

export const holotarsFeed = Router()

holotarsFeed.put('/v1/:name', express.text({ type: '*/*', limit: MAX_BYTES }), (req, res) => {
	const path = file(req.params.name)
	if (!path) return res.status(400).json({ error: 'not a holotar name' })
	// (sent as text; sent as JSON, the server's own JSON reader has parsed it already)
	const body = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body && typeof req.body === 'object' ? JSON.stringify(req.body) : ''
	try {
		const track = JSON.parse(body)
		if (!track || typeof track !== 'object' || !Array.isArray(track.frames)) return res.status(400).json({ error: 'not a holotar track' })
	} catch {
		return res.status(400).json({ error: 'not JSON' })
	}
	writeFileSync(path, body)
	res.status(204).end()
})

holotarsFeed.get('/v1/:name', (req, res) => {
	const path = file(req.params.name)
	if (!path || !existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', 'application/json')
	res.setHeader('Cache-Control', 'no-store')
	res.send(readFileSync(path))
})
