// End-to-end check of the launcher against the update feed, with the real launcher .exe: a throwaway server,
// files published through the panel's own routes, then "BlueprintLauncher.exe --sync" into an empty folder.
// Run by hand after building the launcher (Windows only):
//
//   node tools/launcher-check.mjs [path to BlueprintLauncher.exe]
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const exe = process.argv[2] ?? fileURLToPath(new URL('../../launcher/blueprint-launcher/dist/BlueprintLauncher.exe', import.meta.url))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const port = Number(execFileSync(process.execPath, ['-e',
	"const s = require('net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close() })"]))
// The launcher only takes a feed signed with the real key (server\data\launcher\signing-key.pem), so the throwaway
// server signs with a copy of it; the copy's folder is deleted at the end. A second throwaway server with a key of
// its own shows a feed signed by anyone else is refused.
const realKey = fileURLToPath(new URL('../data/launcher/signing-key.pem', import.meta.url))
const data = mkdtempSync(join(tmpdir(), 'blueprint-launcher-check-')), strangerData = mkdtempSync(join(tmpdir(), 'blueprint-launcher-stranger-'))
mkdirSync(join(data, 'launcher'), { recursive: true })
copyFileSync(realKey, join(data, 'launcher', 'signing-key.pem'))
const start = (dir, p) => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/index.js', import.meta.url))], {
	env: { ...process.env, BLUEPRINT_PORT: String(p), BLUEPRINT_DATA: dir, BLUEPRINT_BIND: '127.0.0.1' },
	stdio: 'ignore',
})
const strangerPort = Number(execFileSync(process.execPath, ['-e',
	"const s = require('net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close() })"]))
const server = start(data, port), stranger = start(strangerData, strangerPort)
const game = 'https://localhost:' + port
let failed = 0
const check = (ok, what, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + what + (detail ? '  ' + detail : '')); if (!ok) failed++ }

// a zip with no compression, written by hand (what BepInEx's download is to the launcher: files to unpack)
function zip(files) {
	const parts = [], central = []
	let offset = 0
	for (const [name, data] of files) {
		const n = Buffer.from(name), crc = crc32(data)
		const local = Buffer.alloc(30)
		local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26)
		const dirEntry = Buffer.alloc(46)
		dirEntry.writeUInt32LE(0x02014b50, 0); dirEntry.writeUInt16LE(20, 4); dirEntry.writeUInt16LE(20, 6); dirEntry.writeUInt32LE(crc, 16); dirEntry.writeUInt32LE(data.length, 20); dirEntry.writeUInt32LE(data.length, 24); dirEntry.writeUInt16LE(n.length, 28); dirEntry.writeUInt32LE(offset, 42)
		parts.push(local, n, data); central.push(dirEntry, n)
		offset += 30 + n.length + data.length
	}
	const dirBytes = Buffer.concat(central), end = Buffer.alloc(22)
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16)
	return Buffer.concat([...parts, dirBytes, end])
}

