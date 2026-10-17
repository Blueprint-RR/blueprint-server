// The Blueprint launcher's update feed. The launcher (its own repo, blueprint-launcher) installs the build on
// a player's PC and keeps it current: on every start it reads the manifest here and downloads whatever
// differs. What goes out is published from the panel's Launcher page: files with the place they install to
// inside the game folder, a version, and patch notes.
//
// What is NOT served here is Rec Room itself. The launcher downloads the June 2023 build from Steam with the
// player's own Steam account (DepotDownloader), and BepInEx from its own release page; the manifest only says
// which ones. Ours are the patch, the plugins and the launcher.
//
//   data/launcher/manifest.json   { version, notes, updatedAt, steam, tools, files: { "<install path>": { size, sha256, at } } }
//   data/launcher/blobs/<sha256>  the files, by content
//   data/launcher/signing-key.pem the key the feed is signed with (made on first use; never leaves this PC)
//
// Signed: /launcher/manifest.signed is the manifest as text plus an ECDSA P-256 signature over it. The launcher
// has the public half built in and trusts nothing it can't check against it: every file it installs, the tools it
// unpacks and the new launcher it swaps itself for are named by hash in that signed text. So the address in a
// player's settings, the tunnel and the worker in front of this server can't hand them anything else.
// /launcher/manifest (unsigned) stays for launchers from before; they update themselves to a signing one.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { DATA_DIR } from './config.js'
import { baseUrl } from './recnet/common.js'

const dir = join(DATA_DIR, 'launcher')
const blobs = join(dir, 'blobs')
const manifestPath = join(dir, 'manifest.json')

/** The install path that means "the launcher itself" rather than a file in the game folder. */
export const LAUNCHER_FILE = '@launcher'

const DEFAULTS = {
	version: '0.0.0',
	notes: '',
	updatedAt: null,
	// the build: Rec Room on Steam, the depot with the Windows files, and the manifest that is the June 2023 build
	steam: { app: 471710, depot: 471711, manifest: '3332492622123310277' },
	tools: {
		bepinex: 'https://github.com/BepInEx/BepInEx/releases/download/v6.0.0-pre.2/BepInEx-Unity.IL2CPP-win-x64-6.0.0-pre.2.zip',
		depotDownloader: 'https://github.com/SteamRE/DepotDownloader/releases/download/DepotDownloader_2.7.3/DepotDownloader-windows-x64.zip',
		// what those two downloads are (hashed 2026-10-16 from the release pages): the launcher unpacks nothing else
		bepinexSha256: '616ec7eb06cf11b2a0000e8fcef04d1b12bb58e84a2e0bdac9523234fc193ceb',
		depotDownloaderSha256: 'cb5be9e5a67067c499b26e6f80ad5934fb670ccf1191a10bfa5a8b66a71b2059',
	},
	files: {},
}

let manifest = null
export function launcherManifest() {
	if (manifest === null) {
		let saved = {}
		try { saved = JSON.parse(readFileSync(manifestPath, 'utf8')) } catch { /* none yet */ }
		manifest = { ...DEFAULTS, ...saved, steam: { ...DEFAULTS.steam, ...saved.steam }, tools: { ...DEFAULTS.tools, ...saved.tools }, files: saved.files ?? {} }
	}
	return manifest
}

function save() {
	mkdirSync(dir, { recursive: true })
	manifest.updatedAt = new Date().toISOString()
	writeFileSync(manifestPath, JSON.stringify(manifest, null, 1))
}

/**
 * Where a file may install: a path inside the game folder, forward slashes, no way out of it. Returns the
 * tidied path, or null if it isn't one.
 */
