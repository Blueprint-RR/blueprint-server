// The Lists service: the rows on the home screen and room browser ("Hot", "New", "Recently visited").
// Each row answers { Type, Entities }, an entity being a room id as a string; the client looks the
// rooms up itself. A row this server has nothing for answers no entities, which the client hides.
// Ported from RecFlare's lists worker (MIT, djdevin).
import { Router } from 'express'
import { accountIdFromRequest } from '../jwt.js'
import { listableRooms, visitedRooms } from '../rooms.js'

export const lists = Router()

const LIST_SIZE = 20
const ROOMS = 1
const entities = (rooms) => rooms.slice(0, LIST_SIZE).map((room) => ({ Id: String(room.RoomId), Context: null }))

const ROWS = {
	hotlist: () => listableRooms(),
	new: () => listableRooms().filter((r) => !r.IsRRO).sort((a, b) => String(b.CreatedAt ?? '').localeCompare(String(a.CreatedAt ?? ''))),
	recentlyupdated: () => listableRooms().filter((r) => !r.IsRRO),
}

lists.get('/algorithmiclists/:list', (req, res) => {
	const type = Number(req.query.type)
	const echoed = Number.isInteger(type) && type >= 0 ? type : ROOMS
	if (echoed !== ROOMS) return res.json({ Type: echoed, Entities: [] })
	const key = req.params.list.toLowerCase()
	if (key === 'recentlyvisited') {
		const accountId = accountIdFromRequest(req)
		return res.json({ Type: echoed, Entities: accountId === null ? [] : entities(visitedRooms(accountId, 0, LIST_SIZE)) })
	}
	res.json({ Type: echoed, Entities: ROWS[key] ? entities(ROWS[key]()) : [] })
})

lists.get(['/curatedlists', '/curatedlists/bulk'], (_req, res) => res.json([]))
lists.post('/contextualfeatures', (_req, res) => res.json({ success: true, error_id: null, error: null }))
lists.get('/', (_req, res) => res.json({ service: 'lists', status: 'ok' }))
