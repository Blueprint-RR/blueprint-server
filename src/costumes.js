// Costumes: a clothing type of its own. A costume replaces a player's Rec Room avatar with another game's character
// (the first: Team Fortress 2's Soldier, Scout, Heavy and Spy); taking it off gives them their own player back. The
// patch draws and plays them (patch/src/costumes); the server keeps who wears what, so it lasts across rooms and
// sessions and everyone in a room sees it.
//
//   GET    /blueprint/costumes/v1?hub=<id>[&accounts=1,2,3]   yours (with ?hub=) and the listed players' costumes
//   PUT    /blueprint/costumes/v1?hub=<id>   { game, costume, options }   wear one
//   DELETE /blueprint/costumes/v1?hub=<id>                                  take it off
//
// The game's requests carry no token the patch can read, so the patch says who it is with its live-updates
// connection id (hubAccount), as the watch style does.
import { Router } from 'express'
import { db } from './db.js'
import { hubAccount } from './recnet/notify.js'

/** Every costume there is: game -> its characters and the options each takes. */
export const COSTUMES = {
	tf2: {
		label: 'Team Fortress 2',
		costumes: ['soldier', 'scout', 'heavy', 'spy'],
		options: { team: ['red', 'blu'], uber: 'bool', rocketJumper: 'bool (Soldier)' },
	},
}

/** A costume as sent by a game -> a clean one, or null. */
export function cleanCostume(input) {
	if (!input || typeof input !== 'object') return null
	const game = COSTUMES[input.game]
	if (!game || !game.costumes.includes(input.costume)) return null
	const o = input.options && typeof input.options === 'object' ? input.options : {}
	return { game: input.game, costume: input.costume, options: { team: o.team === 'blu' ? 'blu' : 'red', uber: o.uber === true, rocketJumper: input.costume === 'soldier' && o.rocketJumper === true } }
}

export function costumeOf(accountId) {
	const row = db.prepare('SELECT game, costume, options FROM costumes WHERE account_id = ?').get(accountId)
	return row ? cleanCostume({ game: row.game, costume: row.costume, options: JSON.parse(row.options) }) : null
}
export function wearCostume(accountId, c) {
	db.prepare('INSERT INTO costumes (account_id, game, costume, options, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET game = excluded.game, costume = excluded.costume, options = excluded.options, updated_at = excluded.updated_at')
		.run(accountId, c.game, c.costume, JSON.stringify(c.options), new Date().toISOString())
}
export const takeOffCostume = (accountId) => db.prepare('DELETE FROM costumes WHERE account_id = ?').run(accountId).changes > 0

export const costumesFeed = Router()

costumesFeed.get('/v1', (req, res) => {
	const me = hubAccount(String(req.query.hub ?? ''))
	const ids = String(req.query.accounts ?? '').split(',').map((x) => Number(x)).filter((x) => Number.isSafeInteger(x) && x > 0).slice(0, 64)
	const others = {}
	for (const id of ids) { const c = costumeOf(id); if (c) others[id] = c }
	res.setHeader('Cache-Control', 'no-store')
	res.json({ signedIn: me !== null, mine: me === null ? null : costumeOf(me), costumes: others, games: COSTUMES })
})

costumesFeed.put('/v1', (req, res) => {
	const me = hubAccount(String(req.query.hub ?? ''))
	if (me === null) return res.status(401).json({ error: 'The server does not know this game yet.' })
	const c = cleanCostume(req.body)
	if (!c) return res.status(400).json({ error: 'That is not a costume.' })
	wearCostume(me, c)
	res.json({ mine: c })
})

costumesFeed.delete('/v1', (req, res) => {
	const me = hubAccount(String(req.query.hub ?? ''))
	if (me === null) return res.status(401).json({ error: 'The server does not know this game yet.' })
	takeOffCostume(me)
	res.json({ mine: null })
})
