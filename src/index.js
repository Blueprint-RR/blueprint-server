// The Blueprint server: RecNet for Rec Room build 20230616, and the admin panel that runs it.
//
// One port does everything. The game speaks https; a browser on the same machine can open the admin
// panel over plain http without a certificate warning. The listener looks at the first byte of each
// connection (0x16 starts a TLS handshake) and hands it to the right server.
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { join } from 'node:path'
import express from 'express'
import { adminApi } from './admin/api.js'
import { CONFIG_PATH, ROOT, config, configCreated, GAME_VERSION } from './config.js'
import './db.js'
import { accountIdFromRequest } from './jwt.js'
import { recordRequest, say, toLogFile } from './log.js'
import { touchPresence } from './presence.js'
import { accounts } from './recnet/accounts.js'
import { api } from './recnet/api.js'
import { auth } from './recnet/auth.js'
import { econ } from './recnet/econ.js'
import { img } from './recnet/img.js'
import { apiExtras, econExtras } from './recnet/extras.js'
import { cdn, playerSettings, storage } from './recnet/files.js'
import { chat } from './recnet/chat.js'
import { clubs } from './recnet/clubs.js'
import { commerce, dataCollection, link, moderationService, platformNotifications, storefronts } from './recnet/community.js'
import { customItems } from './recnet/customitems.js'
import { events } from './recnet/events.js'
import { inventions } from './recnet/inventions.js'
import { wallet } from './recnet/wallet.js'
import { store } from './recnet/store.js'
import { bugReporting, testCaseManagement } from './testcases.js'
import { roomEcon } from './recnet/roomecon.js'
import { progression } from './recnet/progression.js'
import { lists } from './recnet/lists.js'
import { images } from './recnet/images.js'
import { moderation } from './recnet/moderation.js'
import { match } from './recnet/match.js'
import { attachHub, notify } from './recnet/notify.js'
import { launcher } from './launcher.js'
import { skinsFeed } from './skins.js'
import { looksFeed } from './looks.js'
import { giftBoxesFeed } from './giftboxes.js'
import { watchStyleFeed } from './watchstyle.js'
import { costumesFeed } from './costumes.js'
import { attachMario } from './mario.js'
import { redlineFeed } from './redline.js'
import { badgesFeed } from './badges.js'
import { holotarsFeed } from './holotars.js'
import { rooms } from './recnet/rooms.js'
import { social } from './recnet/social.js'
import { nameServer } from './recnet/ns.js'
import { certificate } from './tls.js'

const app = express()
app.disable('x-powered-by')
app.set('etag', false)

// Browsers ask for this on their own; it is not the game, so it stays out of the request log.
app.get('/favicon.ico', (_req, res) => res.redirect('/admin/assets/blueprint-logo.png'))

// Log every request once it has been answered, and remember it for the admin panel.
app.use((req, res, next) => {
	const started = Date.now()
	res.on('finish', () => {
		if (req.originalUrl.startsWith('/admin')) return
		// a stress test's own requests (loopback, marked) would bury the log
		if (req.headers['x-blueprint-stress'] === '1' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return
		const stub = res.locals.unanswered === true
		recordRequest({ method: req.method, path: req.originalUrl, status: res.statusCode, ms: Date.now() - started, stub, account: req.accountId })
		const ms = Date.now() - started
		say(stub ? 'STUB' : String(res.statusCode), req.method + ' ' + req.originalUrl + (ms >= 250 ? '   (' + ms + ' ms)' : ''))
	})
	next()
})

// The server does one thing at a time: anything slow holds up every player's every request (their games sit there
// waiting, which looks like the game freezing). This says so when it happens, and the request lines above show
// what took the time.
let lastBeat = Date.now()
setInterval(() => {
	const late = Date.now() - lastBeat - 500
	if (late > 750) say('SLOW', 'the server was stuck for ' + late + ' ms')
	lastBeat = Date.now()
}, 500).unref()

// The game is not consistent about how it sends things: JSON, forms, bare text and raw uploads all turn up.
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true, limit: '10mb' }))
app.use(express.text({ type: ['text/*'], limit: '2mb' }))
app.use(express.raw({ type: ['image/*', 'video/*', 'application/octet-stream', 'multipart/*'], limit: '200mb' }))

// ---- the admin panel ----
app.use('/admin/api', adminApi)
app.use('/launcher', launcher)
app.use('/blueprint/skins', skinsFeed)
app.use('/blueprint/looks', looksFeed)
app.use('/blueprint/giftboxes', giftBoxesFeed)
app.use('/blueprint/watchstyle', watchStyleFeed)
app.use('/blueprint/costumes', costumesFeed)
app.use('/blueprint/redline', redlineFeed)
app.use('/blueprint/badges', badgesFeed)
app.use('/blueprint/holotars', holotarsFeed)
app.use('/admin', express.static(join(ROOT, 'admin'), { etag: false, lastModified: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }))

