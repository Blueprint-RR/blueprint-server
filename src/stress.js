// Stress tests, run from the panel. A swarm of made-up players (Stress_1, Stress_2, ...) plays against
// this server through its real game API over loopback, the way the game would: logging in, profiles,
// friends, messages and chat, room browsing, matchmaking, saving builds, the store, gifts, photos,
// inventions, clubs, events, XP and cheers, reports, and live hub connections. Each player loops
// through actions from the areas picked, as fast as the server answers, until the time is up.
//
// What comes back: per action, how many, how many the server refused (4xx: often fine, such as a
// friend request that already exists), how many failed (5xx or no answer), and latency percentiles;
// requests per second, memory and event-loop delay over time; and how many hub frames arrived.
// Afterwards everything the swarm made is removed (accounts, rooms, saves, files, chats, clubs,
// events, reports...) and anything left by a run that didn't finish (a crash, a restart) is swept up at the next start and after every run.
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import WebSocket from 'ws'
import { createAccount, deleteAccount, mergeAccountData } from './accounts.js'
import { GAME_VERSION, config, DATA_DIR } from './config.js'
import { db } from './db.js'
import { issueAccessToken } from './jwt.js'
import { say } from './log.js'
import { clearPresence } from './presence.js'
import { deleteRoom } from './rooms.js'
import { stressAccounts } from './stressids.js'

export const MAX_PLAYERS = 300
export const MAX_SECONDS = 600
const IMAGE_DIR = join(DATA_DIR, 'images')
const CDN_ROOM_DIR = join(DATA_DIR, 'cdn', 'room')
const SAMPLE_CAP = 20_000 // latencies kept per action (a random sample beyond this)

// A 1x1 PNG, for photo uploads.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const FORM = 'application/x-www-form-urlencoded'
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const form = (fields) => new URLSearchParams(fields).toString()

// ---- the actions, by area ----
// Each is (player, run) => a request. `other` is another swarm player, so nothing touches real players.

const other = (p, run) => {
	if (run.players.length < 2) return p
	let o
	do o = pick(run.players)
	while (o === p)
	return o
}

