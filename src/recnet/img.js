// The Images service: profile pictures, photos, room thumbnails. The game asks for an image by
// name; anything that isn't on disk comes back as the default profile picture, the Blueprint logo,
// so the game always gets a valid image. Behaviour follows RecFlare's img worker.
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { Router } from 'express'
import { DATA_DIR, ROOT } from '../config.js'

export const img = Router()

export const IMAGE_DIR = join(DATA_DIR, 'images')
mkdirSync(IMAGE_DIR, { recursive: true })

const DEFAULT_IMAGE = join(ROOT, 'static', 'DefaultProfileImage.jpg')
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' }

/** The file for an image name, or null if the name is not one we would ever store. */
function stored(name) {
	if (!name || name.includes('\0') || name.length > 200) return null
	const path = normalize(join(IMAGE_DIR, name))
	if (!path.startsWith(IMAGE_DIR + sep)) return null // no climbing out of the image folder
	return existsSync(path) && statSync(path).isFile() ? path : null
}

// The client wants a Content-Signature header whenever it asks with ?sig=p1. It reads the header but
// the patch makes the check pass, so the value only has to be the right shape: 256 bytes, like a real
// RSA-2048 signature, and the same every time for the same image.
function placeholderSignature(name) {
	let hash = 0x811c9dc5
	for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0
	let state = hash || 1
	const bytes = Buffer.alloc(256)
	for (let i = 0; i < bytes.length; i++) {
		state ^= state << 13
		state ^= state >>> 17
		state ^= state << 5
		state >>>= 0
		bytes[i] = state & 0xff
	}
	return 'key-id=KEY:RSA:p1.rec.net; data=' + bytes.toString('base64')
}

img.get('/', (_req, res) => res.json({ service: 'img', status: 'ok' }))

img.get('/*', (req, res) => {
	let name
	try {
		name = decodeURIComponent(req.path.slice(1))
	} catch {
		name = ''
	}
	const file = stored(name) ?? DEFAULT_IMAGE
	res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream')
	if (req.query.sig) res.setHeader('Content-Signature', placeholderSignature(name))
	createReadStream(file).on('error', () => res.status(404).end()).pipe(res)
})