// ---- RecNet ----

// The game keeps a cache of replies on disk, in a folder every Rec Room install on the PC shares.
// Nothing from here may land in it: a cached reply would be replayed to a different server's client.
app.use((req, res, next) => {
	if (!req.path.startsWith('/admin')) res.setHeader('Cache-Control', 'no-store, no-cache, max-age=0')
	next()
})

// Anyone holding a valid game token counts as online for the next couple of minutes.
app.use('/svc', (req, _res, next) => {
	const id = accountIdFromRequest(req)
	if (id !== null) touchPresence(id)
	next()
})

app.get('/', nameServer)
app.use('/svc/auth', auth)
app.use('/svc/accounts', accounts)
app.use('/svc/bugreporting', bugReporting)
app.use('/svc/api', api, social, moderation, images, events, inventions, customItems, wallet, store, roomEcon, progression, testCaseManagement, apiExtras, playerSettings)
app.use('/svc/econ', wallet, store, roomEcon, progression, econ, econExtras, storefronts)
app.use('/svc/chat', chat)
app.use('/svc/clubs', clubs)
app.use('/svc/datacollection', dataCollection)
app.use('/svc/link', link)
app.use('/svc/img', img)
app.use('/svc/playersettings', playerSettings)
app.use('/svc/match', match)
app.use('/svc/rooms', rooms)
app.use('/svc/notify', notify)
app.use('/svc/storage', storage)
app.use('/svc/cdn', cdn)
app.use('/svc/commerce', commerce)
app.use('/svc/platformnotifications', platformNotifications)
app.use('/svc/lists', lists)
app.use('/svc/moderation', moderationService)

// Nothing above answered. Say so in the log (and in the panel's list of unanswered requests): that
// list is how the next endpoint to build gets chosen.
app.use((req, res) => {
	res.locals.unanswered = true
	res.status(404).end()
})

app.use((err, req, res, _next) => {
	say('ERROR', req.method + ' ' + req.originalUrl + ': ' + (err.stack ?? err))
	if (!res.headersSent) res.status(500).json({ error: 'The server hit an error handling that.' })
})

// An error nothing caught (a websocket handler, a timer) used to end the process: the game froze for everyone and
// the reason scrolled away with the console. Now it is written down and the server keeps serving; whatever request
// hit it fails, the next one doesn't.
process.on('uncaughtException', (err) => {
	say('ERROR', 'uncaught: ' + (err?.stack ?? err))
})
process.on('unhandledRejection', (err) => {
	say('ERROR', 'unhandled rejection: ' + (err?.stack ?? err))
})
toLogFile('---- server starting ----')

// ---- listening ----

const secure = https.createServer(certificate(), app)
attachHub(secure)
attachMario(secure)
const plain = http.createServer(app)

const listener = net.createServer((socket) => {
	socket.once('error', () => socket.destroy())
	socket.once('data', (first) => {
		socket.pause()
		socket.unshift(first)
		;(first[0] === 0x16 ? secure : plain).emit('connection', socket)
		process.nextTick(() => socket.resume())
	})
})

listener.on('error', (err) => {
	if (err.code === 'EADDRINUSE') {
		console.error('Port ' + config.port + ' is already in use. Is the Blueprint server already running?')
	} else {
		console.error(err)
	}
	process.exit(1)
})

listener.listen(config.port, config.bind, () => {
	say('ready', 'Blueprint server for build ' + GAME_VERSION + ' on port ' + config.port)
	say('ready', 'game address:  https://localhost:' + config.port + (config.publicUrl ? '   (friends: ' + config.publicUrl + ')' : ''))
	say('ready', 'admin panel:   http://localhost:' + config.port + '/admin/')
	if (configCreated) say('config', 'made a new config file: ' + CONFIG_PATH)
	const missing = [
		!config.photon.realtimeAppId && 'photonRealtimeAppId (a Photon PUN app: rooms)',
		!config.photon.voiceAppId && 'photonVoiceAppId (a Photon Voice app: voice chat)',
	].filter(Boolean)
	if (missing.length) {
		say('config', 'Photon isn\'t configured yet, so rooms won\'t load. Missing:')
		for (const m of missing) say('config', '  - ' + m)
		say('config', 'Set them on the admin panel\'s Server page, or fill them in in ' + CONFIG_PATH + ' and restart.')
		say('config', 'Free app ids: https://dashboard.photonengine.com (make a PUN app and a Voice app).')
	} else if (!config.photon.chatAppId) say('config', 'photonChatAppId is empty: optional, the game runs without Photon Chat')

})