export const AREAS = {
	accounts: {
		label: 'Accounts and profiles',
		actions: {
			'account me': (p) => p.get('/svc/accounts/account/me'),
			'account bulk': (p, run) => p.get('/svc/accounts/account/bulk?' + run.players.slice(0, 20).map((x) => 'id=' + x.id).join('&')),
			'set bio': (p) => p.send('PUT', '/svc/accounts/account/me/bio', form({ bio: 'stress test ' + Date.now() }), FORM),
			'player settings': (p) => p.get('/svc/playersettings/playersettings'),
		},
	},
	social: {
		label: 'Friends and messages',
		actions: {
			'friend request': (p, run) => p.send('POST', '/svc/api/api/relationships/v2/sendfriendrequest?id=' + other(p, run).id),
			'accept friend': (p, run) => p.send('POST', '/svc/api/api/relationships/v2/acceptfriendrequest?id=' + other(p, run).id),
			relationships: (p) => p.get('/svc/api/api/relationships/v2/get'),
			'send message': (p, run) => p.send('POST', '/svc/api/api/messages/v2/send', form({ ToPlayerId: other(p, run).id, Type: 0, Data: 'hi' }), FORM),
			inbox: (p) => p.get('/svc/api/api/messages/v2/get'),
		},
	},
	chat: {
		label: 'Chat (Messages app)',
		actions: {
			'chat message': (p, run) => p.send('POST', '/svc/chat/thread', form({ ids: other(p, run).id, messageContents: JSON.stringify({ Type: 0, Version: 1, Data: 'stress ' + Date.now() }) }), FORM),
			'chat threads': (p) => p.get('/svc/chat/thread?maxCount=50&mode=0'),
		},
	},
	rooms: {
		label: 'Rooms and browsing',
		actions: {
			'hot rooms': (p) => p.get('/svc/rooms/rooms/hot?skip=0&take=9'),
			'search rooms': (p) => p.get('/svc/rooms/rooms/search?query=' + pick(['rec', 'paint', 'dodge', 'stress', 'park'])),
			'room by id': (p) => p.get('/svc/rooms/rooms/' + pick([2, 3, 6, 8, 10, 25])),
			'rooms bulk': (p) => p.get('/svc/rooms/rooms/bulk?id=2&id=3&id=6&id=8&id=10'),
			'home rows': (p) => p.get('/svc/lists/algorithmiclists/HotList?type=1'),
			'make a room': async (p) => {
				if (p.roomsMade >= 3) return p.get('/svc/rooms/rooms/ownedby/me')
				p.roomsMade++
				return p.send('POST', '/svc/rooms/rooms/25/clone', form({ name: `Stress${p.id}x${p.roomsMade}` }), FORM)
			},
			'cheer a room': (p) => p.send('PUT', '/svc/rooms/rooms/' + pick([2, 3, 8]) + '/interactionby/me/cheer'),
		},
	},
	match: {
		label: 'Matchmaking and presence',
		actions: {
			'go to a room': (p) => p.send('POST', '/svc/match/goto/room/' + pick(['RecCenter', 'Park', 'Dodgeball', 'Paintball'])),
			'go to dorm': (p) => p.send('POST', '/svc/match/goto/dorm'),
			heartbeat: (p) => p.send('POST', '/svc/match/player/heartbeat'),
			presence: (p, run) => p.get('/svc/match/player?' + run.players.slice(0, 10).map((x) => 'id=' + x.id).join('&')),
			'photon token': (p) => p.get('/svc/rooms/photon_access_token'),
		},
	},
	saving: {
		label: 'Saving builds',
		actions: {
			'upload and save dorm': async (p, run) => {
				if (!p.dorm) {
					const id = await (await p.get('/svc/rooms/dormroom/me')).json().catch(() => null)
					const room = id ? await (await p.get('/svc/rooms/rooms/' + id)).json().catch(() => null) : null
					if (!room?.SubRooms?.length) return p.get('/svc/rooms/dormroom/me')
					p.dorm = { id: room.RoomId, sub: room.SubRooms[0].SubRoomId }
				}
				const body = new FormData()
				body.append('FileType', '1')
				body.append('file', new Blob([Buffer.from('stress build ' + randomUUID())]), 'room.dat')
				const up = await p.send('POST', '/svc/storage/upload', body)
				const stored = await up.json().catch(() => null)
				if (!stored?.filename) return up
				run.files.push(join(CDN_ROOM_DIR, stored.filename))
				return p.send('POST', `/svc/rooms/rooms/${p.dorm.id}/subrooms/${p.dorm.sub}/data`, JSON.stringify({ SubRoomData: { Filename: stored.filename, Hash: 'stress' }, PersistenceVersion: 200 }), 'application/json')
			},
		},
	},
	econ: {
		label: 'Store, tokens and gifts',
		actions: {
			balance: (p) => p.get('/svc/econ/api/storefronts/v4/balance/2'),
			'buy a consumable': (p) => p.send('POST', '/svc/econ/api/storefronts/v2/buyItem', JSON.stringify({ StorefrontType: 3, PurchasableItemId: 2168, CurrencyType: 2, RequestedPrice: 20 }), 'application/json'),
			'avatar items': (p) => p.get('/svc/econ/api/avatar/v4/items'),
			gifts: (p) => p.get('/svc/econ/api/avatar/v2/gifts'),
			consumables: (p) => p.get('/svc/econ/api/consumables/v2/getUnlocked'),
			storefront: (p) => p.get('/svc/econ/api/storefronts/v3/giftdropstore/' + pick([2, 3, 300, 2000])),
		},
	},
	images: {
		label: 'Photos',
		actions: {
			'upload a photo': async (p) => {
				const body = new FormData()
				body.append('image', new Blob([PNG], { type: 'image/png' }), 'photo.png')
				body.append('imgMeta', JSON.stringify({ savedImageType: 1, roomId: 2, accessibility: 1, description: 'stress' }))
				return p.send('POST', '/svc/api/api/images/v4/uploadsaved', body)
			},
			'room photos': (p) => p.get('/svc/api/api/images/v4/room/2?sort=1&filter=1&take=50&skip=0'),
			'player photos': (p, run) => p.get('/svc/api/api/images/v5/player/' + other(p, run).id + '?sort=0'),
			'load an image': (p) => p.get('/svc/img/' + pick(['RecCenter.jpg', 'Park.jpg', 'tip.jpg', 'DefaultProfileImage.jpg'])),
		},
	},
	creations: {
		label: 'Inventions and avatar items',
		actions: {
			'search inventions': (p) => p.get('/svc/api/api/inventions/v2/search?value=' + pick(['', 'gun', '%23dormskin']) + '&skip=0&take=100'),
			'featured inventions': (p) => p.get('/svc/api/api/inventions/v1/featured'),
			'my inventions': (p) => p.get('/svc/api/api/inventions/v2/mine'),
			'featured avatar items': (p) => p.get('/svc/api/api/customAvatarItems/v1/featured'),
		},
	},
	clubs: {
		label: 'Clubs',
		actions: {
			'search clubs': (p) => p.get('/svc/clubs/club/search?sort=0&count=30'),
			'my clubs': (p) => p.get('/svc/clubs/club/mine/member'),
			'make a club': async (p) => {
				if (p.clubMade) return p.get('/svc/clubs/club/mine/member')
				p.clubMade = true
				return p.send('POST', '/svc/clubs/club/create', form({ name: 'Stress Club ' + p.id, description: 'stress test', category: 'Social', joinability: 'Open' }), FORM)
			},
		},
	},
	events: {
		label: 'Events',
		actions: {
			'all events': (p) => p.get('/svc/api/api/playerevents/v1/all'),
			'make an event': async (p) => {
				if (p.eventMade) return p.get('/svc/api/api/playerevents/v1/all')
				p.eventMade = true
				const start = Date.now() + 3600_000
				return p.send('POST', '/svc/api/api/playerevents/v2', JSON.stringify({ PlayerEvent: { Name: 'Stress ' + p.id, Description: 'stress', RoomId: 2, StartTime: new Date(start).toISOString(), EndTime: new Date(start + 3600_000).toISOString(), Accessibility: 1 } }), 'application/json')
			},
		},
	},
	progression: {
		label: 'XP, levels and cheers',
		actions: {
			'game reward': (p) => p.send('POST', '/svc/econ/api/gamerewards/v1/request', form({ rewardType: 'GameEnd', giftContext: pick(['Dodgeball', 'Paintball', 'Soccer', 'LaserTag']) }), FORM),
			progression: (p, run) => p.get('/svc/api/api/players/v2/progression/bulk?' + run.players.slice(0, 10).map((x) => 'id=' + x.id).join('&')),
			reputation: (p, run) => p.get('/svc/api/api/playerReputation/v2/bulk?id=' + other(p, run).id),
			cheer: (p, run) => p.send('POST', '/svc/api/api/PlayerCheer/v1/create', form({ PlayerIdTo: other(p, run).id, CheerCategory: pick([0, 10, 20, 30, 40]) }), FORM),
		},
	},
	reports: {
		label: 'Reports',
		actions: {
			report: (p, run) => p.send('POST', '/svc/api/api/PlayerReporting/v3/create', form({ PlayerIdReported: other(p, run).id, ReportCategory: 103, Details: 'stress test' }), FORM),
		},
	},
	config: {
		label: 'Startup and config calls',
		actions: {
			'game configs': (p) => p.get('/svc/api/api/gameconfigs/v1/all'),
			'loading tips': (p) => p.get('/svc/cdn/config/LoadingScreenTipData'),
			'community board': (p) => p.get('/svc/api/api/communityboard/v2/current'),
			'name server': (p) => p.get('/'),
		},
	},
	hub: {
		label: 'Live hub connections',
		actions: {}, // every player holds a hub socket open for the whole run; frames are counted
	},
}

