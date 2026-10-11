// Things every RecNet service needs: who is asking, and what address they reached us on.
import { config } from '../config.js'
import { accountIdFromRequest } from '../jwt.js'

/**
 * The address the game should keep using for this server. If no public address is configured, that
 * is whatever address this request came in on, which is right for lunar on localhost and for a
 * friend coming through the forwarded port alike.
 */
export function baseUrl(req) {
	if (config.publicUrl) return config.publicUrl
	// x-forwarded-host: the fixed workers.dev address in front of the tunnel (worker/src/index.js)
	return 'https://' + (req.headers['x-forwarded-host'] ?? req.headers.host ?? 'localhost:' + config.port)
}

/** Each RecNet service lives under its own path, so two services can use the same route names. */
export const serviceUrl = (req, service) => baseUrl(req) + '/svc/' + service

/** Refuses the request with an empty 401 unless it carries a valid game token. */
export function requireAccount(req, res, next) {
	const id = accountIdFromRequest(req)
	if (id === null) return res.status(401).end()
	req.accountId = id
	next()
}

/** Sets req.accountId when there is a valid token, and carries on either way. */
export function optionalAccount(req, _res, next) {
	req.accountId = accountIdFromRequest(req)
	next()
}

/**
 * One field of a request, wherever the client put it. The game is not consistent: the same call
 * arrives form-encoded from one screen, as JSON from another and as bare text from a third.
 */
export function field(req, name) {
	const body = req.body
	if (body && typeof body === 'object' && !Buffer.isBuffer(body) && body[name] !== undefined) {
		const value = body[name]
		return Array.isArray(value) ? String(value[0]) : String(value)
	}
	if (typeof body === 'string' && body.length > 0) return body
	if (req.query?.[name] !== undefined) return String(req.query[name])
	return ''
}

/**
 * A multipart upload, parsed. The raw body parser keeps multipart bodies as bytes and Node's own Request
 * parses them, so there is nothing extra to install. Null when the body isn't multipart.
 * text(name) reads a field (any case); file is the first uploaded file, if any; fileNamed(name) is the
 * file sent under that field name.
 */
export async function multipart(req) {
	let form
	try {
		const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : '')
		form = await new Request('https://local/upload', { method: 'POST', headers: { 'content-type': req.headers['content-type'] ?? '' }, body }).formData()
	} catch {
		return null
	}
	const text = (name) => {
		for (const [key, value] of form.entries()) if (typeof value === 'string' && key.toLowerCase() === name.toLowerCase()) return value
		return ''
	}
	const isFile = (v) => typeof v === 'object' && v !== null && 'arrayBuffer' in v
	const file = [...form.values()].find(isFile) ?? null
	const fileNamed = (name) => {
		const value = form.get(name)
		return isFile(value) ? value : null
	}
	return { text, file, fileNamed }
}

/** Every `id` in a query string like ?id=1&id=2,3 as numbers. */
export function idList(value) {
	const raw = Array.isArray(value) ? value : value === undefined ? [] : [value]
	const out = []
	for (const part of raw.flatMap((v) => String(v).split(','))) {
		const id = Number(part.trim())
		if (Number.isSafeInteger(id) && id > 0 && !out.includes(id)) out.push(id)
	}
	return out
}
