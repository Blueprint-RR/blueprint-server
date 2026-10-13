// End-to-end check of RecCraft's shared world, with the real Minecraft: starts a throwaway Blueprint server that
// starts Minecraft next to it, then connects two games the way the plugin does. One plays as Steve (the first
// account is a Developer), one only watches (as someone without Minecraft). Needs Java and lunar's MCP build, so
// it is run by hand, not by npm test:
//
//   node tools/mc-check.mjs [path to reccraft-embed.json]
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const embed = process.argv[2] ?? 'C:\\Users\\lunar\\Documents\\steveworks\\mcp-reborn-1.20\\build\\reccraft-embed.json'
const OP = { RPC: 3, SPAWN: 4, INPUT: 5, SECTION: 6, SETBLOCK: 7, VIEW: 9, MESH: 10, BLOCKNAME: 11, SAY: 12, GROUP: 13, DESPAWN: 14, REPLY: 101, TICK: 102, FRAME: 104, EVENTS: 105, WELCOME: 110 }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => Number(execFileSync(process.execPath, ['-e',
	"const s = require('net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close() })"]))

const port = freePort(), linkPort = freePort(), gamePort = freePort() // its own ports: the real server's Minecraft may be running
const dataDir = mkdtempSync(join(tmpdir(), 'blueprint-mc-check-'))
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/index.js', import.meta.url))], {
	env: { ...process.env, BLUEPRINT_PORT: String(port), BLUEPRINT_DATA: dataDir, BLUEPRINT_BIND: '127.0.0.1', BLUEPRINT_MINECRAFT: '1', BLUEPRINT_MC_EMBED: embed, BLUEPRINT_MC_LINK_PORT: String(linkPort), BLUEPRINT_MC_GAME_PORT: String(gamePort) },
	stdio: ['ignore', 'pipe', 'inherit'],
})
let connected = false
server.stdout.on('data', (d) => {
	const s = String(d)
	if (s.includes('connected to Minecraft')) connected = true
	for (const line of s.split('\n')) if (line.includes('[mc]')) console.log('  ' + line.trim())
})

let failed = 0
const check = (ok, what, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + what + (detail ? '  ' + detail : '')); if (!ok) failed++ }
const done = (code) => { server.kill(); process.exit(code) } // Minecraft notices the server is gone and stops itself

const game = 'https://localhost:' + port
const form = (fields) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })

async function player(steamId) {
	const token = (await (await fetch(game + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: steamId, ver: '20230616' }))).json()).access_token
	const id = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub)
	const name = (await (await fetch(game + '/svc/accounts/account/me', { headers: { authorization: 'Bearer ' + token } })).json()).username
	const ws = new WebSocket('wss://localhost:' + port + '/svc/minecraft/hub', { headers: { authorization: 'Bearer ' + token }, rejectUnauthorized: false })
	const p = { id, name, ws, welcome: null, waiting: new Map(), tick: null, ticks: 0, events: [], others: [], next: 1 }
	ws.on('message', (data) => {
		const op = data.readUInt8(0), req = data.readInt32LE(1), body = data.subarray(5)
		if (op === OP.WELCOME) p.welcome = JSON.parse(body.toString())
		else if (op === OP.REPLY) { p.waiting.get(req)?.(body); p.waiting.delete(req) }
		else if (op === OP.TICK) {
			p.ticks++
			let at = 4
			const floats = () => { const n = body.readInt32LE(at); at += 4; const start = at; at += n * 4; return { n, start } }
			const str = () => { const n = body.readInt32LE(at); at += 4; const s = body.toString('utf8', at, at + n); at += n; return s }
			const pose = floats()
			p.pose = pose.n ? [body.readFloatLE(pose.start), body.readFloatLE(pose.start + 4), body.readFloatLE(pose.start + 8)] : null
			const count = body.readInt32LE(at); at += 4
			p.others = []
			for (let i = 0; i < count; i++) {
				const oid = body.readInt32LE(at); at += 4
				const oname = str(), opose = floats()
				floats() // armor
				p.others.push({ id: oid, name: oname, x: body.readFloatLE(opose.start), y: body.readFloatLE(opose.start + 4), z: body.readFloatLE(opose.start + 8), main: str(), off: str() })
			}
			p.tickBytes = body.length
		} else if (op === OP.FRAME) { p.frames = (p.frames ?? 0) + 1; p.frameFloats = body.readInt32LE(0); p.frameBytes = (p.frameBytes ?? 0) + body.length; (p.frameKinds ??= new Set()).add(body.toString('base64').slice(0, 4000)) }
		else if (op === OP.EVENTS) p.events.push(...body.toString('utf8').split('\n'))
	})
	await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
	p.ask = (op, payload = Buffer.alloc(0)) => new Promise((resolve) => {
		const req = p.next++
		p.waiting.set(req, resolve)
		const head = Buffer.alloc(5)
		head.writeUInt8(op, 0); head.writeInt32LE(req, 1)
		ws.send(Buffer.concat([head, payload]))
	})
	p.tell = (op, payload = Buffer.alloc(0)) => { const head = Buffer.alloc(5); head.writeUInt8(op, 0); ws.send(Buffer.concat([head, payload])) }
	p.rpc = async (cmd) => (await p.ask(OP.RPC, Buffer.from(cmd))).toString()
	return p
}
const doubles = (...v) => { const b = Buffer.alloc(v.length * 8); v.forEach((x, i) => b.writeDoubleLE(x, i * 8)); return b }
const ints = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeInt32LE(x, i * 4)); return b }
const setBlock = (p, x, y, z, id) => p.ask(OP.SETBLOCK, Buffer.concat([ints(x, y, z), Buffer.from(id)])).then((b) => b.readInt32LE(0))

