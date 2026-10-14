// Mario 64 in Rec Room: who is a Mario right now, passed between the games in one room.
//
// Each game simulates its own player's Mario (the patch, src/mario) and only has to DRAW the others'. So a game
// that is a Mario sends his look thirty times a second (64 bytes: where, which animation frame, which cap), and this
// passes it to every other game in the same room instance. Nothing of Nintendo's goes through here, and nothing is
// kept: a restart forgets it all, and the games send again.
//
//   wss://<server>/svc/mario/v1?hub=<the id of the game's own live-updates connection>     (who it is: notify.js)
//
//   game -> server      [op][...]                 op 1 a look, 2 "I stopped being Mario", 3 something that happened
//   server -> games     [op][account id, 4 bytes little-endian][...]      the same, with whose it is
//
// The server only reads the op. What a look or an event holds is between the games (patch: MarioNet.cs).
import { WebSocketServer } from 'ws'
import { getAccount } from './accounts.js'
import { accountIdFromRequest } from './jwt.js'
import { presenceOf } from './presence.js'
import { hubAccount } from './recnet/notify.js'

export const MARIO_PATH = '/svc/mario/v1'
const OP = { LOOK: 1, GONE: 2, EVENT: 3 }
const MAX_BYTES = 512        // a look is 67
const MAX_A_SECOND = 90      // thirty looks, and room for events

const games = new Map()      // accountId -> { ws, accountId, room, isMario, count, since }

/** The room instance an account is in right now (null: none the server knows of). */
const roomOf = (accountId) => presenceOf(accountId)?.roomInstance?.roomInstanceId ?? null

function toRoom(from, op, rest) {
	const head = Buffer.alloc(5)
	head.writeUInt8(op, 0)
	head.writeInt32LE(from.accountId, 1)
	const message = Buffer.concat([head, rest])
	for (const game of games.values()) {
		if (game === from || game.room === null || game.room !== from.room) continue
		if (game.ws.readyState === 1) game.ws.send(message)
	}
}

function fromGame(game, data) {
	if (data.length < 1 || data.length > MAX_BYTES) return
	const now = Date.now()
	if (now - game.since >= 1000) { game.since = now; game.count = 0 }
	if (++game.count > MAX_A_SECOND) return
	// which room they are in is the server's own knowledge (where it matched them), never the game's word
	const room = roomOf(game.accountId)
	if (room !== game.room) {
		if (game.isMario) toRoom(game, OP.GONE, Buffer.alloc(0)) // the room they left stops seeing their Mario
		game.room = room
	}
	if (room === null) return
	const op = data.readUInt8(0)
	if (op === OP.LOOK) game.isMario = true
	else if (op === OP.GONE) game.isMario = false
	else if (op !== OP.EVENT) return
	toRoom(game, op, data.subarray(1))
}

function drop(game) {
	if (games.get(game.accountId) !== game) return
	games.delete(game.accountId)
	if (game.isMario) toRoom(game, OP.GONE, Buffer.alloc(0))
}

export function attachMario(server) {
	const wss = new WebSocketServer({ noServer: true })
	server.on('upgrade', (req, socket, head) => {
		const url = new URL(req.url, 'https://local')
		if (url.pathname !== MARIO_PATH) return
		const accountId = accountIdFromRequest(req) ?? hubAccount(url.searchParams.get('hub'))
		if (accountId === null || !getAccount(accountId)) {
			socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
			return socket.destroy()
		}
		wss.handleUpgrade(req, socket, head, (ws) => {
			const old = games.get(accountId)
			if (old) old.ws.close() // one game per account
			const game = { ws, accountId, room: roomOf(accountId), isMario: false, count: 0, since: Date.now() }
			games.set(accountId, game)
			// nothing a game sends may take the server down with it
			ws.on('message', (data) => {
				try { fromGame(game, Buffer.isBuffer(data) ? data : Buffer.concat(data)) } catch { /* dropped */ }
			})
			ws.on('close', () => drop(game))
			ws.on('error', () => drop(game))
		})
	})
}

/** For the panel: how many games are connected, and how many are Marios. */
export const marioStatus = () => ({ games: games.size, marios: [...games.values()].filter((g) => g.isMario).length })
