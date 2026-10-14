// Bringing rooms in from outside: Rec Room's own data export (a room's folder, or a zip of it), or one subroom's
// save by itself (a .room or .binpb file).
//
// A room save is a protobuf message, PersistedRoomData (the export ships its definitions: RR_ProtobufDefinitions.zip,
// rec_room/persistence/persisted_room_data.proto). What matters here:
//     field 2   repeated PersistenceViewData   every object in the room; field 11 of one is its spawnable_tool_data,
//                                              whose field 1 is prefab_id: 16 bytes naming the prop
//     field 30  PersistedRoomVersion           the format version the save was written at
// The game this server is for (20230616) writes version 53; the export's saves go up to 141. Nearly everything added
// since is NEW props and components, and a protobuf reader skips fields it doesn't know, so a save is made loadable by
// (1) saying it is version 53 and (2) leaving out the objects whose prop this game doesn't have
// (static/room-prefabs.json: tools/kb/export_room_prefabs.py). Changes to how an OLD prop is stored are not undone:
// such a prop loads with its defaults. An older save (the export's version 0 ones) needs nothing: the game brings it
// forward itself.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { staticJson } from './config.js'
import { CDN_DIR } from './recnet/files.js'
import { IMAGE_TYPE, gameImageExtension, saveImage } from './recnet/images.js'
import { baseRooms, editRoom, getRoomById, getRoomByName, importRoom, officialRooms, roomNameRejection } from './rooms.js'

export const GAME_ROOM_VERSION = 53
const knownPrefabs = staticJson('room-prefabs.json')

// ---------------------------------------------------------------- protobuf, as far as this needs

function varint(buf, at) {
	let value = 0n, shift = 0n
	for (;;) {
		if (at >= buf.length) throw new Error('The file ends in the middle of a number: not a room save.')
		const b = buf[at++]
		value |= BigInt(b & 0x7f) << shift
		if (!(b & 0x80)) return [value, at]
		shift += 7n
		if (shift > 70n) throw new Error('Not a room save.')
	}
}
function writeVarint(value) {
	const out = []
	let v = BigInt(value)
	do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b) } while (v)
	return Buffer.from(out)
}
/** The fields of one message: [{ field, wire, start, end, value (varint) or bytes (length-delimited) }] */
function fields(buf) {
	const out = []
	let at = 0
	while (at < buf.length) {
		const start = at
		let key
		;[key, at] = varint(buf, at)
		const field = Number(key >> 3n), wire = Number(key & 7n)
		const entry = { field, wire, start, end: 0 }
		if (wire === 0) [entry.value, at] = varint(buf, at)
		else if (wire === 1) at += 8
		else if (wire === 5) at += 4
		else if (wire === 2) {
			let size
			;[size, at] = varint(buf, at)
			entry.bytes = buf.subarray(at, at + Number(size))
			at += Number(size)
		} else throw new Error('Not a room save (an unknown kind of field).')
		if (at > buf.length || field === 0) throw new Error('Not a room save (it ends early).')
		entry.end = at
		out.push(entry)
	}
	return out
}
const field = (list, number) => list.find((f) => f.field === number)

/**
 * A save made loadable by this game. -> { bytes, report: { version, toVersion, objects, kept, dropped: { name: count } } }
 * Throws when the bytes aren't a room save.
 */
export function downgradeSave(bytes) {
	const top = fields(bytes)
	if (!top.length || !top.some((f) => f.field === 2 || f.field === 1 || f.field === 30)) throw new Error('That file is not a room save.')
	const version = Number(field(top, 30)?.value ?? 0n)
	const report = { version, toVersion: Math.min(version, GAME_ROOM_VERSION), objects: 0, kept: 0, dropped: {} }
	const parts = []
	let wroteVersion = false
	for (const f of top) {
		if (f.field === 2 && f.wire === 2) {
			report.objects++
			let prefab = null
			try {
				const tool = field(fields(f.bytes), 11)
				const id = tool?.bytes ? field(fields(tool.bytes), 1) : null
				if (id?.bytes?.length === 16) prefab = id.bytes.toString('base64')
			} catch { /* an object this can't read is kept as it is */ }
			if (version > GAME_ROOM_VERSION && prefab && !(prefab in knownPrefabs)) {
				const label = 'a prop this game does not have (' + prefab + ')'
				report.dropped[label] = (report.dropped[label] ?? 0) + 1
				continue
			}
			report.kept++
		}
		if (f.field === 30 && f.wire === 0) {
			if (version > GAME_ROOM_VERSION) { parts.push(Buffer.from([0xf0, 0x01]), writeVarint(GAME_ROOM_VERSION)); wroteVersion = true; continue }   // (30 << 3 | 0)
		}
		parts.push(bytes.subarray(f.start, f.end))
	}
	return { bytes: version > GAME_ROOM_VERSION || !wroteVersion ? Buffer.concat(parts) : bytes, report }
}