export function installPath(value) {
	const path = String(value ?? '').trim().replaceAll('\\', '/').replace(/^\/+/, '')
	if (path === LAUNCHER_FILE) return path
	if (!path || path.length > 240 || path.endsWith('/')) return null
	const parts = path.split('/')
	if (parts.some((p) => !p || p === '.' || p === '..' || /[<>:"|?*\x00-\x1f]/.test(p) || /[ .]$/.test(p))) return null
	return path
}

/** Publishes a file: from now on every launcher installs it at that path. */
export function publishFile(path, bytes) {
	const m = launcherManifest()
	const sha256 = createHash('sha256').update(bytes).digest('hex')
	mkdirSync(blobs, { recursive: true })
	if (!existsSync(join(blobs, sha256))) writeFileSync(join(blobs, sha256), bytes)
	const old = m.files[path]
	m.files[path] = { size: bytes.length, sha256, at: new Date().toISOString() }
	save()
	if (old && old.sha256 !== sha256) dropBlobIfUnused(old.sha256)
	return m.files[path]
}

export function unpublishFile(path) {
	const m = launcherManifest()
	const old = m.files[path]
	if (!old) return false
	delete m.files[path]
	save()
	dropBlobIfUnused(old.sha256)
	return true
}

function dropBlobIfUnused(sha256) {
	if (Object.values(manifest.files).some((f) => f.sha256 === sha256)) return
	try { unlinkSync(join(blobs, sha256)) } catch { /* already gone */ }
}

/** The version, the notes, and which Steam build and tools the launcher fetches. Only the fields given change. */
export function setLauncherInfo({ version, notes, steam, tools }) {
	const m = launcherManifest()
	if (version !== undefined) m.version = version
	if (notes !== undefined) m.notes = notes
	if (steam) m.steam = { ...m.steam, ...steam }
	if (tools) m.tools = { ...m.tools, ...tools }
	save()
	return m
}

// ---- the signing key ----

const keyPath = join(dir, 'signing-key.pem')
let key = null
function signingKey() {
	if (key) return key
	if (!existsSync(keyPath)) {
		mkdirSync(dir, { recursive: true })
		const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
		writeFileSync(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' })
	}
	key = createPrivateKey(readFileSync(keyPath))
	return key
}

/** The public half as the launcher builds it in: the curve point's x and y, base64 (64 bytes). */
export function launcherPublicKey() {
	const jwk = createPublicKey(signingKey()).export({ format: 'jwk' })
	return Buffer.concat([Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64')
}

// ---- what the launcher reads: no sign-in, it runs before the game has one ----

export const launcher = Router()

function feed(req) {
	const m = launcherManifest()
	const files = Object.entries(m.files).filter(([path]) => path !== LAUNCHER_FILE).map(([path, f]) => ({ path, size: f.size, sha256: f.sha256 }))
	const self = m.files[LAUNCHER_FILE]
	return {
		version: m.version, notes: m.notes, updatedAt: m.updatedAt,
		// the address the game should use: wherever this launcher reached us
		server: baseUrl(req),
		steam: m.steam, tools: m.tools, files,
		launcher: self ? { size: self.size, sha256: self.sha256 } : null,
		signedAt: new Date().toISOString(),
	}
}

launcher.get('/manifest', (req, res) => {
	res.setHeader('Cache-Control', 'no-store')
	res.json(feed(req))
})

launcher.get('/manifest.signed', (req, res) => {
	const body = JSON.stringify(feed(req))
	const signature = sign('sha256', Buffer.from(body, 'utf8'), { key: signingKey(), dsaEncoding: 'ieee-p1363' }).toString('base64')
	res.setHeader('Cache-Control', 'no-store')
	res.json({ body, signature, key: launcherPublicKey() })
})

function sendBlob(res, sha256, downloadName) {
	const path = join(blobs, sha256)
	if (!/^[0-9a-f]{64}$/.test(sha256) || !existsSync(path)) return res.status(404).end()
	res.setHeader('Content-Type', 'application/octet-stream')
	res.setHeader('Content-Length', statSync(path).size)
	// a blob never changes (its name is its hash); the installer link below is the one that does
	res.setHeader('Cache-Control', downloadName ? 'no-store' : 'public, max-age=31536000, immutable')
	if (downloadName) res.setHeader('Content-Disposition', 'attachment; filename="' + downloadName + '"')
	createReadStream(path).pipe(res)
}

launcher.get('/file/:sha256', (req, res) => sendBlob(res, req.params.sha256))

/** The link to hand to a new player: the current launcher, which installs everything else. */
launcher.get('/download', (_req, res) => {
	const self = launcherManifest().files[LAUNCHER_FILE]
	if (!self) return res.status(404).type('text/plain').send('No launcher has been published yet.')
	sendBlob(res, self.sha256, 'BlueprintLauncher.exe')
})
