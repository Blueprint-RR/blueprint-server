// Chat, Clubs and DataCollection, plus the store catalogs. For now these answer the reads the game
// makes as it starts, with nothing in them, so the menus open instead of erroring. Shapes follow
// RecFlare's chat, clubs, datacollection and econ workers (MIT, djdevin).
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { ROOT, staticJson } from '../config.js'
import { requireAccount } from './common.js'

// ---- the store ----

export const storefronts = Router()
const STOREFRONT_DIR = join(ROOT, 'static', 'storefronts')

// A storefront's catalog by id (3 is the general store, the rest are gift-drop stores and the like).
storefronts.get('/api/storefronts/v3/giftdropstore/:id', (req, res) => {
	const id = String(req.params.id)
	if (!/^\d+$/.test(id) || !existsSync(join(STOREFRONT_DIR, 'sf' + id + '.json'))) return res.status(404).end()
	res.json(staticJson('storefronts/sf' + id + '.json'))
})
storefronts.get('/api/items/purchaseInfos', (_req, res) => res.json([]))

// ---- chat (the watch's messages tab, not voice) ----

export const chat = Router()
chat.get('/', (_req, res) => res.json({ service: 'chat', status: 'ok' }))
chat.get('/thread', requireAccount, (_req, res) => res.json([]))
chat.get('/thread/:id', requireAccount, (_req, res) => res.json([]))

// ---- clubs ----

export const clubs = Router()
clubs.get('/', (_req, res) => res.json({ service: 'clubs', status: 'ok' }))
clubs.get(['/club/mine/member', '/club/mine/created', '/account/:accountId/clubs', '/subscription/mine/member'], (_req, res) => res.json([]))
clubs.get(['/announcements/v2/mine/unread', '/announcements/v2/subscription/mine/unread'], (_req, res) => res.json([]))
clubs.get('/club/search', (_req, res) => res.json({ Clubs: [], Results: [], TotalResults: 0 }))
clubs.get('/club/categoryTags', (_req, res) => res.json([]))
clubs.get('/subscription/subscriberCount/:accountId', (_req, res) => res.json(0))
// An account's subscription club and its size; nobody has one yet. A named subscription (rrplus) is {}.
clubs.get('/subscription/details/:id', (req, res) => {
	if (!/^\d+$/.test(req.params.id)) return res.json({})
	res.json({ accountId: Number(req.params.id), clubId: 0, subscriberCount: 0 })
})
// A 404 is the real answer for "you have no home club".
clubs.get('/club/home/me', (_req, res) => res.status(404).end())

// ---- link: page-view counters for shared links, thrown away ----

export const link = Router()
link.post('/pageview/consume', (_req, res) => res.json({}))

// ---- telemetry: accepted and thrown away ----

export const dataCollection = Router()
dataCollection.get('/', (_req, res) => res.json({ service: 'datacollection', status: 'ok' }))
dataCollection.post('/data/heartbeat', (_req, res) => res.json({ Success: true }))
dataCollection.post('/data/event', (_req, res) => res.json({}))
dataCollection.post('/data/events', (_req, res) => res.json([]))
dataCollection.get('/sampling', (_req, res) => res.json({}))