try {
	for (let i = 0; i < 50; i++) { try { await fetch(game + '/'); break } catch { await wait(100) } }
	let cookie = null
	const panel = async (method, path, body, type = 'application/json') => {
		const send = () => fetch('http://localhost:' + port + '/admin/api' + path, {
			method, headers: { 'content-type': type, 'x-blueprint-panel': '1', ...(cookie ? { cookie } : {}) },
			body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body,
		})
		const res = await send().catch(send)   // (a kept-alive socket the server closed meanwhile: once more)
		const set = res.headers.get('set-cookie')
		if (set) cookie = set.split(';')[0]
		return { status: res.status, body: await res.json().catch(() => null) }
	}
	await panel('POST', '/setup', { username: 'owner', password: 'a long test password' })

	const patch = Buffer.from('MZ the patch, version one'), extra = Buffer.from('some other file')
	const loader = zip([['winhttp.dll', Buffer.from('MZ doorstop')], ['BepInEx/core/BepInEx.Unity.IL2CPP.dll', Buffer.from('MZ bepinex')]])
	await panel('POST', '/launcher/files?path=BepInEx/plugins/BlueprintPatch.dll', patch, 'application/octet-stream')
	await panel('POST', '/launcher/files?path=' + encodeURIComponent('BepInEx/Blueprint/extra/notes.txt'), extra, 'application/octet-stream')
	// the mod loader's zip, served from here so the check downloads nothing from the internet
	await panel('POST', '/launcher/files?path=' + encodeURIComponent('tools/loader.bin'), loader, 'application/octet-stream')
	const loaderUrl = game + '/launcher/file/' + createHash('sha256').update(loader).digest('hex') + '?as=bepinex.zip'
	const saved = await panel('PATCH', '/launcher', { version: '3.1.4', notes: 'check', bepinexUrl: loaderUrl, bepinexSha256: createHash('sha256').update(loader).digest('hex') })
	check(saved.status === 200 && saved.body.version === '3.1.4', 'the panel publishes files and a version')

	const run = (dir) => { try { execFileSync(exe, ['--sync', game, dir], { timeout: 120000 }); return 0 } catch (e) { return e.status ?? 1 } }
	const dir = mkdtempSync(join(tmpdir(), 'blueprint-launcher-game-'))
	const code = run(dir)
	const log = existsSync(join(dir, 'launcher-sync.log')) ? readFileSync(join(dir, 'launcher-sync.log'), 'utf8') : '(no log)'
	check(code === 0 && log.includes('OK'), 'the launcher updates an empty folder', log.trim().split(/\r?\n/).join(' / '))
	check(existsSync(join(dir, 'winhttp.dll')) && existsSync(join(dir, 'BepInEx', 'core', 'BepInEx.Unity.IL2CPP.dll')), 'it unpacked the mod loader into the game folder')
	check(readFileSync(join(dir, 'BepInEx', 'plugins', 'BlueprintPatch.dll')).equals(patch), 'the patch is in BepInEx/plugins, byte for byte')
	check(readFileSync(join(dir, 'BepInEx', 'Blueprint', 'extra', 'notes.txt')).equals(extra), 'a file in a new subfolder landed too')
	check(/^Url = https:\/\/localhost:\d+\r?$/m.test(readFileSync(join(dir, 'BepInEx', 'config', 'blueprint.patch.cfg'), 'utf8')), "the patch's config points at the server")

	// a second run changes nothing; a newer patch is picked up; an existing config keeps its other lines
	check(run(dir) === 0 && readFileSync(join(dir, 'launcher-sync.log'), 'utf8').includes('downloaded 0'), 'a second run downloads nothing')
	const patch2 = Buffer.from('MZ the patch, version two')
	await panel('POST', '/launcher/files?path=BepInEx/plugins/BlueprintPatch.dll', patch2, 'application/octet-stream')
	const { writeFileSync } = await import('node:fs')
	writeFileSync(join(dir, 'BepInEx', 'config', 'blueprint.patch.cfg'), '[Server]\r\n\r\nUrl = https://old.example\r\n\r\n[Debug]\r\n\r\nLogHttp = true\r\n')
	check(run(dir) === 0 && readFileSync(join(dir, 'BepInEx', 'plugins', 'BlueprintPatch.dll')).equals(patch2), 'a newer patch replaces the old one')
	const cfg = readFileSync(join(dir, 'BepInEx', 'config', 'blueprint.patch.cfg'), 'utf8')
	check(cfg.includes('Url = ' + game) && cfg.includes('LogHttp = true') && !cfg.includes('old.example'), 'an existing config gets the new address and keeps its other settings')

	// a mod loader that isn't the one the feed names is never unpacked
	const fresh = mkdtempSync(join(tmpdir(), 'blueprint-launcher-game-'))
	await panel('PATCH', '/launcher', { bepinexUrl: loaderUrl, bepinexSha256: '0'.repeat(64) })
	check(run(fresh) !== 0 && !existsSync(join(fresh, 'winhttp.dll')) && readFileSync(join(fresh, 'launcher-sync.log'), 'utf8').includes("didn't match"), 'a mod loader with the wrong hash is refused')
	rmSync(fresh, { recursive: true, force: true })

	// a server signing with some other key gets nothing installed
	for (let i = 0; i < 50; i++) { try { await fetch('https://localhost:' + strangerPort + '/'); break } catch { await wait(100) } }
	const other = mkdtempSync(join(tmpdir(), 'blueprint-launcher-game-'))
	let refused
	try { execFileSync(exe, ['--sync', 'https://localhost:' + strangerPort, other], { timeout: 120000 }); refused = false } catch { refused = true }
	check(refused && readFileSync(join(other, 'launcher-sync.log'), 'utf8').includes("isn't signed by Blueprint") && !existsSync(join(other, 'BepInEx', 'plugins')), 'a feed signed by anyone else is refused')
	rmSync(other, { recursive: true, force: true })
} catch (err) {
	console.error(err)
	failed++
}
console.log(failed ? failed + ' FAILED' : 'ALL PASS')
server.kill(); stranger.kill()
await wait(500)
for (const d of [data, strangerData]) rmSync(d, { recursive: true, force: true })   // (the key's copy goes with it)
process.exit(failed ? 1 : 0)
