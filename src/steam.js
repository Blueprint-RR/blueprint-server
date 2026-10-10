// Proving which Steam account is logging in.
//
// The game posts the Steam "app ticket" it got from the Steam client. Steam signs the ownership part
// of that ticket with its system key, so the signature can be checked right here: no Steam Web API
// key and no network call. The Steam id inside a ticket that verifies is the real one, whatever the
// game claims in its other fields. That is what makes a whitelist by Steam id mean something.
//
// Ported from RecFlare (apps/auth/src/steam-ticket.ts, MIT, djdevin).
import { createPublicKey, verify as verifySignature } from 'node:crypto'

const STEAM_SYSTEM_PUBLIC_KEY = createPublicKey({
	key: Buffer.from(
		'MIGdMA0GCSqGSIb3DQEBAQUAA4GLADCBhwKBgQDf7BrWLBBmLBc1OhSwfFkRf53T' +
			'2Ct64+AVzRkeRuh7h3SiGEYxqQMUeYKO6UWiSRKpI2hzic9pobFhRr3Bvr/WARvY' +
			'gdTckPv+T1JzZsuVcNfFjrocejN1oWI0Rrtgt4Bo+hOneoo3S57G9F1fOpn5nsQ6' +
			'6WOiu4gZKODnFMBCiQIBEQ==',
		'base64'
	),
	format: 'der',
	type: 'spki',
})

/** Rec Room on Steam. A ticket for any other app proves nothing about this game. */
export const REC_ROOM_APP_ID = 471710

function parseTicket(buf) {
	let pos = 0
	const u16 = () => { const v = buf.readUInt16LE(pos); pos += 2; return v }
	const u32 = () => { const v = buf.readUInt32LE(pos); pos += 4; return v }
	const u64 = () => { const v = buf.readBigUInt64LE(pos); pos += 8; return v }
	try {
		if (u32() === 20) {
			// a full ticket: a GC token and a session header come before the ownership ticket
			pos += 16 // gc token, steam id (read from the signed part below instead)
			u32() // token generated
			if (u32() !== 24) return null // session header length
			pos += 8 // unknown
			u32() // session external ip
			pos += 4 // filler
			u32() // client connection time
			u32() // client connection count
			if (u32() + pos !== buf.length) return null
		} else {
			pos = 0 // a bare ownership ticket
		}
		const start = pos
		const length = u32() // includes itself
		if (start + length !== buf.length && start + length + 128 !== buf.length) return null
		u32() // version
		const steamId = u64().toString()
		const appId = u32()
		u32() // external ip
		u32() // internal ip
		u32() // flags
		u32() // generated
		const expiresAt = u32() * 1000
		for (let n = u16(); n > 0; n--) u32() // licenses
		for (let n = u16(); n > 0; n--) {
			u32() // dlc app
			for (let m = u16(); m > 0; m--) u32()
		}
		u16() // reserved
		if (pos + 128 !== buf.length) return null // a signature is required
		return {
			steamId,
			appId,
			expiresAt,
			signed: buf.subarray(start, start + length),
			signature: buf.subarray(pos, pos + 128),
		}
	} catch {
		return null // ran off the end
	}
}

/**
 * The Steam identity a posted `platform_auth` proves, or the reason it proves nothing.
 * @returns {{ok: true, steamId: string, appId: number} | {ok: false, reason: string}}
 */
export function verifySteamTicket(platformAuth) {
	let hex
	try {
		hex = JSON.parse(platformAuth)?.Ticket
	} catch {
		return { ok: false, reason: 'no ticket was sent' }
	}
	if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) {
		return { ok: false, reason: 'no ticket was sent' }
	}
	const buf = Buffer.from(hex, 'hex')
	const ticket = parseTicket(buf)
	if (!ticket) return { ok: false, reason: 'the ticket could not be read' }
	if (ticket.expiresAt !== 0 && ticket.expiresAt < Date.now()) return { ok: false, reason: 'the ticket has expired' }
	if (!verifySignature('RSA-SHA1', ticket.signed, STEAM_SYSTEM_PUBLIC_KEY, ticket.signature)) {
		return { ok: false, reason: "the ticket's signature is not Steam's" }
	}
	if (ticket.appId !== REC_ROOM_APP_ID) {
		return { ok: false, reason: 'the ticket is for app ' + ticket.appId + ', not Rec Room' }
	}
	return { ok: true, steamId: ticket.steamId, appId: ticket.appId }
}

const STEAM_ID_BASE = 76561197960265728n

/** A SteamID64 from the forms people paste: the number, a /profiles/ link, STEAM_0:X:Y or [U:1:N]. */
export function parseSteamId(input) {
	const text = String(input ?? '').trim()
	let m = text.match(/^(7656119\d{10})$/) || text.match(/steamcommunity\.com\/profiles\/(7656119\d{10})/i)
	if (m) return m[1]
	m = text.match(/^STEAM_[0-5]:([01]):(\d{1,10})$/i)
	if (m) return (STEAM_ID_BASE + BigInt(m[2]) * 2n + BigInt(m[1])).toString()
	m = text.match(/^\[?U:1:(\d{1,10})\]?$/i)
	if (m) return (STEAM_ID_BASE + BigInt(m[1])).toString()
	return null
}
