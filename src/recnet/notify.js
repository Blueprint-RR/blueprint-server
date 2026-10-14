// The Notifications service: a SignalR hub over a websocket. It is how the server tells a running game
// about things as they happen: a friend came online, a message arrived, a profile changed. Protocol
// details follow RecFlare's notify worker (MIT, djdevin):
//   - every frame is JSON ending in the 0x1E record separator
//   - handshake: the client sends {"protocol":"json","version":1}, the server answers {} and then
//     invokes OnConnect
//   - a notification is the invocation `Notification` with one argument: the JSON string
//     {"Id": "<type>", "Msg": {...}}
//   - pings (type 6) are echoed
// Notifications for a player who is not connected wait in a queue until they are.
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { WebSocketServer } from 'ws'
import { accountIdFromRequest } from '../jwt.js'
import { say } from '../log.js'
import { stressAccounts } from '../stressids.js'

export const notify = Router()

const RS = '\u001e'
const HUB_PATH = '/svc/notify/hub/v1'
const MAX_QUEUED = 500

const sockets = new Set()        // { ws, accountId, subscriptions:Set, ready }
const queued = new Map()         // accountId -> [payload]

const invocation = (target, args) => JSON.stringify({ type: 1, target, arguments: args }) + RS
const completion = (invocationId, result) => JSON.stringify({ type: 3, invocationId, result }) + RS

function payload(type, data) {
	const msg = {}
	for (const [key, value] of Object.entries(data ?? {})) if (value !== null && value !== undefined) msg[key] = value
	return JSON.stringify({ Id: String(type), Msg: msg })
}

/**
 * A player's own connections. Every notification is addressed to the player it is for, and only their own
 * game hears it. The game does call SubscribeToPlayers for its friends, so delivering to subscribers too
 * (as RecFlare does, whose client never subscribes) handed every friend a copy of the player's gift boxes,
 * purchases, messages and kicks: a friend being kicked kicked everyone following them.
 */
const socketsOf = (accountId) => [...sockets].filter((s) => s.ready && s.accountId === accountId)

function deliver(accountId, text) {
	let delivered = 0
	for (const s of socketsOf(accountId)) {
		s.ws.send(invocation('Notification', [text]))
		delivered++
	}
	return delivered
}

/** Tell one player something. Kept for later if they are not connected. */
export function notifyPlayer(accountId, type, data) {
	const text = payload(type, data)
	if (deliver(accountId, text) > 0) return
	const list = queued.get(accountId) ?? []
	list.push(text)
	if (list.length > MAX_QUEUED) list.splice(0, list.length - MAX_QUEUED)
	queued.set(accountId, list)
}

/** Tell several players something, only if they are connected right now (presence and the like). */
export function notifyPlayers(accountIds, type, data) {
	const text = payload(type, data)
	for (const id of new Set(accountIds)) deliver(id, text)
}

/** Tell everyone who is connected. */
export function broadcast(type, data) {
	const text = payload(type, data)
	let sent = 0
	for (const s of sockets) {
		if (!s.ready) continue
		s.ws.send(invocation('Notification', [text]))
		sent++
	}
	return sent
}

export const connectedAccountIds = () => [...new Set([...sockets].map((s) => s.accountId))]
export const isConnected = (accountId) => [...sockets].some((s) => s.accountId === accountId)

const disconnectListeners = []
/** Calls fn(accountId) when a player's last hub connection closes. */
export const onHubDisconnect = (fn) => disconnectListeners.push(fn)
function dropSocket(entry) {
	if (!sockets.delete(entry)) return // 'error' and 'close' both arrive
	if (isConnected(entry.accountId)) return
	for (const fn of disconnectListeners) fn(entry.accountId)
}

function flush(socket, accountId) {
	const list = queued.get(accountId)
	if (!list?.length) return
	for (const text of list) socket.ws.send(invocation('Notification', [text]))
	queued.delete(accountId)
}

