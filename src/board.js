// The community board on the dorm wall: the announcement, a featured creator, featured rooms, and the
// photo and video walls. The panel's Board page sets it; uploaded photos and videos are kept in
// data/images/board/ (photos load through the image service, videos through the CDN).
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAccount } from './accounts.js'
import { DATA_DIR } from './config.js'
import { getSetting, setSetting } from './db.js'
import { getRoomsByIds, listableRooms } from './rooms.js'

const IMAGE_DIR = join(DATA_DIR, 'images') // the image service's folder (recnet/img.js)
export const BOARD_DIR = join(IMAGE_DIR, 'board')
mkdirSync(BOARD_DIR, { recursive: true })

const DEFAULT = {
	message: 'Welcome to Blueprint', moreInfoUrl: '', featuredPlayerId: 1, featuredTitle: '',
	featuredRoomIds: [], images: [], videos: [],
}

export const boardSettings = () => ({ ...DEFAULT, ...(getSetting('communityBoard') ?? {}) })

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const mediaName = (v) => (typeof v === 'string' && /^board\/[0-9a-f-]{36}\.[a-z0-9]{2,5}$/.test(v) ? v : '')

/** Checks and stores what the panel sent; returns what was kept, or { error }. */
export function saveBoard(body) {
	const featuredPlayerId = Number(body.featuredPlayerId) || 1
	if (!getAccount(featuredPlayerId)) return { error: 'The featured creator has to be a player on the server.' }
	const board = {
		message: str(body.message, 120) || DEFAULT.message,
		moreInfoUrl: str(body.moreInfoUrl, 500),
		featuredPlayerId,
		featuredTitle: str(body.featuredTitle, 60),
		featuredRoomIds: (Array.isArray(body.featuredRoomIds) ? body.featuredRoomIds : []).map(Number).filter(Number.isInteger).slice(0, 12),
		images: (Array.isArray(body.images) ? body.images : []).slice(0, 20)
			.map((i) => ({ imageName: mediaName(i?.imageName), url: str(i?.url, 500) })).filter((i) => i.imageName),
		videos: (Array.isArray(body.videos) ? body.videos : []).slice(0, 10)
			.map((v) => ({ blobName: mediaName(v?.blobName), thumbnail: mediaName(v?.thumbnail), title: str(v?.title, 80), description: str(v?.description, 300), sourceUrl: str(v?.sourceUrl, 500) }))
			.filter((v) => v.blobName),
	}
	setSetting('communityBoard', board)
	return board
}

const MEDIA_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' }

/** Keeps an uploaded photo or video; returns its name (board/<id>.<ext>) or { error }. */
export function storeBoardMedia(bytes, contentType) {
	const ext = MEDIA_TYPES[String(contentType).split(';')[0].trim().toLowerCase()]
	if (!ext) return { error: 'Photos are PNG, JPEG, GIF or WebP; videos are MP4 or WebM.' }
	if (!Buffer.isBuffer(bytes) || !bytes.length) return { error: 'Choose a file first.' }
	const name = `board/${randomUUID()}.${ext}`
	writeFileSync(join(IMAGE_DIR, name), bytes)
	return { name }
}

/** Removes uploaded files the saved board no longer uses. */
export function dropBoardMedia(names) {
	for (const name of names) if (mediaName(name)) rmSync(join(IMAGE_DIR, name), { force: true })
}

/** The board as the game reads it (/api/communityboard/v2/current). */
export function boardForGame() {
	const b = boardSettings()
	const rooms = b.featuredRoomIds.length ? getRoomsByIds(b.featuredRoomIds) : listableRooms().slice(0, 6)
	return {
		FeaturedPlayer: { Id: b.featuredPlayerId, TitleOverride: b.featuredTitle, UrlOverride: null },
		FeaturedRoomGroup: {
			FeaturedRoomGroupId: 2, Name: 'Featured Rooms',
			Rooms: rooms.map((r) => ({
				RoomId: r.RoomId, RoomName: r.Name, ImageName: r.ImageName ?? '', IsRecRoomApproved: !!r.IsRecRoomApproved,
				ExcludeFromLists: !!r.ExcludeFromLists, ExcludeFromSearch: !!r.ExcludeFromSearch,
			})),
		},
		CurrentAnnouncement: { Message: b.message, MoreInfoUrl: b.moreInfoUrl },
		InstagramImages: b.images.map((i) => ({ ImageName: i.imageName, ImageUrl: i.url })),
		Videos: b.videos.map((v) => ({ BlobName: v.blobName, Title: v.title, Description: v.description, ThumbnailBlobName: v.thumbnail, SourceUrl: v.sourceUrl })),
	}
}
