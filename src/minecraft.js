// RecCraft: the Minecraft world everyone on this server shares. Minecraft's code runs inside each player's
// Rec Room (the BlueprintCraft plugin); the WORLD runs here, next to the Blueprint server, so it is the same
// world for everybody and it keeps going when lunar's own game is closed.
//
//   Rec Room game  <- websocket /svc/minecraft/hub (game token) ->  this file  <- Link, localhost TCP ->  Minecraft
//
// This file starts Minecraft (lunar's MCP-Reborn 1.20.1 build with dev.lunar.reccraft in it), connects to its Link
// and passes each game's calls through with the player's account id in front. Because the game token says who
// is calling, a Steve's name is always his Rec Room @username, and chat goes through the same slur filter as
// everything else. Someone who doesn't own Minecraft connects as a watcher: they see the world, the Steves and
// their names, but can't spawn or build.
//
// Both wire formats are little-endian. Link frame: int length, byte op, int player, int request, payload.
// Game frame (one websocket message): byte op, int request, payload.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { accountData, getAccount } from './accounts.js'
import { DATA_DIR, config } from './config.js'
import { accountIdFromRequest } from './jwt.js'
import { say } from './log.js'
import { getInstance, playersIn, presenceOf } from './presence.js'
import { hubAccount } from './recnet/notify.js'
import { censorSlurs } from './slurs.js'

export const MC_PATH = '/svc/minecraft/hub'

export const OP = {
	HELLO: 0, OPEN: 1, CLOSE: 2, RPC: 3, SPAWN: 4, INPUT: 5, SECTION: 6, SETBLOCK: 7, SETBLOCKS: 8, VIEW: 9, MESH: 10,
	BLOCKNAME: 11, SAY: 12, GROUP: 13, DESPAWN: 14,
	/** game -> this server only: the room's key and shared floor height (JSON back) */
	ROOM: 20,
	READY: 100, REPLY: 101, TICK: 102, CHAT: 103, FRAME: 104, EVENTS: 105,
	/** to a game when it connects: JSON { name, canPlay, op, running } */
	WELCOME: 110,
}

// what a watcher may ask Minecraft: lookups and their own camera, nothing that changes the world as a player
const WATCHER_RPC = ['view ', 'hurt ', 'model ', 'itemmodel ', 'preview ', 'strs ', 'texcolor ']
const NEEDS_PLAY = new Set([OP.SPAWN, OP.INPUT, OP.SETBLOCK, OP.SETBLOCKS, OP.DESPAWN])

const dir = join(DATA_DIR, 'minecraft')
let child = null
let link = null // the connected socket, once Minecraft said READY
let status = 'off' // off | starting | running | stopped
let lastError = ''
const tail = [] // Minecraft's last console lines, for the panel
const games = new Map() // account id -> { ws, account, canPlay, op }

export const minecraftStatus = () => ({
	enabled: config.minecraft.enabled, status, error: lastError, players: [...games.values()].map((g) => ({ id: g.account.id, name: g.account.username, canPlay: g.canPlay })),
	log: tail.slice(-40),
})

/** May this account play as Steve? The panel's "Owns Minecraft" switch; developers always can. */
export function canPlayMinecraft(account) {
	return accountData(account).minecraft === true || account.role === 'Developer'
}

// ---- the Link ----

function frame(op, who, req, payload = Buffer.alloc(0)) {
	const head = Buffer.alloc(13)
	head.writeInt32LE(9 + payload.length, 0)
	head.writeUInt8(op, 4)
	head.writeInt32LE(who, 5)
	head.writeInt32LE(req, 9)
	return Buffer.concat([head, payload])
}

export function text(s) {
	const body = Buffer.from(String(s), 'utf8')
	const head = Buffer.alloc(4)
	head.writeInt32LE(body.length, 0)
	return Buffer.concat([head, body])
}

function toLink(op, who, req, payload) {
	if (link) link.write(frame(op, who, req, payload))
}

function linkKey() {
	const path = join(dir, 'link.key')
	if (!existsSync(path)) writeFileSync(path, randomBytes(24).toString('hex'), { mode: 0o600 })
	return readFileSync(path, 'utf8').trim()
}