// ---- running ----

let current = null // the run in progress, or the last one

export const stressStatus = () => (current ? report(current) : null)

function baseUrl() {
	const host = ['0.0.0.0', '::', ''].includes(config.bind) ? '127.0.0.1' : config.bind
	return `http://${host.includes(':') ? `[${host}]` : host}:${config.port}`
}

function newStat(name, area) {
	return { name, area, count: 0, ok: 0, refused: 0, errors: 0, samples: [], seen: 0, lastError: '' }
}

function record(stat, ms, status, error) {
	stat.count++
	if (error || status >= 500) {
		stat.errors++
		stat.lastError = error ? String(error).slice(0, 200) : 'HTTP ' + status
	} else if (status >= 400) stat.refused++
	else stat.ok++
	// keep a fair sample of latencies once there are too many to keep
	stat.seen++
	if (stat.samples.length < SAMPLE_CAP) stat.samples.push(ms)
	else {
		const i = Math.floor(Math.random() * stat.seen)
		if (i < SAMPLE_CAP) stat.samples[i] = ms
	}
}

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0)
const round = (n) => Math.round(n * 10) / 10

/**
 * How well the server held up, once a run has numbers: a score out of 100, stars out of 5 and a word.
 * It loses points for server errors (up to 40), slow answers (p95 across every call, up to 30), a
 * blocked event loop (its p99, up to 20) and hub sockets that didn't stay connected (up to 10).
 */
