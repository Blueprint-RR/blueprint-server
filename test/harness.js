// Shared test setup: a server on a free port with a throwaway data folder, and players who log in,
// make calls and listen on the live notification hub. Each test file gets its own server.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before } from 'node:test'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

export const FORM = 'application/x-www-form-urlencoded'
export const form = (fields) => ({ method: 'POST', headers: { 'content-type': FORM }, body: new URLSearchParams(fields).toString() })
export const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms))

/** Starts a server for this test file and returns its address. Stopped and cleaned up after the file. */
export function useServer(name) {
	// a port the system says is free (a random pick collided now and then when every file ran at once)
	const port = Number(execFileSync(process.execPath, ['-e',
		"const s = require('net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close() })"]))
	const game = 'https://localhost:' + port
	const dataDir = mkdtempSync(join(tmpdir(), 'blueprint-' + name + '-'))
	const sockets = []
	let server
	before(async () => {
		server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/index.js', import.meta.url))], {
			env: { ...process.env, BLUEPRINT_PORT: String(port), BLUEPRINT_DATA: dataDir, BLUEPRINT_BIND: '127.0.0.1' },
			stdio: 'ignore',
		})
		for (let i = 0; i < 50; i++) {
			try {
				await fetch(game + '/')
				return
			} catch {
				await wait(100)
			}
		}
		throw new Error('server did not start')
	})
	after(() => {
		for (const ws of sockets) ws.close()
		server?.kill()
		setTimeout(() => rmSync(dataDir, { recursive: true, force: true }), 300).unref()
	})

	/** A new account for this Steam id, with a token, a call() helper and a live hub connection; notes collects its notifications. */
	async function player(steamId) {
		const reply = await (await fetch(game + '/svc/auth/connect/token', form({ grant_type: 'create_account', platform: '0', platform_id: steamId, ver: '20230616' }))).json()
		const token = reply.access_token
		const id = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub)
		const call = (method, path, body, type = 'application/json') =>
			fetch(game + path, {
				method,
				// type null: the body sets its own (a FormData upload)
				headers: { authorization: 'Bearer ' + token, ...(body === undefined || type === null ? {} : { 'content-type': type }) },
				body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body,
			})
		const negotiate = await (await call('POST', '/svc/notify/hub/v1/negotiate?negotiateVersion=1')).json()
		const ws = new WebSocket('wss://localhost:' + port + '/svc/notify/hub/v1?id=' + negotiate.connectionToken, {
			headers: { authorization: 'Bearer ' + token },
			rejectUnauthorized: false,
		})
		await new Promise((resolve, reject) => {
			ws.on('open', resolve)
			ws.on('error', reject)
		})
		sockets.push(ws)
		const notes = []
		ws.on('message', (data) => {
			for (const record of String(data).split('\u001e')) {
				if (!record) continue
				const msg = JSON.parse(record)
				if (msg.target === 'Notification') notes.push(JSON.parse(msg.arguments[0]))
			}
		})
		ws.send(JSON.stringify({ protocol: 'json', version: 1 }) + '\u001e')
		await wait(100)
		/** Calls a hub method the way the game does, e.g. hub('SubscribeToPlayers', [[2, 3]]). */
		const hub = (target, args = []) => ws.send(JSON.stringify({ type: 1, target, arguments: args }) + '')
		/** Closes the hub connection, as quitting the game does. */
		const quit = () => ws.close()
		return { token, id, call, notes, hub, quit }
	}

	/**
	 * The owner's panel login, made on first use. Returns panel(method, path, body), which calls
	 * /admin/api signed in and answers { status, body }.
	 */
	let cookie = null
	async function panelOwner() {
		const call = async (method, path, body) => {
			const res = await fetch('http://localhost:' + port + '/admin/api' + path, {
				method,
				headers: { 'content-type': 'application/json', 'x-blueprint-panel': '1', ...(cookie ? { cookie } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			})
			const set = res.headers.get('set-cookie')
			if (set) cookie = set.split(';')[0]
			return { status: res.status, body: await res.json().catch(() => null) }
		}
		// Raw bytes with their own content type, as the panel uploads files.
		call.upload = async (path, bytes, type) => {
			const res = await fetch('http://localhost:' + port + '/admin/api' + path, {
				method: 'POST', headers: { 'content-type': type, 'x-blueprint-panel': '1', ...(cookie ? { cookie } : {}) }, body: bytes,
			})
			return { status: res.status, body: await res.json().catch(() => null) }
		}
		if (cookie === null) await call('POST', '/setup', { username: 'owner', password: 'a long test password' })
		return call
	}

	return { game, player, panelOwner, dataDir }
}
