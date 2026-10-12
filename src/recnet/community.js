// DataCollection, link, commerce, platform notifications, plus the store catalogs. For now these answer the reads the game
// makes as it starts, with nothing in them, so the menus open instead of erroring. Shapes follow
// RecFlare's datacollection, commerce and econ workers (MIT, djdevin).
import { Router } from 'express'
import { staticJson } from '../config.js'
import { storefront } from '../storefronts.js'
import { requireAccount } from './common.js'
import { say } from '../log.js'

// ---- the store ----

export const storefronts = Router()

// A storefront's catalog by id (3 is the general store, the rest are gift-drop stores and the like).
storefronts.get('/api/storefronts/v3/giftdropstore/:id', (req, res) => {
	const sf = /^\d+$/.test(req.params.id) ? storefront(Number(req.params.id)) : null
	if (!sf) {
		say('store', `the game asked for storefront ${req.params.id}, which doesn't exist here`)
		return res.status(404).end()
	}
	res.json(sf)
})
storefronts.get('/api/items/purchaseInfos', (_req, res) => res.json([]))

// ---- link: page-view counters for shared links, thrown away ----

export const link = Router()
link.post('/pageview/consume', (_req, res) => res.json({}))

// ---- commerce: real-money purchases, of which there are none ----
// RecFlare's commerce worker: the SKU catalog the store shows, and empty answers around purchases.

export const commerce = Router()
const skuCatalog = staticJson('commerce-catalog-v1-all.json')
commerce.get('/api/catalog/v1/all', (_req, res) => res.json(skuCatalog))
commerce.get('/purchase/v1/hasspentmoney', (_req, res) => res.json(false))
commerce.all('/purchase/v1/cleanuppending', (_req, res) => res.json([]))
commerce.get('/purchasecampaign/allcurrent/v2', (_req, res) => res.json([]))
commerce.get('/reminder/currentTokenBundles/v2', (_req, res) => res.json([]))
// Nothing is charged; the game just needs a transaction id before it opens the platform store.
commerce.post('/purchase/v1/initiatepurchase', (_req, res) => res.json({ transactionId: 1234567890 }))

// ---- platform notifications: which kinds of notification a player can switch off ----

export const platformNotifications = Router()
platformNotifications.get('/config/categories', (_req, res) => {
	const categories = [{ CategoryId: 2, Importance: 0, Name: 'Friends', Description: 'Friend requests and friend activity', IsMuteable: true }]
	res.json({ Results: categories, TotalResults: categories.length })
})
// Muted notification categories. Nothing stores one yet, so nobody has muted anything.
platformNotifications.get('/preferences', requireAccount, (_req, res) => res.json({ MutedCategories: [] }))
platformNotifications.get('/accounts/:id/receives/GameplayInvites', requireAccount, (_req, res) => res.json(true))

// ---- moderation service: voice moderation settings ----

export const moderationService = Router()
// Voice-moderation vendor credentials. Blank turns it off; an empty object fails to parse ("Failed to download ToxMod configuration").
moderationService.get('/voice/config', (_req, res) => res.json({ AccountId: '', ApiKey: '' }))

// ---- telemetry: accepted and thrown away ----

export const dataCollection = Router()
dataCollection.get('/', (_req, res) => res.json({ service: 'datacollection', status: 'ok' }))
dataCollection.post('/data/heartbeat', (_req, res) => res.json({ Success: true }))
dataCollection.post('/data/event', (_req, res) => res.json({}))
dataCollection.post('/data/events', (_req, res) => res.json([]))
dataCollection.get('/sampling', (_req, res) => res.json({}))