export function rateRun({ total, actions, eventLoopDelay, hub }) {
	if (!total.count) return null
	const scale = (value, good, bad, points) => Math.min(points, Math.max(0, ((value - good) / (bad - good)) * points))
	const p95 = actions.reduce((sum, a) => sum + a.p95 * a.count, 0) / total.count
	const lost = {
		errors: Math.min(40, (total.errors / total.count) * 400),
		speed: scale(p95, 100, 2000, 30),
		eventLoop: eventLoopDelay ? scale(eventLoopDelay.p99Ms, 50, 1000, 20) : 0,
		hub: hub?.sockets ? (1 - hub.connected / hub.sockets) * 10 : 0,
	}
	const score = Math.round(Math.max(0, 100 - Object.values(lost).reduce((a, b) => a + b, 0)))
	const word = score >= 85 ? 'good' : score >= 60 ? 'okay' : score >= 35 ? 'bad' : 'shitty'
	return { score, stars: Math.max(1, Math.round(score / 20)), word, p95Ms: round(p95), lost: Object.fromEntries(Object.entries(lost).map(([k, v]) => [k, round(v)])) }
}

function report(run) {
	const now = run.endedAt ?? Date.now()
	const elapsed = Math.max(0.001, ((run.runEndedAt ?? now) - (run.runStartedAt ?? now)) / 1000)
	const actions = [...run.stats.values()].filter((s) => s.count).map((s) => {
		const sorted = [...s.samples].sort((a, b) => a - b)
		return {
			name: s.name, area: s.area, count: s.count, ok: s.ok, refused: s.refused, errors: s.errors, lastError: s.lastError,
			p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), p99: round(percentile(sorted, 99)), max: round(sorted.at(-1) ?? 0),
			perSecond: round(s.count / elapsed),
		}
	}).sort((a, b) => b.p95 - a.p95)
	const total = actions.reduce((t, a) => ({ count: t.count + a.count, ok: t.ok + a.ok, refused: t.refused + a.refused, errors: t.errors + a.errors }), { count: 0, ok: 0, refused: 0, errors: 0 })
	const totals = { ...total, perSecond: round(total.count / elapsed) }
	return {
		rating: run.phase === 'done' || run.phase === 'stopped' ? rateRun({ total: totals, actions, eventLoopDelay: run.lag, hub: run.hub }) : null,
		id: run.id, by: run.by, phase: run.phase, error: run.error ?? null,
		settings: run.settings, startedAt: new Date(run.startedAt).toISOString(), endedAt: run.endedAt ? new Date(run.endedAt).toISOString() : null,
		elapsedSeconds: round(run.runStartedAt ? (Math.min(now, run.runEndedAt ?? now) - run.runStartedAt) / 1000 : 0),
		total: totals,
		actions, timeline: run.timeline,
		hub: run.hub, eventLoopDelay: run.lag, cleanup: run.cleanup ?? null,
	}
}

/**
 * Starts a run: { players, seconds, areas, keep }. Returns the run's report, or { error } when one is
 * already going or the settings are out of range.
 */
export function startStress({ players = 20, seconds = 30, areas = Object.keys(AREAS) } = {}, by = '') {
	if (current && !['done', 'stopped', 'failed'].includes(current.phase)) return { error: 'A stress test is already running.' }
	players = Math.floor(Number(players))
	seconds = Math.floor(Number(seconds))
	if (!(players >= 1 && players <= MAX_PLAYERS)) return { error: `Pick 1 to ${MAX_PLAYERS} players.` }
	if (!(seconds >= 5 && seconds <= MAX_SECONDS)) return { error: `Pick 5 to ${MAX_SECONDS} seconds.` }
	areas = (Array.isArray(areas) ? areas : []).filter((a) => a in AREAS)
	if (!areas.length) return { error: 'Pick at least one area to test.' }
	const run = {
		id: randomUUID(), by, phase: 'setting up', settings: { players, seconds, areas },
		startedAt: Date.now(), players: [], stats: new Map(), timeline: [], files: [], sockets: [],
		hub: { sockets: 0, connected: 0, frames: 0 }, lag: null, stop: false,
	}
	current = run
	run.done = execute(run).catch((err) => {
		run.phase = 'failed'
		run.error = err.message
		say('stress', 'failed: ' + err.stack)
		// a run that fails still leaves nothing behind
		for (const ws of run.sockets) ws.terminate()
		try { run.cleanup = cleanUp(run) } catch (e) { say('stress', 'clean-up failed: ' + e.message) }
		sweepLeftovers()
	}).finally(() => { run.endedAt ??= Date.now() })
	return report(run)
}