/** Connects to Minecraft's Link. Resolves true once it says READY, false if nothing is listening. */
function connectLink() {
	return new Promise((resolve) => {
		const socket = net.connect(config.minecraft.linkPort, '127.0.0.1')
		let buffered = Buffer.alloc(0)
		let ready = false
		socket.setNoDelay(true)
		socket.on('connect', () => socket.write(frame(OP.HELLO, 0, 0, text(linkKey()))))
		socket.on('data', (data) => {
			buffered = buffered.length ? Buffer.concat([buffered, data]) : data
			while (buffered.length >= 4) {
				const length = buffered.readInt32LE(0)
				if (buffered.length < 4 + length) break
				const body = buffered.subarray(4, 4 + length)
				buffered = buffered.subarray(4 + length)
				const op = body.readUInt8(0), who = body.readInt32LE(1), req = body.readInt32LE(5), payload = body.subarray(9)
				if (op === OP.READY && !ready) {
					ready = true
					link = socket
					status = 'running'
					lastError = ''
					say('mc', 'connected to Minecraft')
					for (const game of games.values()) openGame(game) // games that were waiting for it
					resolve(true)
				} else {
					try { fromLink(op, who, req, payload) }
					catch (err) { say('mc', 'a message from Minecraft was dropped: ' + err.message) }
				}
			}
		})
		const gone = () => {
			if (link === socket) {
				link = null
				if (status === 'running') status = 'starting'
				say('mc', 'lost the connection to Minecraft')
				if (config.minecraft.enabled && !stopping) setTimeout(reconnect, 1000)
			}
			resolve(false)
		}
		socket.on('error', gone)
		socket.on('close', gone)
	})
}

let stopping = false
async function reconnect() {
	if (link || stopping) return
	if (!(await connectLink()) && !stopping) setTimeout(reconnect, 1000)
}

function fromLink(op, who, req, payload) {
	if (op === OP.CHAT) {
		const length = payload.readInt32LE(0)
		say('mc', '<' + payload.toString('utf8', 4, 4 + length) + '> ' + payload.toString('utf8', 4 + length))
		return
	}
	const game = games.get(who)
	if (!game || game.ws.readyState !== 1) return
	// A game on a slow connection skips poses and entity frames instead of piling them up (each one replaces the
	// last anyway). Replies and EVENTS (block changes, chat) always go: skipping those loses things for good.
	if (op === OP.TICK && game.ws.bufferedAmount > (game.local ? 4_000_000 : 200_000)) return
	if (op === OP.FRAME && game.ws.bufferedAmount > (game.local ? 4_000_000 : 60_000)) return
	const head = Buffer.alloc(5)
	head.writeUInt8(op, 0)
	head.writeInt32LE(req, 1)
	game.ws.send(Buffer.concat([head, payload]))
}

// ---- games ----

const roomOf = (accountId) => presenceOf(accountId)?.roomInstance?.roomInstanceId ?? 0

// Every game in a Rec Room room has to lay the Minecraft grid over it the same way, or one player's blocks
// sit half a block off for the next. Where the room goes in the Minecraft world comes from its key; how high
// its floor is gets measured by the first game in and kept here for everyone after.
//
// You see someone's Steve and builds only if you are in the same room instance as them. So the key belongs
// to the instance: the room's own place ("roomId:subRoomId", which keeps its builds between visits) goes to
// the instance that is there first, and a second live copy of the same room gets a place of its own ("...#2")
// rather than showing the first one's builds to people who can't see who is building them.
const keyOfInstance = new Map() // live instance id -> key
export function worldKey(instance) {
	const known = keyOfInstance.get(instance.roomInstanceId)
	if (known) return known
	// instances that have ended give their place back
	for (const id of [...keyOfInstance.keys()]) if (!getInstance(id) || playersIn(id).length === 0) keyOfInstance.delete(id)
	const base = instance.roomId + ':' + (instance.subRoomId ?? 0)
	const taken = new Set(keyOfInstance.values())
	let key = base
	for (let n = 2; taken.has(key); n++) key = base + '#' + n
	keyOfInstance.set(instance.roomInstanceId, key)
	return key
}

const roomsPath = join(dir, 'rooms.json')
let rooms = null
function roomInfo(accountId, proposedFloor) {
	if (rooms === null) {
		try { rooms = JSON.parse(readFileSync(roomsPath, 'utf8')) } catch { rooms = {} }
	}
	const instance = presenceOf(accountId)?.roomInstance
	if (!instance) return { key: null, floor: null }
	const key = worldKey(instance)
	const room = (rooms[key] ??= { floor: null })
	if (room.floor === null && Number.isFinite(proposedFloor)) {
		room.floor = proposedFloor
		mkdirSync(dir, { recursive: true })
		writeFileSync(roomsPath, JSON.stringify(rooms, null, 1))
	}
	return { key, floor: room.floor }
}

function openGame(game) {
	const flags = Buffer.from([(game.canPlay ? 1 : 0) | (game.op ? 2 : 0) | (game.local ? 4 : 0)])
	const group = Buffer.alloc(4)
	group.writeInt32LE(roomOf(game.account.id) | 0, 0)
	toLink(OP.OPEN, game.account.id, 0, Buffer.concat([text(game.account.username), flags, group]))
}

