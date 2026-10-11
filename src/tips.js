// The tips at the bottom of the loading screen, each with the photo shown behind it while it's up. The
// panel's Loading screen page edits them: there's a default set, and tips can be added, changed, removed,
// and given a built-in room photo or an uploaded one. The game reads them from the CDN
// (/config/LoadingScreenTipData) and cycles through them while a room loads.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR, ROOT } from './config.js'
import { getSetting, setSetting } from './db.js'

const IMAGE_DIR = join(DATA_DIR, 'images') // the image service's folder (recnet/img.js)
const TIP_DIR = join(IMAGE_DIR, 'tips')
const ROOM_IMAGE_DIR = join(ROOT, 'static', 'room-images')
const MAX_TIPS = 50

/** The built-in room photos a tip can use, by file name. */
export const builtInImages = () => readdirSync(ROOM_IMAGE_DIR).filter((n) => /\.jpe?g$|\.png$/i.test(n)).sort()

export const DEFAULT_TIPS = [
	{ title: 'Welcome to Blueprint', message: 'Rec Room is back. Explore the rooms, meet people, and make yourself at home.', image: 'RecCenter.jpg' },
	{ title: 'Rec Room Tokens', message: 'Spend your tokens on clothing and gear at the Store in your Watch Menu.', image: 'tip.jpg' },
	{ title: 'Find Your Style', message: 'Change your outfit and look in your Dorm Room mirror.', image: 'DormRoom.jpg' },
	{ title: 'Room Cheers', message: 'Cheer and favorite any room from the This Room section of your Watch Menu.', image: 'Park.jpg' },
	{ title: 'Weekly Challenges', message: 'New challenges every Wednesday. Finish them for a reward from the Watch Menu.', image: 'GoldenTrophy.jpg' },
	{ title: 'Paintball', message: 'Grab a team and take over the map. Clear Cut, River, Homestead, Quarry and Spillway are all waiting.', image: 'Paintball.jpg' },
	{ title: 'Quests', message: 'Team up with friends for the Golden Trophy, Jumbotron, Crimson Cauldron, Lost Skulls and Crescendo.', image: 'CrimsonCauldron.jpg' },
	{ title: 'Laser Tag', message: 'Hangar and CyberJunk City: grab a blaster and find some cover.', image: 'CyberJunkCity.jpg' },
	{ title: 'Make Something', message: 'Every Dorm Room has a Maker Pen. Build a room of your own and share it with everyone.', image: 'MakerRoom.jpg' },
	{ title: 'Take a Photo', message: 'Use the Share Camera to snap a photo. It shows up on your profile for friends to cheer.', image: 'Lounge.jpg' },
	{ title: 'Make Friends', message: "Open someone's profile from their nametag to friend them, then join them anywhere from the People tab.", image: 'Soccer.jpg' },
	{ title: 'Be Kind', message: 'Report anyone ruining the fun from their nametag or your Watch Menu. Moderators read every report.', image: 'Orientation.jpg' },
	{ title: 'Rec Royale', message: 'Drop in with a squad or go solo. Last one standing wins.', image: 'RecRoyale.jpg' },
	{ title: 'Disc Golf', message: 'Lake and Propulsion are open. Bring a friend and keep score.', image: 'DiscGolfLake.jpg' },
	{ title: 'Charades', message: 'Draw it, act it, guess it. Charades is better with a full room.', image: '3DCharades.jpg' },
]

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const uploadName = (v) => (typeof v === 'string' && /^tips\/[0-9a-f-]{36}\.(jpg|png)$/.test(v) ? v : '')

/** A usable image name: a built-in room photo or an uploaded tip photo that's on disk. */
function imageName(v) {
	if (typeof v !== 'string') return ''
	if (builtInImages().includes(v)) return v
	const upload = uploadName(v)
	return upload && existsSync(join(IMAGE_DIR, upload)) ? upload : ''
}

/** The tips as the panel edits them: [{ title, message, image, on }]. */
export function tipSettings() {
	const saved = getSetting('loadingTips')
	return Array.isArray(saved) ? saved : DEFAULT_TIPS.map((t) => ({ ...t, on: true }))
}

/** Checks and stores the panel's list. Returns the saved list, or { error }. */
export function saveTips(list) {
	if (!Array.isArray(list)) return { error: 'Send the list of tips.' }
	if (list.length > MAX_TIPS) return { error: `Up to ${MAX_TIPS} tips.` }
	const tips = []
	for (const [i, t] of list.entries()) {
		const tip = { title: str(t?.title, 60), message: str(t?.message, 240), image: imageName(t?.image) || 'tip.jpg', on: t?.on !== false }
		if (!tip.message) return { error: `Tip ${i + 1} needs a message.` }
		tips.push(tip)
	}
	setSetting('loadingTips', tips)
	dropUnusedUploads(tips)
	return { tips }
}

/** Uploaded tip photos that no tip uses (replaced, removed, or uploaded and never saved) are deleted. */
function dropUnusedUploads(tips) {
	if (!existsSync(TIP_DIR)) return
	const used = new Set(tips.map((t) => t.image))
	for (const file of readdirSync(TIP_DIR)) if (!used.has('tips/' + file)) rmSync(join(TIP_DIR, file), { force: true })
}

/** Back to the default tips. Uploaded photos are deleted. */
export function resetTips() {
	setSetting('loadingTips', null)
	dropUnusedUploads(tipSettings())
	return { tips: tipSettings() }
}

/** Keeps an uploaded tip photo (PNG or JPEG bytes; the panel converts anything else). */
export function storeTipImage(bytes) {
	if (!Buffer.isBuffer(bytes) || bytes.length < 4) return { error: 'Choose an image first.' }
	const png = bytes.readUInt32BE(0) === 0x89504e47
	const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
	if (!png && !jpeg) return { error: 'The game shows only PNG and JPEG. Upload through the panel, which converts other images.' }
	mkdirSync(TIP_DIR, { recursive: true })
	const name = `tips/${randomUUID()}.${png ? 'png' : 'jpg'}`
	writeFileSync(join(IMAGE_DIR, name), bytes)
	return { name }
}

// The client filters tips on Visibility, and which value it shows isn't known for sure (the captured
// list mixes 0 and 1). Each tip goes out once with each, under different names, so every tip shows
// whichever it is.
const VISIBILITIES = [1, 0]

/** The list the game downloads. */
export function tipsForGame() {
	const at = '2023-06-16T00:00:00Z'
	return tipSettings().filter((t) => t.on).flatMap((t, i) => VISIBILITIES.map((visibility) => ({
		Name: `blueprint-tip-${i + 1}-${visibility}`, Title: t.title, Message: t.message, RoomNames: [], Context: 0, InputType: 0,
		Visibility: visibility, AllowCycling: true, RestrictToNewUsers: false, ImageName: t.image, PlatformMask: -1, CreatedAt: at,
	})))
}