export function stopStress() {
	if (!current || ['done', 'stopped', 'failed'].includes(current.phase)) return false
	current.stop = true
	return true
}

/** For tests: waits for the current run to finish. */
export const stressDone = () => current?.done ?? Promise.resolve()

async function execute(run) {
	const base = baseUrl()
	const { players: count, seconds, areas } = run.settings
	say('stress', `starting: ${count} players for ${seconds}s on ${areas.join(', ')} (by ${run.by || '?'})`)

	// the swarm
	for (let i = 0; i < count; i++) {
		const n = nextStressNumber()
		const account = createAccount({ username: 'Stress_' + n, displayName: 'Stress ' + n, steamId: null, role: 'Player' })
		mergeAccountData(account.id, { stressPlayer: true, testPlayer: false })
		const token = issueAccessToken({ accountId: account.id, steamId: null, role: 'Player', issuer: base, version: GAME_VERSION })
		const headers = { authorization: 'Bearer ' + token, 'x-blueprint-stress': '1' }
		stressAccounts.add(account.id)
		const send = (method, path, body, type) =>
			fetch(base + path, { method, headers: body === undefined || body instanceof FormData ? headers : { ...headers, 'content-type': type }, body })
		run.players.push({ id: account.id, token, send, get: (path) => send('GET', path), roomsMade: 0 })
	}

	// live hub sockets
	if (areas.includes('hub')) {
		run.hub.sockets = run.players.length
		await Promise.all(run.players.map(async (p) => {
			try {
				const neg = await (await p.send('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()
				// the hub only speaks wss (as the game does); this is the server's own self-signed certificate
				const ws = new WebSocket(base.replace(/^http/, 'wss') + '/svc/notify/hub/v1?id=' + neg.connectionToken, {
					headers: { authorization: 'Bearer ' + p.token, 'x-blueprint-stress': '1' }, rejectUnauthorized: false,
				})
				run.sockets.push(ws)
				await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
				ws.on('message', (data) => { run.hub.frames += String(data).split('\u001e').filter(Boolean).length })
				ws.on('error', () => {})
				ws.send(JSON.stringify({ protocol: 'json', version: 1 }) + '\u001e')
				run.hub.connected++
			} catch { /* counted as not connected */ }
		}))
	}

	const actions = areas.flatMap((area) => Object.entries(AREAS[area].actions).map(([name, fn]) => ({ name, area, fn })))
	for (const a of actions) run.stats.set(a.name, newStat(a.name, a.area))

	// sampling once a second: throughput, memory, event-loop delay
	const lag = monitorEventLoopDelay({ resolution: 10 })
	lag.enable()
	let lastCount = 0
	const sampler = setInterval(() => {
		const count = [...run.stats.values()].reduce((n, s) => n + s.count, 0)
		const mem = process.memoryUsage()
		run.timeline.push({ t: run.timeline.length + 1, requests: count - lastCount, rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576), lagMs: round(lag.max / 1e6) })
		lastCount = count
		lag.reset()
	}, 1000)
	const lagTotal = monitorEventLoopDelay({ resolution: 10 })
	lagTotal.enable()

	run.phase = 'running'
	run.runStartedAt = Date.now()
	const deadline = run.runStartedAt + seconds * 1000
	if (actions.length) {
		await Promise.all(run.players.map(async (p) => {
			while (Date.now() < deadline && !run.stop) {
				const a = pick(actions)
				const stat = run.stats.get(a.name)
				const t0 = performance.now()
				try {
					const res = await a.fn(p, run)
					await res.arrayBuffer().catch(() => null) // read it all, as the game would
					record(stat, performance.now() - t0, res.status)
				} catch (err) {
					record(stat, performance.now() - t0, 0, err.message)
				}
			}
		}))
	} else {
		while (Date.now() < deadline && !run.stop) await new Promise((r) => setTimeout(r, 200))
	}
	run.runEndedAt = Date.now()
	clearInterval(sampler)
	lag.disable()
	lagTotal.disable()
	run.lag = { meanMs: round(lagTotal.mean / 1e6), p99Ms: round(lagTotal.percentile(99) / 1e6), maxMs: round(lagTotal.max / 1e6) }

	for (const ws of run.sockets) ws.terminate()
	run.phase = 'cleaning up'
	run.cleanup = cleanUp(run)
	const swept = sweepLeftovers()
	run.cleanup.players += swept.players
	run.cleanup.files += swept.files
	run.phase = run.stop ? 'stopped' : 'done'
	run.endedAt = Date.now()
	const r = report(run)
	say('stress', `${run.phase}: ${r.total.count} requests (${r.total.perSecond}/s), ${r.total.errors} errors, ${r.total.refused} refused`)
}

function nextStressNumber() {
	let n = 1
	while (db.prepare('SELECT 1 FROM accounts WHERE username = ?').get('Stress_' + n)) n++
	return n
}

// Columns that name an account, in any table.
const ACCOUNT_COLUMNS = ['account_id', 'player_id', 'owner_id', 'other_id', 'from_player_id', 'to_player_id', 'creator_id', 'reporter_id', 'reported_id', 'sender_id', 'banned_by', 'moderator_id']
const LEAVE_ALONE = new Set(['accounts', 'rooms', 'audit', 'settings', 'schema_version', 'panel_logins', 'panel_sessions', 'whitelist', 'sqlite_sequence'])

/** Removes everything the swarm made. Returns what went. */
export function cleanUp(run) {
	const ids = run.players.map((p) => p.id)
	const out = { players: ids.length, rooms: 0, rows: 0, files: 0, problems: [] }
	if (!ids.length) return out
	const marks = ids.map(() => '?').join(',')
	for (const id of ids) clearPresence(id)
	// their rooms (dorms included), with saves and interactions
	for (const r of db.prepare(`SELECT id FROM rooms WHERE creator_id IN (${marks})`).all(...ids)) {
		try { deleteRoom(r.id); out.rooms++ } catch (err) { out.problems.push('room ' + r.id + ': ' + err.message) }
	}
	// their photos' files
	for (const r of db.prepare(`SELECT name FROM images WHERE player_id IN (${marks})`).all(...ids)) {
		rmSync(join(IMAGE_DIR, r.name), { force: true })
		out.files++
	}
	for (const file of run.files) { rmSync(file, { force: true }); out.files++ }
	// every row that names one of them
	const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name).filter((t) => !LEAVE_ALONE.has(t))
	for (const table of tables) {
		const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name).filter((c) => ACCOUNT_COLUMNS.includes(c))
		for (const col of cols) {
			try { out.rows += db.prepare(`DELETE FROM ${table} WHERE ${col} IN (${marks})`).run(...ids).changes } catch (err) { out.problems.push(`${table}.${col}: ${err.message}`) }
		}
	}
	// chats left with nobody in them
	out.rows += db.prepare('DELETE FROM chat_threads WHERE id NOT IN (SELECT DISTINCT thread_id FROM chat_members)').run().changes
	for (const id of ids) { deleteAccount(id); stressAccounts.delete(id) }
	return out
}