// ---------------------------------------------------------------- zip files (stored or deflated entries)

/** -> Map(path with forward slashes -> Buffer) */
export function unzip(buf) {
	let end = -1
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break }
	if (end < 0) throw new Error('That is not a zip file.')
	const count = buf.readUInt16LE(end + 10)
	let at = buf.readUInt32LE(end + 16)
	const out = new Map()
	for (let n = 0; n < count; n++) {
		if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('That zip file is damaged.')
		const method = buf.readUInt16LE(at + 10), packed = buf.readUInt32LE(at + 20), size = buf.readUInt32LE(at + 24)
		const nameLength = buf.readUInt16LE(at + 28), extra = buf.readUInt16LE(at + 30), comment = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42)
		const name = buf.toString('utf8', at + 46, at + 46 + nameLength).replace(/\\/g, '/')
		at += 46 + nameLength + extra + comment
		if (name.endsWith('/')) continue
		if (packed === 0xffffffff || size === 0xffffffff) throw new Error('That zip file is too big to read here (over 4 GB).')
		const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
		const raw = buf.subarray(dataAt, dataAt + packed)
		if (method === 0) out.set(name, raw)
		else if (method === 8) out.set(name, inflateRawSync(raw))
		else throw new Error('That zip file is packed in a way this cannot read (' + name + ').')
	}
	return out
}

/** A folder on this PC as the same kind of Map. */
function readFolder(root) {
	const out = new Map()
	const walk = (dir, prefix) => {
		for (const name of readdirSync(dir)) {
			const path = join(dir, name), st = statSync(path)
			if (st.isDirectory()) walk(path, prefix + name + '/')
			else if (st.size <= 256 * 1024 * 1024 && /\.(json|binpb|room|jpg|jpeg|png)$/i.test(name)) out.set(prefix + name, readFileSync(path))
		}
	}
	walk(root, '')
	return out
}

// ---------------------------------------------------------------- importing

const json = (buf) => JSON.parse(buf.toString('utf8').replace(/^﻿/, ''))

function storeSave(bytes) {
	const filename = new Date().toISOString().slice(0, 10) + '/' + randomUUID()
	const path = join(CDN_DIR, 'room', filename)
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, bytes)
	return filename
}

function freeName(wanted) {
	let name = String(wanted ?? '').replace(/[\s.-]+/g, '_').replace(/[^A-Za-z0-9_]/g, '').slice(0, 28) || 'ImportedRoom'
	if (roomNameRejection(name, 'name')) name = 'ImportedRoom'
	for (let n = 2, base = name; getRoomByName(name); n++) name = (base.slice(0, 26) + n)
	return name
}

/** The base room (one of the game's own) that uses a scene, or the plain maker room. */
function baseFor(sceneId) {
	const has = (r) => (r.SubRooms ?? []).some((s) => s.UnitySceneId === sceneId)
	return baseRooms().find(has) ?? officialRooms().find(has) ?? null   // (a base room if one uses it; else any of the game's rooms that does, like the dorm)
}
export const importBases = () => baseRooms().map((r) => ({ id: r.RoomId, name: r.Name, sceneId: r.SubRooms?.[0]?.UnitySceneId ?? '' }))

/**
 * Imports what `files` holds (a Map of path -> Buffer): a data-export room (RoomDetails.json + SubRoom_x folders),
 * several of them, or loose .room/.binpb saves.
 * -> { rooms: [{ id, name, subRooms: [{ name, version, toVersion, objects, kept, dropped }], notes: [] }], skipped: [] }
 */