function onMessage(socket, raw) {
	for (const record of String(raw).split(RS)) {
		if (!record) continue
		if (!socket.ready) {
			let protocol = 'json'
			try {
				protocol = JSON.parse(record).protocol ?? 'json'
			} catch {}
			if (protocol !== 'json') {
				socket.ws.send(JSON.stringify({ error: "Unsupported protocol '" + protocol + "'" }) + RS)
				socket.ws.close(1002, 'unsupported protocol')
				return
			}
			socket.ws.send('{}' + RS)
			socket.ready = true
			socket.ws.send(invocation('OnConnect', []))
			flush(socket, socket.accountId)
			continue
		}
		let msg
		try {
			msg = JSON.parse(record)
		} catch {
			continue
		}
		if (msg.type === 6) socket.ws.send(JSON.stringify({ type: 6 }) + RS)
		else if (msg.type === 7) socket.ws.close()
		else if (msg.type === 1) onInvocation(socket, msg)
	}
}

function onInvocation(socket, msg) {
	if (msg.target === 'SubscribeToPlayers') {
		const first = msg.arguments?.[0]
		const list = Array.isArray(first) ? first : Array.isArray(first?.playerIds) ? first.playerIds : Array.isArray(first?.PlayerIds) ? first.PlayerIds : msg.arguments ?? []
		socket.subscriptions = new Set(list.map(Number).filter(Number.isInteger))
		if (msg.invocationId) socket.ws.send(completion(msg.invocationId, null))
	} else if (msg.target === 'GetSubscriptions') {
		if (msg.invocationId) socket.ws.send(completion(msg.invocationId, [...socket.subscriptions]))
	} else if (msg.invocationId) {
		socket.ws.send(JSON.stringify({ type: 3, invocationId: msg.invocationId, error: "Unknown method '" + msg.target + "'" }) + RS)
	}
}

// SignalR negotiation: the client asks first, then opens the websocket with the id it was given.
notify.post('/hub/v1/negotiate', (req, res) => {
	const id = randomUUID()
	res.json({
		negotiateVersion: Number(req.query.negotiateVersion) || 0,
		connectionId: id,
		connectionToken: id,
		availableTransports: [{ transport: 'WebSockets', transferFormats: ['Text'] }],
	})
})

notify.get('/hub/v1', (_req, res) => res.status(426).json({ error: 'Expected a WebSocket upgrade request' }))
notify.get('/', (_req, res) => res.json({ service: 'notify', status: 'ok' }))

/**
 * Whose live hub connection has this id? The id is a random one this server handed to a signed-in game, and it
 * only counts while that game's hub connection is open. The patch uses it to say who it is (watch styles, Redline):
 * it can see the hub's address go by, but not the game's token.
 */
export function hubAccount(connectionId) {
	if (typeof connectionId !== 'string' || connectionId.length < 16) return null
	for (const entry of sockets) if (entry.connectionId === connectionId && entry.ws.readyState === 1) return entry.accountId
	return null
}

/** Accepts the hub's websocket on the game's https server. */
export function attachHub(server) {
	const wss = new WebSocketServer({ noServer: true })
	server.on('upgrade', (req, socket, head) => {
		const url = new URL(req.url, 'https://local')
		if (url.pathname.startsWith('/svc/mario/')) return // the Marios' own websocket (src/mario.js)
		if (url.pathname !== HUB_PATH) return socket.destroy()
		// the token comes as a header, or as ?access_token= (browsers' websockets cannot set headers)
		if (!req.headers.authorization && url.searchParams.get('access_token')) {
			req.headers.authorization = 'Bearer ' + url.searchParams.get('access_token')
		}
		const accountId = accountIdFromRequest(req)
		if (accountId === null) {
			socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
			return socket.destroy()
		}
		wss.handleUpgrade(req, socket, head, (ws) => {
			// the id the game was handed by /negotiate: the patch says who it is with it (hubAccount)
			const entry = { ws, accountId, subscriptions: new Set(), ready: false, connectionId: url.searchParams.get('id') }
			sockets.add(entry)
			ws.on('message', (data) => onMessage(entry, data))
			ws.on('close', () => dropSocket(entry))
			ws.on('error', () => dropSocket(entry))
			if (!stressAccounts.has(accountId)) say('hub', 'account ' + accountId + ' connected')
		})
	})
}
