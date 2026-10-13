// Where things live and how the server is reached. Everything here can be overridden from the
// environment or from data/config.json, neither of which is committed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA_DIR = resolve(process.env.BLUEPRINT_DATA ?? join(ROOT, 'data'))
mkdirSync(DATA_DIR, { recursive: true })

/** The one build this server speaks to. */
export const GAME_VERSION = '20230616'

function readJson(path) {
	try {
		return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
	} catch (err) {
		console.error(`[config] ${path} is not valid JSON and was ignored: ${err.message}`)
		return {}
	}
}

export const CONFIG_PATH = join(DATA_DIR, 'config.json')

// No config yet (a fresh install): write one with every setting in it and the Photon app ids blank,
// so there's a file to fill in. The startup log says what's still missing.
export let configCreated = false
if (!existsSync(CONFIG_PATH)) {
	const template = {
		port: 2306,
		bind: '0.0.0.0',
		publicUrl: '',
		photonRealtimeAppId: '',
		photonVoiceAppId: '',
		photonChatAppId: '',
		photonRegion: 'us',
	}
	writeFileSync(CONFIG_PATH, JSON.stringify(template, null, 2) + '\n', { mode: 0o600 })
	configCreated = true
}

const file = readJson(CONFIG_PATH)
const pick = (envName, key, fallback) => process.env[envName] ?? file[key] ?? fallback

export const config = {
	/** Port for everything: the game (https) and the admin panel (http or https) share it. */
	port: Number(pick('BLUEPRINT_PORT', 'port', 2306)),
	/** Address to listen on. 0.0.0.0 lets friends in through a forwarded port. */
	bind: String(pick('BLUEPRINT_BIND', 'bind', '0.0.0.0')),
	/**
	 * The address the GAME should use to reach this server, e.g. https://203.0.113.7:2306.
	 * Left empty, each client is told to keep using whatever address it reached us on, which is
	 * right both for lunar on localhost and for friends on the forwarded address.
	 */
	publicUrl: String(pick('BLUEPRINT_PUBLIC_URL', 'publicUrl', '')).replace(/\/+$/, ''),
	/** Photon apps handed to the game by /player/connection-info. Credentials: data/config.json only. */
	photon: {
		realtimeAppId: String(pick('BLUEPRINT_PHOTON_REALTIME', 'photonRealtimeAppId', '')),
		voiceAppId: String(pick('BLUEPRINT_PHOTON_VOICE', 'photonVoiceAppId', '')),
		chatAppId: String(pick('BLUEPRINT_PHOTON_CHAT', 'photonChatAppId', '')),
		region: String(pick('BLUEPRINT_PHOTON_REGION', 'photonRegion', 'us')),
	},
	/**
	 * RecCraft: the shared Minecraft world that runs next to this server (src/minecraft.js). Off until
	 * data/config.json has "minecraft": { "enabled": true, "embedConfig": "...\\reccraft-embed.json" }.
	 */
	minecraft: {
		enabled: process.env.BLUEPRINT_MINECRAFT ? process.env.BLUEPRINT_MINECRAFT === '1' : file.minecraft?.enabled === true,
		/** the launch file lunar's MCP-Reborn build writes: its classpath and arguments */
		embedConfig: String(process.env.BLUEPRINT_MC_EMBED ?? file.minecraft?.embedConfig ?? ''),
		/** java.exe; empty = JAVA_HOME, then the JDK 21 default */
		java: String(file.minecraft?.java ?? ''),
		maxHeap: String(file.minecraft?.maxHeap ?? '2G'),
		/** localhost only: this server <-> Minecraft */
		linkPort: Number(process.env.BLUEPRINT_MC_LINK_PORT ?? file.minecraft?.linkPort ?? 25612),
		/** Minecraft's own port (nothing connects to it; it only has to be free) */
		gamePort: Number(process.env.BLUEPRINT_MC_GAME_PORT ?? file.minecraft?.gamePort ?? 25611),
	},
}

/**
 * Saves the Photon apps to data/config.json and uses them straight away. Only the fields given are
 * changed; the rest of the file is kept as it was.
 */
export function savePhoton({ realtimeAppId, voiceAppId, chatAppId, region }) {
	const path = CONFIG_PATH
	const current = readJson(path)
	if (realtimeAppId !== undefined) { current.photonRealtimeAppId = realtimeAppId; config.photon.realtimeAppId = realtimeAppId }
	if (voiceAppId !== undefined) { current.photonVoiceAppId = voiceAppId; config.photon.voiceAppId = voiceAppId }
	if (chatAppId !== undefined) { current.photonChatAppId = chatAppId; config.photon.chatAppId = chatAppId }
	if (region !== undefined) { current.photonRegion = region; config.photon.region = region }
	writeFileSync(path, JSON.stringify(current, null, 2) + '\n', { mode: 0o600 })
}

/** A catalog from static/, parsed. Some of them start with a byte-order mark, which JSON.parse rejects. */
export function staticJson(name) {
	return JSON.parse(readFileSync(join(ROOT, 'static', name), 'utf8').replace(/^\uFEFF/, ''))
}

/** The key every game token is signed with. Made once, kept in data/. */
export function signingKey() {
	const path = join(DATA_DIR, 'signing.key')
	if (!existsSync(path)) writeFileSync(path, randomBytes(48).toString('base64'), { mode: 0o600 })
	return readFileSync(path, 'utf8').trim()
}