export function importFiles(files, { accountId, baseRoomId = null, name = null, credit = '' }) {
	const out = { rooms: [], skipped: [] }
	const paths = [...files.keys()]
	const detailPaths = paths.filter((p) => /(^|\/)RoomDetails\.json$/i.test(p))
	const used = new Set()
	for (const detailPath of detailPaths) {
		const root = detailPath.slice(0, detailPath.length - 'RoomDetails.json'.length)
		let details
		// (newer rooms have ids too big for a JavaScript number: kept as text, so they still match their folders' names)
		try { details = JSON.parse(files.get(detailPath).toString('utf8').replace(/^﻿/, '').replace(/("(?:SubRoomId|RoomId)"\s*:\s*)(\d{16,})/g, '$1"$2"')) }
		catch { out.skipped.push(detailPath + ': not readable'); continue }
		const notes = [], subs = []
		for (const sub of details.SubRooms ?? []) {
			// the save: as it was stored (closest to this game's version) rather than brought forward to the newest
			const folder = paths.find((p) => p.startsWith(root + 'SubRoom_' + sub.SubRoomId + '_') || p.startsWith(root + 'SubRoom_' + sub.SubRoomId + '/'))?.slice(root.length).split('/')[0]
			const savePath = folder && [root + folder + '/persisted_room_data.original.binpb', root + folder + '/persisted_room_data.binpb'].find((p) => files.has(p))
			const entry = { name: sub.Name, unitySceneId: sub.UnitySceneId, maxPlayers: sub.MaxPlayers, dataBlob: null, persistenceVersion: GAME_ROOM_VERSION, report: null }
			if (savePath) {
				used.add(root + folder + '/persisted_room_data.original.binpb'); used.add(root + folder + '/persisted_room_data.binpb')
				try {
					const done = downgradeSave(files.get(savePath))
					entry.dataBlob = storeSave(done.bytes)
					entry.report = done.report
				} catch (err) { notes.push(`${sub.Name}: its save could not be read (${err.message}); it starts empty.`) }
			} else notes.push(`${sub.Name}: the export has no save for it; it starts empty.`)
			if (!baseFor(sub.UnitySceneId)) notes.push(`${sub.Name}: it is built on a scene this game does not have (${sub.UnitySceneId}); it was put on the room's first scene instead.`)
			subs.push(entry)
		}
		if (!subs.length) { out.skipped.push(detailPath + ': no subrooms'); continue }
		const like = subs.map((s) => baseFor(s.unitySceneId)).find(Boolean) ?? (baseRoomId ? getRoomById(Number(baseRoomId)) : null) ?? baseRooms()[0]
		if (!like) { out.skipped.push(detailPath + ': this server has no base rooms to model it on'); continue }
		for (const s of subs) if (!baseFor(s.unitySceneId)) s.unitySceneId = like.SubRooms?.[0]?.UnitySceneId
		const room = importRoom({ name: freeName(detailPaths.length === 1 && name ? name : details.Name), description: String(details.Description ?? '').slice(0, 500), accountId, like, subRooms: subs, credit })
		const imagePath = [root + 'RoomImage.jpg', root + 'RoomImage.png'].find((p) => files.has(p))
		if (imagePath) {
			const bytes = files.get(imagePath), extension = gameImageExtension(bytes)
			if (extension) { const image = saveImage({ bytes, extension, playerId: accountId, type: IMAGE_TYPE.RoomThumbnail, roomId: room.RoomId }); editRoom(room.RoomId, (r) => { r.ImageName = image.ImageName }) }
		}
		const inventions = paths.filter((p) => p.startsWith(root + 'Inventions/')).length
		if (inventions) notes.push(`${inventions} invention(s) in the export were not imported (what was placed in the room is in its save already).`)
		out.rooms.push({ id: room.RoomId, name: room.Name, wasCalled: details.Name, subRooms: subs.map((s) => ({ name: s.name, dataBlob: s.dataBlob, ...(s.report ?? { empty: true }) })), notes })
	}
	// loose saves: each becomes a one-subroom room on the chosen base room
	for (const p of paths) {
		if (used.has(p) || !/\.(room|binpb)$/i.test(p) || /(^|\/)(super_room_data|descriptor_set)[^/]*$/i.test(p)) continue
		if (detailPaths.some((d) => p.startsWith(d.slice(0, d.length - 'RoomDetails.json'.length)))) continue   // belongs to a room handled above
		const like = (baseRoomId ? getRoomById(Number(baseRoomId)) : null) ?? baseRooms().find((r) => /maker/i.test(r.Name)) ?? baseRooms()[0]
		if (!like) { out.skipped.push(p + ': this server has no base rooms to put it in'); continue }
		try {
			const done = downgradeSave(files.get(p))
			const dataBlob = storeSave(done.bytes)
			const room = importRoom({ name: freeName(name ?? basename(p).replace(/\.(room|binpb)$/i, '').replace(/^persisted_room_data.*/, 'ImportedRoom')), accountId, like, credit,
				subRooms: [{ name: 'Home', unitySceneId: like.SubRooms?.[0]?.UnitySceneId, dataBlob, persistenceVersion: GAME_ROOM_VERSION }] })
			out.rooms.push({ id: room.RoomId, name: room.Name, subRooms: [{ name: 'Home', dataBlob, ...done.report }], notes: ['Put on the base room ' + like.Name + ': a save by itself does not say which room it was built in.'] })
		} catch (err) { out.skipped.push(p + ': ' + err.message) }
	}
	return out
}

/** From this PC: a room's folder, a folder of rooms, a .zip, or a .room/.binpb file. */
export function importPath(path, options) {
	path = String(path ?? '').trim().replace(/^"|"$/g, '')
	if (!path || !existsSync(path)) throw new Error('There is nothing at that path on the server\'s PC.')
	if (statSync(path).isDirectory()) return importFiles(readFolder(path), options)
	return importUpload(readFileSync(path), basename(path), options)
}

/** An uploaded file: a zip of a room's folder, or a .room/.binpb save. */
export function importUpload(bytes, filename, options) {
	if (bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50) return importFiles(unzip(bytes), options)
	return importFiles(new Map([[/\.(room|binpb)$/i.test(filename) ? filename : filename + '.room', bytes]]), { ...options, name: options.name ?? filename.replace(/\.[^.]+$/, '') })
}