function reply(game, req, payload) {
	const head = Buffer.alloc(5)
	head.writeUInt8(OP.REPLY, 0)
	head.writeInt32LE(req, 1)
	if (game.ws.readyState === 1) game.ws.send(Buffer.concat([head, payload]))
}

/** One message from a game. Exported for the tests. */
export function fromGame(game, data) {
	if (!Buffer.isBuffer(data) || data.length < 5) return
	const op = data.readUInt8(0), req = data.readInt32LE(1)
	let payload = data.subarray(5)
	const id = game.account.id
	if (!link) return reply(game, req, Buffer.from('ERR minecraft is not running'))
	if (NEEDS_PLAY.has(op) && !game.canPlay) {
		const no = Buffer.alloc(4)
		no.writeInt32LE(-5, 0)
		return reply(game, req, no)
	}
	switch (op) {
		case OP.RPC: {
			let cmd = payload.toString('utf8')
			if (!game.canPlay && !WATCHER_RPC.some((p) => cmd.startsWith(p))) return reply(game, req, Buffer.from('ERR watching'))
			// chat and commands that say something (/say, /me, /tell...): slurs become [REDACTED], as everywhere else
			if (cmd.startsWith('chat ')) cmd = 'chat ' + censorSlurs(cmd.slice(5))
			// clearing a whole room's builds is for developers: everyone shares the room now
			if (cmd.startsWith('wipe ') && !game.op) return reply(game, req, Buffer.from('ERR not allowed'))
			return toLink(OP.RPC, id, req, Buffer.from(cmd, 'utf8'))
		}
		case OP.SAY: { // a line from Rec Room's chat, to show in Minecraft's
			const line = censorSlurs(payload.toString('utf8')).slice(0, 256).trim()
			if (line) toLink(OP.SAY, id, 0, Buffer.concat([text(game.account.username), Buffer.from(line, 'utf8')]))
			return
		}
		case OP.GROUP: { // "I changed rooms": the room comes from what the server knows, not from the game
			payload = Buffer.alloc(4)
			payload.writeInt32LE(roomOf(id) | 0, 0)
			return toLink(OP.GROUP, id, 0, payload)
		}
		case OP.ROOM: { // "which room am I in, and where is its floor?" Optional float: the floor this game measured
			const proposed = payload.length >= 4 ? payload.readFloatLE(0) : NaN
			const info = roomInfo(id, proposed)
			const group = Buffer.alloc(4)
			group.writeInt32LE(roomOf(id) | 0, 0)
			toLink(OP.GROUP, id, 0, group)
			return reply(game, req, Buffer.from(JSON.stringify(info)))
		}
		case OP.SPAWN: case OP.INPUT: case OP.SECTION: case OP.SETBLOCK: case OP.SETBLOCKS: case OP.VIEW: case OP.MESH:
		case OP.BLOCKNAME: case OP.DESPAWN:
			return toLink(op, id, req, payload)
	}
}

function dropGame(game) {
	if (games.get(game.account.id) !== game) return
	games.delete(game.account.id)
	toLink(OP.CLOSE, game.account.id, 0)
	say('mc', '@' + game.account.username + ' left Minecraft')
}

/** Accepts games on the https server. (The notify hub leaves this path alone.) */
export function attachMinecraft(server) {
	const wss = new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 256 } })
	server.on('upgrade', (req, socket, head) => {
		const url = new URL(req.url, 'https://local')
		if (url.pathname !== MC_PATH) return
		if (!req.headers.authorization && url.searchParams.get('access_token')) {
			req.headers.authorization = 'Bearer ' + url.searchParams.get('access_token')
		}
		// the game's token, or the id of its live hub connection (what the plugin can actually see: Net.cs)
		const accountId = accountIdFromRequest(req) ?? hubAccount(url.searchParams.get('hub'))
		const account = accountId === null ? null : getAccount(accountId)
		if (!account) {
			socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
			return socket.destroy()
		}
		wss.handleUpgrade(req, socket, head, (ws) => {
			const old = games.get(account.id)
			if (old) old.ws.close() // one game per account
			// straight from this PC (not through the tunnel, which also arrives from localhost but says who it's for)
			const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
				&& !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-host']
			const game = { ws, account, canPlay: canPlayMinecraft(account), op: account.role === 'Developer', local }
			games.set(account.id, game)
			// nothing a game sends may take the whole Blueprint server down with it
			ws.on('message', (data) => {
				try { fromGame(game, Buffer.isBuffer(data) ? data : Buffer.concat(data)) }
				catch (err) { say('mc', 'a message from @' + account.username + ' was dropped: ' + err.message) }
			})
			ws.on('close', () => dropGame(game))
			ws.on('error', () => dropGame(game))
			const head = Buffer.alloc(5)
			head.writeUInt8(OP.WELCOME, 0)
			ws.send(Buffer.concat([head, Buffer.from(JSON.stringify({ name: account.username, canPlay: game.canPlay, op: game.op, running: !!link }))]))
			if (link) openGame(game)
			say('mc', '@' + account.username + ' joined Minecraft' + (game.canPlay ? '' : ' (watching)'))
		})
	})
}