try {
	for (let i = 0; i < 50; i++) { try { await fetch(game + '/'); break } catch { await wait(100) } }
	console.log('server up on ' + port + ', waiting for Minecraft (first start makes the world)...')
	for (let i = 0; i < 180 && !connected; i++) await wait(1000)
	check(connected, 'Minecraft started next to the server and the Link connected')
	if (!connected) done(1)

	const steve = await player('76561190000000001'), watcher = await player('76561190000000002')
	await wait(500)
	check(steve.welcome?.canPlay === true && steve.welcome.name === steve.name, 'first account may play as Steve', JSON.stringify(steve.welcome))
	check(watcher.welcome?.canPlay === false, 'second account (no Minecraft) only watches', JSON.stringify(watcher.welcome))

	// a floor, then Steve on it
	check(await setBlock(steve, 8, 64, 8, 'minecraft:stone') === 1, 'Steve\'s game can set a block')
	check(await setBlock(watcher, 8, 70, 8, 'minecraft:stone') === -5, 'the watcher cannot')
	check((await steve.ask(OP.SPAWN, doubles(8.5, 65, 8.5))).readInt32LE(0) === 1, 'Steve spawns')
	check((await watcher.ask(OP.SPAWN, doubles(8.5, 65, 8.5))).readInt32LE(0) === -5, 'the watcher cannot spawn')
	watcher.tell(OP.VIEW, doubles(10, 66, 10))
	await wait(1500)

	check(steve.ticks > 10 && steve.pose !== null, 'Steve\'s game gets a pose every tick', 'ticks ' + steve.ticks + ' at ' + steve.pose?.map((v) => v.toFixed(2)))
	const seen = watcher.others.find((o) => o.id === steve.id)
	check(!!seen && seen.name === steve.name, 'the watcher sees Steve with his Rec Room name', JSON.stringify(seen))
	check(steve.others.length === 0, 'Steve sees no other Steves (the watcher has none)')
	const inv = await steve.rpc('inv')
	check(/^\d+;\d+;/.test(inv), 'Steve\'s inventory answers', inv.slice(0, 40))
	check((await watcher.rpc('inv')) === 'ERR watching', 'the watcher has no inventory')
	const colour = await watcher.rpc('texcolor block/gold_block')
	check(/^\d+ \d+ \d+ 255$/.test(colour), 'the watcher is told a texture\'s colour (no textures are sent)', colour)
	const room = JSON.parse((await watcher.ask(20, Buffer.alloc(0))).toString())
	check('key' in room && 'floor' in room, 'the room question answers', JSON.stringify(room))

	// Steve walks: the watcher sees him move
	const before = seen ? seen.x : 0
	const input = Buffer.alloc(17); input.writeFloatLE(0, 0); input.writeFloatLE(1, 4); input.writeFloatLE(-90, 8); input.writeFloatLE(0, 12); input.writeUInt8(0, 16)
	for (let i = 0; i < 4; i++) await setBlock(steve, 9 + i, 64, 8, 'minecraft:stone')
	steve.tell(OP.INPUT, input)
	await wait(1000)
	input.writeFloatLE(0, 4); steve.tell(OP.INPUT, input)
	const moved = watcher.others.find((o) => o.id === steve.id)
	check(!!moved && Math.abs(moved.x - before) > 1, 'the watcher sees Steve walk', 'x ' + before.toFixed(2) + ' -> ' + moved?.x.toFixed(2))

	// Steve builds: the watcher is told the block changed, and reads it back
	watcher.events.length = 0
	check(await setBlock(steve, 10, 66, 10, 'minecraft:gold_block') === 1, 'Steve places a gold block')
	await wait(600)
	const change = watcher.events.find((e) => e.startsWith('B 10 66 10 '))
	check(!!change, 'the watcher is told about the block live', change ?? watcher.events.slice(0, 5).join(' | '))
	const section = await watcher.ask(OP.SECTION, ints(0, 4, 0))
	const state = section.readUInt8(0) === 1 ? section.readUInt16LE(1 + ((2 * 16 + 10) * 16 + 10) * 2) : -1
	const blockName = (await watcher.ask(OP.BLOCKNAME, ints(state))).toString()
	check(blockName === 'minecraft:gold_block', 'the watcher reads the build from the world', blockName)

	// chat: Minecraft -> everyone, Rec Room -> Minecraft, slurs redacted
	const word = /censorSlurs\('shut up you (\S+) lol'\)/.exec(readFileSync(fileURLToPath(new URL('../test/slurs.test.js', import.meta.url)), 'utf8'))?.[1]
	steve.events.length = 0; watcher.events.length = 0
	await steve.rpc('chat hello from minecraft')
	await steve.rpc('chat you ' + word)
	watcher.tell(OP.SAY, Buffer.from('hello from rec room'))
	await wait(600)
	check(watcher.events.includes('C <' + steve.name + '> hello from minecraft'), 'Minecraft chat reaches the watcher under Steve\'s Rec Room name')
	check(steve.events.includes('C <' + watcher.name + '> hello from rec room'), 'Rec Room chat reaches Minecraft')
	check(watcher.events.includes('C <' + steve.name + '> you [REDACTED]'), 'slurs in Minecraft chat are redacted', watcher.events.filter((e) => e.startsWith('C ')).length + ' chat lines')

	// a mob near the watcher: its frames only go out when it moves, at half the tick rate at most
	// (on a floor of its own: on the one-block row Steve walked along it can step off into the void)
	await steve.rpc('chat /fill 6 64 4 14 64 12 minecraft:stone')
	await steve.rpc('chat /summon minecraft:pig 10.5 65 8.5')
	watcher.frames = 0
	await wait(1500)
	check(watcher.frames > 0 && watcher.frameFloats > 100, 'the watcher is sent the pig', 'frames ' + watcher.frames + ', ' + watcher.frameFloats + ' floats each, a tick is ' + watcher.tickBytes + ' bytes')
	check(watcher.frames <= 17, 'entity frames come at half rate at most', watcher.frames + ' in 1.5 s')

	// a Rec Room enemy egg: everyone in the room is told, so whichever game is the room's master can hatch it
	steve.events.length = 0; watcher.events.length = 0
	await steve.rpc('creative 0 reccraft:goblin_basic_ground_melee_spawn_egg 1')
	await steve.rpc('select 0')
	const used = await steve.rpc('use 12 64 8 1 12.5 65 8.5')
	await wait(400)
	check(watcher.events.some((e) => e.startsWith('R 0 ')) && steve.events.some((e) => e.startsWith('R 0 ')), 'a Rec Room enemy egg is announced to everyone in the room, not just its user', used + ' / ' + (watcher.events.find((e) => e.startsWith('R ')) ?? 'nothing for the watcher'))

	// TNT: the watcher hears the explosion and is told every block it took
	watcher.events.length = 0
	await steve.rpc('chat /summon minecraft:tnt 8.5 65 6.5 {Fuse:10}')
	await wait(2000)
	const gone = watcher.events.filter((e) => /^B -?\d+ -?\d+ -?\d+ 0$/.test(e)).length
	check(watcher.events.some((e) => e.startsWith('X ')) && gone > 0, 'TNT: the watcher gets the explosion and the blocks it destroyed', gone + ' blocks gone')

	// leaving: Steve's game closes, the watcher stops seeing him
	steve.ws.close()
	await wait(800)
	// nobody is Steve now: Minecraft must keep the mobs alive for someone who is only watching
	watcher.frames = 0
	watcher.frameKinds = new Set()
	await wait(10000) // long enough for a pig to look around or wander
	check(watcher.frameKinds.size >= 2, 'with no Steve left, the pig still moves for the watcher (mobs are not frozen)', watcher.frameKinds.size + ' different frames in 10 s')
	check(!watcher.others.some((o) => o.id === steve.id), 'Steve disappears for the watcher when his game leaves')
} catch (err) {
	console.error(err)
	failed++
}
console.log(failed ? failed + ' FAILED' : 'ALL PASS')
done(failed ? 1 : 0)