/**
 * Whatever earlier runs left behind: stress players still in the database (a run cut short by a restart
 * or a crash), and photos whose player no longer exists (their files too). Run at startup and after every run.
 */
export function sweepLeftovers() {
	const out = { players: 0, files: 0 }
	if (current && !['done', 'stopped', 'failed'].includes(current.phase)) return out // not mid-run
	const left = db.prepare(`SELECT id FROM accounts WHERE json_extract(data, '$.stressPlayer') = 1`).all().map((r) => ({ id: r.id }))
	if (left.length) {
		const done = cleanUp({ players: left, files: [] })
		out.players += done.players
		out.files += done.files
	}
	const orphans = db.prepare('SELECT id, name FROM images WHERE player_id NOT IN (SELECT id FROM accounts)').all()
	for (const img of orphans) {
		rmSync(join(IMAGE_DIR, img.name), { force: true })
		db.prepare('DELETE FROM image_cheers WHERE image_id = ?').run(img.id)
		db.prepare('DELETE FROM images WHERE id = ?').run(img.id)
		out.files++
	}
	if (out.players || out.files) say('stress', `swept up ${out.players} leftover stress player(s) and ${out.files} leftover file(s)`)
	return out
}

// a run cut short by a restart left its players behind
try { sweepLeftovers() } catch (err) { say('stress', 'sweep failed: ' + err.message) }