// ---- the Minecraft process ----

function note(line) {
	tail.push(line)
	if (tail.length > 200) tail.splice(0, tail.length - 200)
	if (/\[RecCraft\]|ERROR|Exception|Done \(|FAILED|Stopping/.test(line)) say('mc', line.replace(/^\[\d\d:\d\d:\d\d\] /, ''))
}

function javaPath() {
	if (config.minecraft.java) return config.minecraft.java
	for (const home of [process.env.JAVA_HOME, 'C:\\Program Files\\Java\\jdk-21']) {
		if (home && existsSync(join(home, 'bin', 'java.exe'))) return join(home, 'bin', 'java.exe')
	}
	return 'java'
}

function launch() {
	const embedPath = config.minecraft.embedConfig
	if (!embedPath || !existsSync(embedPath)) {
		lastError = 'No Minecraft build found: set minecraft.embedConfig in data/config.json to the reccraft-embed.json the MCP build writes (gradlew writeEmbedConfig).'
		return false
	}
	const embed = JSON.parse(readFileSync(embedPath, 'utf8'))
	mkdirSync(dir, { recursive: true })
	// The world lives in data/minecraft. Its server settings start as a copy of the ones next to the build (the EULA
	// lunar accepted there included); it gets its own port so it never fights the Minecraft inside Rec Room Legacy.
	for (const name of ['eula.txt', 'server.properties', 'log4j2-reccraft.xml']) {
		const from = join(embed.workingDir, name), to = join(dir, name)
		if (existsSync(to) || !existsSync(from)) continue
		if (name === 'server.properties') {
			writeFileSync(to, readFileSync(from, 'utf8').replace(/^server-port=.*$/m, 'server-port=' + config.minecraft.gamePort).replace(/^max-players=.*$/m, 'max-players=40'))
		} else if (name.endsWith('.xml')) {
			// its log file paths are absolute, into the build's own folder: ours go in data/minecraft/logs
			writeFileSync(to, readFileSync(from, 'utf8').replace(/(fileName|filePattern)="[^"]*[\\/]logs[\\/]/g, '$1="logs/'))
		} else copyFileSync(from, to)
	}
	if (!existsSync(join(dir, 'eula.txt'))) {
		lastError = 'Minecraft needs its EULA accepted: put eula.txt (eula=true) in ' + dir
		return false
	}
	const quote = (s) => '"' + String(s).replaceAll('\\', '\\\\') + '"'
	const jvmArgs = embed.jvmArgs.map((a) => (a.startsWith('-Dlog4j.configurationFile=') ? '-Dlog4j.configurationFile=' + join(dir, 'log4j2-reccraft.xml') : a))
	const args = [
		'-Xmx' + config.minecraft.maxHeap, ...jvmArgs,
		'-Dreccraft.link.port=' + config.minecraft.linkPort, '-Dreccraft.link.key=' + linkKey(),
		'-cp', embed.classpath.join(';'), embed.mainClass, 'nogui', '--universe', dir,
	]
	writeFileSync(join(dir, 'java.args'), args.map(quote).join('\n') + '\n')
	child = spawn(javaPath(), ['@' + join(dir, 'java.args')], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
	let pending = ''
	const read = (data) => {
		pending += data.toString('utf8')
		const lines = pending.split(/\r?\n/)
		pending = lines.pop()
		for (const line of lines) if (line.trim()) note(line)
	}
	child.stdout.on('data', read)
	child.stderr.on('data', read)
	child.on('error', (err) => { lastError = 'Could not start Java (' + javaPath() + '): ' + err.message; status = 'stopped'; say('mc', lastError) })
	child.on('exit', (code) => {
		child = null
		if (!stopping) { status = 'stopped'; lastError = 'Minecraft stopped (exit ' + code + '). Its last lines are on the Server page.'; say('mc', lastError) }
	})
	return true
}

/**
 * Starts Minecraft with the server, or picks up one that is already running: Minecraft outlives a server restart
 * (it waits two minutes for the server to come back before it stops itself), so the world never blinks.
 */
export async function startMinecraft() {
	if (!config.minecraft.enabled) return
	mkdirSync(dir, { recursive: true })
	status = 'starting'
	if (await connectLink()) return say('mc', 'Minecraft was already running: picked it back up')
	if (!launch()) { status = 'stopped'; return say('mc', lastError) }
	say('mc', 'starting Minecraft (world in ' + dir + ')')
	reconnect()
}

export function stopMinecraft() {
	stopping = true
	if (link) link.destroy()
	if (child) child.kill()
	status = 'off'
}
