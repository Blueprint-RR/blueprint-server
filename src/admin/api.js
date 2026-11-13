// The admin panel's API, under /admin/api. The panel is a static page; everything it shows and
// everything it changes goes through here.
//
// Panel logins are their own usernames and passwords. They are not Steam accounts and not game
// accounts. Roles are enforced HERE, on every request; what the page hides is only for tidiness.
//   Owner          everything, and the only role that makes owners
//   Co-owner       everything an owner does but make owners
//   Admin          everything but maintenance, stress tests, server settings and panel logins
//   Community Team players (look, message, gift), BlueNet, cases, board/tips/challenge, test plans, audit
//   Moderator      the whitelist, players (look), cases, BlueNet and the audit log
// (PANEL_ROLES below has the exact list.)
import { createHash, randomBytes } from 'node:crypto'
import { Router } from 'express'
import { audit, panelRequest, readAudit, turnedAway } from '../audit.js'
import {
	COACH_ID, accountData, accountsForSteam, clearPassword, createAccount, deleteAccount, getAccount, getAccountByUsername, getWhitelistEntry, linkSteam, steamIdsOf, unlinkSteam,
	hasPassword, listAccounts, mergeAccountData, setAccountData, setPassword, updateAccount,
} from '../accounts.js'
import { DATA_DIR, GAME_VERSION, ROOT, config, savePhoton } from '../config.js'
import { LAUNCHER_FILE, installPath, launcherManifest, publishFile, setLauncherInfo, unpublishFile } from '../launcher.js'
import { WATCH_PRESETS, setDefaultWatchPreset } from '../watchstyle.js'
import { GIFTBOX_SHAPES, GIFTBOX_TEMPLATE_DIR, createGiftBox, deleteGiftBox, deleteGiftBoxWrap, getGiftBox, listGiftBoxes, saveGiftBoxWrap, sendGiftBoxWrap, updateGiftBox } from '../giftboxes.js'
import { LOOK_COLOURS, LOOK_SLOTS, LOOK_TEMPLATE_DIR, createLook, deleteLook, deleteLookTexture, getLook, listLooks, saveLookTexture, searchLookBases, sendLookTexture, updateLook } from '../looks.js'
import { addSkinAttachment, deleteSkinAttachment, duplicateSkinAttachment, saveSkinAttachmentTexture, sendSkinAttachmentFile, setSkinObjects, skinObjectNames, updateSkinAttachments } from '../skins.js'
import { SKIN_MODEL_DIR, SKIN_SLOTS, skinTemplateKey, builtInSkins, createSkin, deleteSkin, deleteSkinModel, deleteSkinTexture, getSkin, listSkins, saveSkinModel, saveSkinTexture, sendSkinModel, sendSkinTexture, skinExtras, skinParts, updateSkin } from '../skins.js'
import { allSettings, db, getBlob, now, setBlob, setSetting } from '../db.js'
import { GAME_ROLES } from '../jwt.js'
import { clearUnanswered, recentRequests, unansweredRequests, uptimeSeconds } from '../log.js'
import { checkPassword, hashPassword } from '../passwords.js'
import { allInstances, clearPresence, presenceOf, touchPresence } from '../presence.js'
import {
	ROLE, allRoomSummaries, answerRoomRoleInvite, clearSubRoomSave, editRoom, getRoomById, modifySubRoom, publishSave, roleIn, roomNameRejection, roomRoles, subRoomSaves,
	transferRoomOwnership, updateRoom,
} from '../rooms.js'
import { pushRoomToRoom } from '../recnet/rooms.js'
import { broadcast, connectedAccountIds } from '../recnet/notify.js'
import { acceptFriendRequest, relationshipsOf, removeFriend, sendFriendRequest, sendMessage, sendPlayerMessage, setRelationshipFlag } from '../recnet/social.js'
import { IMAGE_DIR } from '../recnet/img.js'
import { IMAGE_TYPE, deleteImage, gameImageExtension, imageById, saveImage, setImageAccessibility } from '../recnet/images.js'
import { censorSlurs } from '../slurs.js'
import { sendDirectChat } from '../recnet/chat.js'
import { acceptLatestInvite, joinPlayerInstance } from '../recnet/match.js'
import { balanceOf, credit, pushGift, setBalance } from '../recnet/wallet.js'
import { grantGiftDrop, receiverOwns } from '../recnet/store.js'
import { GAME_ROOM_VERSION, importBases, importPath, importUpload } from '../roomimport.js'
import { ITEM_KINDS, catalog, listItems, removeItem, removedItems, restoreItem, searchCatalog } from '../recnet/catalog.js'
import * as tcm from '../testcases.js'
import { STOREFRONT_NAMES, isEdited, resetStorefront, saveStorefront, storefront, storefrontTypes } from '../storefronts.js'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSteamId } from '../steam.js'
import { boardSettings, dropBoardMedia, importYouTube, saveBoard, storeBoardMedia } from '../board.js'
import { playerStats } from './stats.js'
import { challengeOverview, saveChallengeSettings } from '../challenges.js'
import { builtInImages, resetTips, saveTips, storeTipImage, tipSettings } from '../tips.js'
import { AREAS, MAX_PLAYERS, MAX_SECONDS, startStress, stopStress, stressStatus } from '../stress.js'
import { stressAccounts } from '../stressids.js'
import { addXp, cheerCategoryOf, cheerCounts, giveCheer, setCheerCounts } from '../recnet/progression.js'
import { banLength, parseDuration } from '../duration.js'
import { BADGE_ROLES, badgeBase, badgeBases, createBadge, deleteBadge, grantBadge, listBadges, setBadgePicture, updateBadge } from '../badges.js'
import { allIpBans, banIp, ipsOf, unbanIp } from '../ipbans.js'
import { subscriberCounts } from '../recnet/clubs.js'
import { signOutNow } from '../cases.js'
import { actOnCase, banPlayer, caseCounts, fileReport, getCase, listCases, openCaseCount } from '../cases.js'
import { cancelMaintenance, coachAnnounce, endMaintenance, maintenanceActive, maintenanceState, scheduleMaintenance, start, startMaintenanceNow } from '../maintenance.js'

export const adminApi = Router()

// What each permission opens:
//   whitelist    the whitelist                    players      see players, message them
//   playerAdmin  edit, ban, passwords, Steam links, photos, IP bans, delete, test players
//   gifts        gift boxes to one player or all  rooms        rooms and everything about them
//   audit        the audit log                    cases        reports and what's done about them
//   bluenet      the photo feed                   content      community board, loading tips, weekly challenge
//   testcases    test plans                       store        what the store sells
//   server       the server page, announcements   maintenance  scheduled maintenance
//   stress       stress tests                     settings     Photon apps, Steam checks
//   logins       panel logins                     launcher     what the launcher installs on players' PCs
//   skins        custom equipment skins and custom clothing looks
const ALL = ['whitelist', 'players', 'playerAdmin', 'gifts', 'rooms', 'audit', 'cases', 'bluenet', 'content', 'testcases', 'store', 'server', 'maintenance', 'stress', 'settings', 'logins', 'launcher', 'skins']
export const PANEL_ROLES = {
	Owner: ALL,
	// Everything an owner does, except making anyone an owner (or touching an owner's login).
	CoOwner: ALL,
	// Running the game day to day: everything but maintenance, stress tests, server settings and panel logins.
	Admin: ALL.filter((p) => !['maintenance', 'stress', 'settings', 'logins', 'launcher'].includes(p)),
	// The community: players (looking, messaging, gifting), the photo feed, reports, the board and weekly
	// challenge, test plans. Nothing that changes an account, a room, the store or the server.
	CommunityTeam: ['players', 'gifts', 'bluenet', 'cases', 'content', 'testcases', 'audit'],
	Moderator: ['whitelist', 'players', 'audit', 'cases', 'bluenet'],
}
const GRANTABLE = ['Admin', 'CommunityTeam', 'Moderator']
/** An owner may also make other owners: the server can have several, all equal. */
const grantable = (req) => (isOwner(req) ? ['Owner', 'CoOwner', ...GRANTABLE] : req.login?.role === 'CoOwner' ? ['CoOwner', ...GRANTABLE] : GRANTABLE)
const isOwner = (req) => req.login?.role === 'Owner'
/** Owners and co-owners: who may change who logs in as Coach. */
const runsServer = (req) => req.login?.role === 'Owner' || req.login?.role === 'CoOwner'
/** A co-owner may not touch an owner's login: that would be a way round "only owners make owners". */
const ownerOnly = (req, row) => row.role === 'Owner' && !isOwner(req)
const ownerCount = () => db.prepare("SELECT COUNT(*) AS n FROM panel_logins WHERE role = 'Owner'").get().n
const SESSION_DAYS = 14
const COOKIE = 'blueprint_panel'

// ---- passwords and sessions ----

const hashToken = (token) => createHash('sha256').update(token).digest('hex')

function startSession(res, username) {
	const token = randomBytes(32).toString('base64url')
	const expires = new Date(Date.now() + SESSION_DAYS * 86400_000)
	db.prepare('INSERT INTO panel_sessions (token_hash, username, created_at, expires_at) VALUES (?, ?, ?, ?)')
		.run(hashToken(token), username, now(), expires.toISOString())
	db.prepare('UPDATE panel_logins SET last_sign_in_at = ? WHERE username = ?').run(now(), username)
	// HttpOnly: the page's own scripts cannot read it. SameSite=Strict: other sites cannot send it.
	res.setHeader('Set-Cookie', COOKIE + '=' + token + '; Path=/admin; HttpOnly; SameSite=Strict; Expires=' + expires.toUTCString())
}

function readCookie(req) {
	for (const part of String(req.headers.cookie ?? '').split(';')) {
		const [name, ...rest] = part.trim().split('=')
		if (name === COOKIE) return rest.join('=')
	}
	return null
}

function currentLogin(req) {
	const token = readCookie(req)
	if (!token) return null
	const row = db
		.prepare(
			'SELECT l.username, l.role, l.must_change FROM panel_sessions s JOIN panel_logins l ON l.username = s.username ' +
				'WHERE s.token_hash = ? AND s.expires_at > ?'
		)
		.get(hashToken(token), now())
	return row ? { username: row.username, role: row.role, mustChange: !!row.must_change, can: PANEL_ROLES[row.role] ?? [] } : null
}

const describe = (login) => ({ username: login.username, role: login.role, can: login.can, mustChange: login.mustChange })

function passwordProblem(password) {
	if (typeof password !== 'string' || password.length < 8) return 'Use at least 8 characters.'
	if (password.length > 200) return 'That password is too long.'
	return null
}

const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
const fail = (res, status, error) => res.status(status).json({ error })

// Anything that changes something must carry this header. A form on another website cannot set it,
// which, with the SameSite cookie, closes off cross-site requests.
adminApi.use((req, res, next) => {
	if (req.method !== 'GET' && req.headers['x-blueprint-panel'] !== '1') return fail(res, 400, 'Missing panel header.')
	res.setHeader('Cache-Control', 'no-store')
	// every audit entry made while answering this request says which panel login, from which address
	panelRequest.run({ ip: String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, ''), login: currentLogin(req)?.username ?? null }, next)
})

// ---- first run: nobody can sign in until the owner's login exists ----

const loginCount = () => db.prepare('SELECT COUNT(*) AS n FROM panel_logins').get().n

adminApi.get('/setup', (_req, res) => res.json({ needed: loginCount() === 0 }))

adminApi.post('/setup', (req, res) => {
	if (loginCount() > 0) return fail(res, 409, 'The owner login already exists.')
	if (!isLocal(req)) return fail(res, 403, 'The owner login has to be created on the computer running the server.')
	const username = String(req.body?.username ?? '').trim()
	const password = req.body?.password
	if (!/^[a-z0-9_.-]{3,24}$/i.test(username)) return fail(res, 400, 'Usernames are 3 to 24 letters, numbers, dots, dashes or underscores.')
	const problem = passwordProblem(password)
	if (problem) return fail(res, 400, problem)
	db.prepare("INSERT INTO panel_logins (username, role, password_hash, created_at) VALUES (?, 'Owner', ?, ?)")
		.run(username, hashPassword(password), now())
	audit('admin', 'created the owner login', { actor: username })
	startSession(res, username)
	res.json({ me: describe(currentLoginByName(username)) })
})

function currentLoginByName(username) {
	const row = db.prepare('SELECT username, role, must_change FROM panel_logins WHERE username = ?').get(username)
	return { username: row.username, role: row.role, mustChange: !!row.must_change, can: PANEL_ROLES[row.role] ?? [] }
}

// ---- signing in and out ----

// Five wrong passwords for one username from one address locks that pair out for five minutes.
const failures = new Map()
function tooManyFailures(key) {
	const entry = failures.get(key)
	return !!entry && entry.count >= 5 && Date.now() - entry.last < 5 * 60_000
}
function noteFailure(key) {
	const entry = failures.get(key)
	if (!entry || Date.now() - entry.last > 5 * 60_000) failures.set(key, { count: 1, last: Date.now() })
	else { entry.count++; entry.last = Date.now() }
}

adminApi.post('/session', (req, res) => {
	const username = String(req.body?.username ?? '').trim()
	const password = String(req.body?.password ?? '')
	const key = username.toLowerCase() + '|' + req.socket.remoteAddress
	if (tooManyFailures(key)) return fail(res, 429, 'Too many wrong passwords. Wait five minutes and try again.')
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(username)
	if (!row || !checkPassword(password, row.password_hash)) {
		noteFailure(key)
		return fail(res, 401, "That username and password don't match.")
	}
	failures.delete(key)
	startSession(res, row.username)
	res.json({ me: describe(currentLoginByName(row.username)) })
})

adminApi.get('/session', (req, res) => {
	const login = currentLogin(req)
	if (!login) return fail(res, 401, 'Not signed in.')
	res.json({ me: describe(login) })
})

adminApi.delete('/session', (req, res) => {
	const token = readCookie(req)
	if (token) db.prepare('DELETE FROM panel_sessions WHERE token_hash = ?').run(hashToken(token))
	res.setHeader('Set-Cookie', COOKIE + '=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0')
	res.json({ ok: true })
})

// ---- everything below needs a signed-in login ----

adminApi.use((req, res, next) => {
	req.login = currentLogin(req)
	if (!req.login) return fail(res, 401, 'Not signed in.')
	next()
})

const need = (permission) => (req, res, next) =>
	req.login.can.includes(permission) ? next() : fail(res, 403, 'Your login is not allowed to do that.')

adminApi.put('/password', (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.login.username)
	if (!checkPassword(String(req.body?.current ?? ''), row.password_hash)) return fail(res, 400, 'Your current password is wrong.')
	const problem = passwordProblem(req.body?.next)
	if (problem) return fail(res, 400, problem)
	db.prepare('UPDATE panel_logins SET password_hash = ?, must_change = 0 WHERE username = ?')
		.run(hashPassword(req.body.next), req.login.username)
	audit('admin', 'changed their panel password', { actor: req.login.username })
	res.json({ ok: true })
})

// ---- one call that returns everything this login is allowed to see ----

function whitelistRows() {
	return db
		.prepare('SELECT * FROM whitelist ORDER BY added_at DESC')
		.all()
		.map((row) => {
			const accounts = accountsForSteam(row.steam_id) // most recently used first
			return {
				id: row.steam_id,
				name: row.name || accounts[0]?.username || 'No name yet',
				allowed: !!row.allowed,
				addedBy: row.added_by,
				addedAt: row.added_at,
				lastLogin: accounts[0]?.last_login_at ?? null,
				accountId: accounts[0]?.id ?? null,
				accounts: accounts.map((a) => ({ account: a.id, username: a.username, profileImage: a.profile_image || 'DefaultProfileImage.jpg' })),
			}
		})
}

function playerRows() {
	return listAccounts().filter((account) => !stressAccounts.has(account.id)).map((account) => {
		const presence = presenceOf(account.id)
		return {
			account: account.id,
			name: account.display_name,
			username: account.username,
			profileImage: account.profile_image || 'DefaultProfileImage.jpg',
			steamIds: steamIdsOf(account.id),
			role: account.id === COACH_ID ? 'Built in' : account.role,
			level: account.level,
			banned: !!account.banned,
			influencer: accountData(account).isInfluencer === true,
			banReason: account.ban_reason ?? '',
			bannedUntil: account.banned_until ?? null,
			lastSeen: account.last_login_at,
			online: !!presence,
			room: presence?.room ?? null,
		}
	})
}

function state(login) {
	const can = (permission) => login.can.includes(permission)
	const out = { me: describe(login), settings: allSettings(), build: GAME_VERSION }
	out.whitelist = can('whitelist') ? whitelistRows() : []
	out.turnedAway = can('whitelist') ? turnedAway() : []
	out.players = playerRows()
	out.watchPresets = Object.entries(WATCH_PRESETS).map(([key, p]) => ({ key, label: p.label, colors: p.colors }))
	out.giftBoxes = listGiftBoxes().filter((b) => b.enabled).map((b) => ({ context: b.context, name: b.name })) // for the gift forms' "Gift box" choice
	out.openCases = can('cases') ? openCaseCount() : 0
	out.ipBans = can('playerAdmin') ? allIpBans() : []
	out.audit = can('audit') ? readAudit({ limit: 300 }) : []
	out.logins = db
		.prepare('SELECT username, role, created_at, last_sign_in_at, must_change FROM panel_logins ORDER BY created_at')
		.all()
		.map((row) => ({ username: row.username, role: row.role, createdAt: row.created_at, lastSignIn: row.last_sign_in_at, mustChange: !!row.must_change }))
	if (can('server')) {
		out.server = {
			uptimeSeconds: uptimeSeconds(),
			port: config.port,
			publicUrl: config.publicUrl,
			photon: {
				realtime: !!config.photon.realtimeAppId,
				voice: !!config.photon.voiceAppId,
				chat: !!config.photon.chatAppId,
				region: config.photon.region,
			},
			unanswered: unansweredRequests(),
			hubConnected: connectedAccountIds().length,
			maintenance: maintenanceState(),
			recent: recentRequests(120),
		}
	}
	return out
}

adminApi.get('/state', (req, res) => res.json(state(req.login)))

// The audit log, searched: ?kind=, ?q= (any text, name, Steam id or detail), ?account= (one player), ?before= (older than an id).
adminApi.get('/audit', need('audit'), (req, res) => {
	res.json(readAudit({ kind: req.query.kind, q: req.query.q, accountId: req.query.account, before: req.query.before, limit: req.query.limit ?? 200 }))
})

// ---- whitelist ----

adminApi.post('/whitelist', need('whitelist'), (req, res) => {
	const text = String(req.body?.steam ?? '')
	const steamId = parseSteamId(text)
	if (!steamId) {
		return fail(res, 400, /steamcommunity\.com\/id\//i.test(text)
			? "Custom profile links (steamcommunity.com/id/...) can't be looked up. Paste the 17-digit Steam ID instead."
			: "That isn't a Steam ID. Paste the 17-digit number that starts with 7656, or a steamcommunity.com/profiles/ link.")
	}
	const existing = getWhitelistEntry(steamId)
	if (existing) return fail(res, 409, 'That Steam ID is already on the whitelist' + (existing.name ? ' as ' + existing.name + '.' : '.'))
	const name = String(req.body?.name ?? '').trim().slice(0, 32)
	db.prepare('INSERT INTO whitelist (steam_id, name, allowed, added_by, added_at) VALUES (?, ?, 1, ?, ?)')
		.run(steamId, name, req.login.username, now())
	audit('admin', 'added ' + (name || steamId) + ' to the whitelist', { actor: req.login.username, steamId })
	res.json({ id: steamId, name })
})

adminApi.patch('/whitelist/:steamId', need('whitelist'), (req, res) => {
	const entry = getWhitelistEntry(req.params.steamId)
	if (!entry) return fail(res, 404, 'That Steam ID is not on the whitelist.')
	const label = entry.name || entry.steam_id
	if (typeof req.body?.allowed === 'boolean' && req.body.allowed !== !!entry.allowed) {
		db.prepare('UPDATE whitelist SET allowed = ? WHERE steam_id = ?').run(req.body.allowed ? 1 : 0, entry.steam_id)
		audit('admin', (req.body.allowed ? 'allowed ' : 'paused ') + label, { actor: req.login.username, steamId: entry.steam_id })
	}
	if (typeof req.body?.name === 'string') {
		const name = req.body.name.trim().slice(0, 32)
		if (name && name !== entry.name) {
			db.prepare('UPDATE whitelist SET name = ? WHERE steam_id = ?').run(name, entry.steam_id)
			audit('admin', 'renamed ' + label + ' to ' + name, { actor: req.login.username, steamId: entry.steam_id })
		}
	}
	res.json({ ok: true })
})

adminApi.delete('/whitelist/:steamId', need('whitelist'), (req, res) => {
	const entry = getWhitelistEntry(req.params.steamId)
	if (!entry) return fail(res, 404, 'That Steam ID is not on the whitelist.')
	db.prepare('DELETE FROM whitelist WHERE steam_id = ?').run(entry.steam_id)
	audit('admin', 'removed ' + (entry.name || entry.steam_id) + ' from the whitelist', {
		actor: req.login.username,
		steamId: entry.steam_id,
		data: { name: entry.name, allowed: !!entry.allowed, addedBy: entry.added_by, addedAt: entry.added_at },
	})
	// enough to put the row back exactly as it was (the panel's Undo)
	res.json({ removed: { steam: entry.steam_id, name: entry.name, allowed: !!entry.allowed, addedBy: entry.added_by, addedAt: entry.added_at } })
})

adminApi.post('/whitelist/restore', need('whitelist'), (req, res) => {
	const steamId = parseSteamId(req.body?.steam)
	if (!steamId) return fail(res, 400, 'Nothing to restore.')
	if (getWhitelistEntry(steamId)) return res.json({ ok: true })
	db.prepare('INSERT INTO whitelist (steam_id, name, allowed, added_by, added_at) VALUES (?, ?, ?, ?, ?)')
		.run(steamId, String(req.body?.name ?? '').slice(0, 32), req.body?.allowed === false ? 0 : 1,
			String(req.body?.addedBy ?? req.login.username), String(req.body?.addedAt ?? now()))
	audit('admin', 'put ' + (req.body?.name || steamId) + ' back on the whitelist', { actor: req.login.username, steamId })
	res.json({ ok: true })
})

// ---- settings ----

adminApi.put('/settings', (req, res) => {
	const body = req.body ?? {}
	if (typeof body.whitelistOn === 'boolean') {
		if (!req.login.can.includes('whitelist')) return fail(res, 403, 'Your login is not allowed to do that.')
		setSetting('whitelistOn', body.whitelistOn)
		audit('admin', 'turned the whitelist ' + (body.whitelistOn ? 'on' : 'off'), { actor: req.login.username })
	}
	for (const key of ['blackAvatarSkinColor', 'blackAvatarHairColor']) {
		if (typeof body[key] !== 'string') continue
		if (!req.login.can.includes('settings')) return fail(res, 403, 'Your login is not allowed to do that.')
		const value = body[key].trim()
		if (value && !/^[\w-]{8,64}$/.test(value)) return fail(res, 400, "That isn't a colour id.")
		setSetting(key, value)
		audit('admin', `set the black avatar's ${key === 'blackAvatarSkinColor' ? 'skin' : 'hair'} colour to ${value || 'the default'}`, { actor: req.login.username })
	}
	if (body.watchStylePreset !== undefined) {
		// the watch look a player who never chose one gets
		if (!req.login.can.includes('skins')) return fail(res, 403, "You can't change the default watch style.")
		if (!setDefaultWatchPreset(body.watchStylePreset)) return fail(res, 400, 'Pick one of the presets.')
		audit('admin', 'set the default watch style to ' + WATCH_PRESETS[body.watchStylePreset].label, { actor: req.login.username })
	}
	if (body.requireSteamTicket !== undefined || body.ownerSteamId !== undefined) {
		if (!req.login.can.includes('settings')) return fail(res, 403, 'Only the owner can change server settings.')
		if (typeof body.requireSteamTicket === 'boolean') {
			setSetting('requireSteamTicket', body.requireSteamTicket)
			audit('admin', (body.requireSteamTicket ? 'now requires' : 'no longer requires') + ' a verified Steam login', { actor: req.login.username })
		}
		if (typeof body.ownerSteamId === 'string') {
			const steamId = body.ownerSteamId.trim() === '' ? '' : parseSteamId(body.ownerSteamId)
			if (steamId === null) return fail(res, 400, "That isn't a Steam ID.")
			setSetting('ownerSteamId', steamId)
			audit('admin', steamId ? 'set the owner Steam account' : 'cleared the owner Steam account', { actor: req.login.username, steamId: steamId || null })
		}
	}
	res.json({ settings: allSettings() })
})

// ---- players ----

// Make an account by hand. Normally the game does this itself the first time a Steam account logs in;
// this is for setting one up ahead of time, or for an account nobody logs in to.
adminApi.post('/players', need('playerAdmin'), (req, res) => {
	const username = String(req.body?.username ?? '').trim()
	if (!/^[A-Za-z0-9._-]{3,25}$/.test(username)) return fail(res, 400, 'Usernames are 3 to 25 letters, numbers, dots, dashes or underscores.')
	if (db.prepare('SELECT 1 FROM accounts WHERE username = ?').get(username)) return fail(res, 409, 'Another player already has that username.')
	let steamId = null
	if (String(req.body?.steamId ?? '').trim()) {
		steamId = parseSteamId(req.body.steamId)
		if (!steamId) return fail(res, 400, "That isn't a Steam ID. Leave it empty for an account only a password gets into.")
	}
	const role = String(req.body?.role ?? 'Player')
	if (!(role in GAME_ROLES)) return fail(res, 400, 'Unknown role.')
	const account = createAccount({ username, displayName: String(req.body?.displayName ?? '').trim().slice(0, 50), steamId, role })
	audit('admin', 'created the account ' + account.username + ' (account ' + account.id + ')', { actor: req.login.username, accountId: account.id, steamId })
	res.json({ account: account.id, username: account.username })
})

// Everything the panel can show about one player.
adminApi.get('/players/:id', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const presence = presenceOf(account.id)
	res.json({
		account: account.id,
		builtIn: account.id === COACH_ID,
		username: account.username,
		displayName: account.display_name,
		bio: account.bio,
		profileImage: account.profile_image,
		steam: steamIdsOf(account.id).map((id) => {
			const entry = getWhitelistEntry(id)
			return { id, whitelisted: entry ? !!entry.allowed : null, name: entry?.name ?? '', accounts: accountsForSteam(id).length }
		}),
		role: account.role,
		banned: !!account.banned,
		banReason: account.ban_reason ?? '',
		bannedUntil: account.banned_until ?? null,
		level: account.level,
		xp: account.xp,
		tokens: balanceOf(account.id),
		createdAt: account.created_at,
		lastLogin: account.last_login_at,
		online: !!presence,
		room: presence?.room ?? null,
		hasPassword: hasPassword(account), // whether one is set; the hash itself never leaves the server
		data: accountData(account),
		avatar: getBlob(account.id, 'avatar'),
		devLocker: accountData(account).devLocker === true,
		hasPlus: accountData(account).hasPlus === true,
		isInfluencer: accountData(account).isInfluencer === true,
		isJunior: accountData(account).isJunior === true,
		makerPenEverywhere: accountData(account).makerPenEverywhere === true,
		hideAvatar: accountData(account).hideAvatar === true, // without this the switch always showed off after a reload
		blackAvatar: accountData(account).blackAvatar === true,
		subscribers: { ...subscriberCounts(account.id), fake: Number.isSafeInteger(accountData(account).fakeSubscribers) ? accountData(account).fakeSubscribers : null },
		ips: ipsOf(account.id),
		cheers: cheerCounts(account.id),
	})
})

// Change anything about a player. Only the fields that are sent are touched, and only the ones that
// actually differ are written and logged.
adminApi.patch('/players/:id', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const body = req.body ?? {}
	const builtIn = account.id === COACH_ID
	const fields = {}
	const changed = []
	const detail = [] // the same changes with their old and new values, for the audit log

	if (typeof body.displayName === 'string' && body.displayName.trim() !== account.display_name) {
		const displayName = body.displayName.trim()
		if (!displayName || displayName.length > 50) return fail(res, 400, 'A display name is 1 to 50 characters.')
		fields.displayName = displayName
		changed.push('display name')
		detail.push(`display name "${account.display_name}" → "${displayName}"`)
	}
	if (typeof body.username === 'string' && body.username.trim() !== account.username) {
		const username = body.username.trim()
		if (builtIn) return fail(res, 400, "The built-in account's username can't change.")
		if (!/^[A-Za-z0-9._-]{3,25}$/.test(username)) return fail(res, 400, 'Usernames are 3 to 25 letters, numbers, dots, dashes or underscores.')
		const taken = db.prepare('SELECT id FROM accounts WHERE username = ?').get(username)
		if (taken && taken.id !== account.id) return fail(res, 409, 'Another player already has that username.')
		fields.username = username
		changed.push('username')
		detail.push(`username @${account.username} → @${username}`)
	}
	if (typeof body.bio === 'string' && body.bio !== account.bio) {
		if (body.bio.length > 1000) return fail(res, 400, 'A bio is at most 1000 characters.')
		fields.bio = body.bio
		changed.push('bio')
	}
	if (typeof body.profileImage === 'string' && body.profileImage.trim() !== account.profile_image) {
		if (!body.profileImage.trim()) return fail(res, 400, 'The profile image needs a name.')
		fields.profileImage = body.profileImage.trim()
		changed.push('profile image')
		detail.push(`profile image ${account.profile_image} → ${fields.profileImage}`)
	}
	for (const [key, label, max, min] of [['level', 'level', 9999, -MAX_INT], ['xp', 'XP', MAX_INT, 0]]) {
		if (body[key] === undefined || panelNumber(body[key]) === account[key]) continue
		const value = panelNumber(body[key])
		if (!Number.isInteger(value) || value < min || value > max) return fail(res, 400, 'The ' + label + ' has to be from ' + min.toLocaleString('en-US') + ' to ' + max.toLocaleString('en-US') + '.')
		fields[key] = value
		changed.push(label)
		detail.push(`${label} ${account[key]} → ${value}`)
	}
	let tokens
	if (body.tokens !== undefined && panelNumber(body.tokens) !== balanceOf(account.id)) {
		tokens = panelNumber(body.tokens)
		if (!Number.isInteger(tokens) || tokens < 0 || tokens > MAX_INT) return fail(res, 400, 'Tokens have to be from 0 to 2,147,483,647.')
		changed.push('tokens (' + tokens + ')')
		detail.push(`tokens ${balanceOf(account.id)} → ${tokens}`)
	}
	if (typeof body.role === 'string' && body.role !== account.role) {
		if (builtIn) return fail(res, 400, "The built-in account's role can't change.")
		if (!(body.role in GAME_ROLES)) return fail(res, 400, 'Unknown role.')
		fields.role = body.role
		changed.push('role (' + body.role + ')')
		detail.push(`role ${account.role} → ${body.role}`)
	}
	if (typeof body.banned === 'boolean' && body.banned !== !!account.banned) {
		if (builtIn) return fail(res, 400, "The built-in account can't be banned.")
		fields.banned = body.banned
		changed.push(body.banned ? 'banned' : 'unbanned')
	}
	let data
	if (body.data !== undefined) {
		if (body.data === null || typeof body.data !== 'object' || Array.isArray(body.data)) return fail(res, 400, 'The extra account data has to be a JSON object: { ... }')
		if (JSON.stringify(body.data) !== JSON.stringify(accountData(account))) {
			data = body.data
			changed.push('extra data')
		}
	}
	let devLocker
	if (typeof body.devLocker === 'boolean' && body.devLocker !== (accountData(account).devLocker === true)) {
		devLocker = body.devLocker
		changed.push(devLocker ? 'devlocker on' : 'devlocker off')
	}
	// Per-player flags kept in the account data: Rec Room Plus, influencer (video partner), junior, and a
	// subscriber count to show instead of the real one (null goes back to the real count).
	const flags = {}
	for (const [key, label] of [['hasPlus', 'Rec Room Plus'], ['isInfluencer', 'influencer'], ['isJunior', 'junior'], ['makerPenEverywhere', 'Maker Pen everywhere'], ['hideAvatar', 'avatar hidden'], ['blackAvatar', 'black avatar']]) {
		if (typeof body[key] === 'boolean' && body[key] !== (accountData(account)[key] === true)) {
			if (builtIn && key === 'isJunior') return fail(res, 400, "The built-in account can't be a junior.")
			flags[key] = body[key]
			changed.push(label + (body[key] ? ' on' : ' off'))
		}
	}
	// The cheers they've received, by category: { general, helpful, sportsman, greatHost, creative }.
	let cheers
	if (body.cheers && typeof body.cheers === 'object') {
		const now = cheerCounts(account.id)
		const diff = Object.keys(body.cheers).filter((k) => k in now && k !== 'selected' && Number.isSafeInteger(Number(body.cheers[k])) && Number(body.cheers[k]) >= 0 && Number(body.cheers[k]) !== now[k])
		if (diff.length) { cheers = body.cheers; changed.push('cheers (' + diff.join(', ') + ')') }
	}
	if (body.fakeSubscribers !== undefined) {
		const fake = body.fakeSubscribers === null || body.fakeSubscribers === '' ? null : Number(body.fakeSubscribers)
		if (fake !== null && (!Number.isSafeInteger(fake) || fake < 0 || fake > 2_000_000_000)) return fail(res, 400, 'The subscriber count has to be a whole number, 0 or more.')
		const current = Number.isSafeInteger(accountData(account).fakeSubscribers) ? accountData(account).fakeSubscribers : null
		if (fake !== current) {
			flags.fakeSubscribers = fake
			changed.push(fake === null ? 'real subscriber count' : 'subscriber count shown as ' + fake)
		}
	}
	let avatar
	if (body.avatar !== undefined) {
		if (body.avatar !== null && (typeof body.avatar !== 'object' || Array.isArray(body.avatar))) return fail(res, 400, 'The avatar has to be a JSON object: { ... }')
		if (JSON.stringify(body.avatar) !== JSON.stringify(getBlob(account.id, 'avatar'))) {
			avatar = body.avatar
			changed.push(body.avatar === null ? 'avatar reset' : 'avatar')
		}
	}

	// A new game password, typed by an admin. It is hashed before it is stored, like any other.
	let newPassword
	if (typeof body.password === 'string' && body.password !== '') {
		if (builtIn) return fail(res, 400, "Nobody logs in to the built-in account, so it has no password.")
		if (body.password.length < 6 || body.password.length > 200) return fail(res, 400, 'A password is 6 to 200 characters.')
		newPassword = body.password
		changed.push('password')
	} else if (body.clearPassword === true && hasPassword(account)) {
		changed.push('password removed')
	}

	if (changed.length === 0) return res.json({ ok: true, changed })
	if (newPassword !== undefined) setPassword(account.id, newPassword)
	else if (body.clearPassword === true && hasPassword(account)) clearPassword(account.id)
	if (newPassword !== undefined || body.clearPassword === true) {
		// a password the panel set is theirs to keep; whoever was in the account with the old one is signed out
		mergeAccountData(account.id, { tempPasswordUntil: undefined })
		signOutNow(account.id)
		changed.push('signed out everywhere')
	}
	if (Object.keys(fields).length) updateAccount(account.id, fields)
	if (data !== undefined) setAccountData(account.id, data)
	if (devLocker !== undefined) mergeAccountData(account.id, { devLocker })
	if (Object.keys(flags).length) mergeAccountData(account.id, flags)
	if (cheers) setCheerCounts(account.id, cheers)
	if (tokens !== undefined) setBalance(account.id, tokens)
	if (avatar === null) db.prepare("DELETE FROM account_blobs WHERE account_id = ? AND kind = 'avatar'").run(account.id)
	else if (avatar !== undefined) setBlob(account.id, 'avatar', avatar)
	if (fields.banned) {
		db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(account.id)
		clearPresence(account.id)
	}
	// the audit entry names old and new values where there are simple ones, and the rest by name
	const said = new Set(detail.map((d) => d.split(' ')[0]))
	const summary = [...detail, ...changed.filter((c) => !said.has(c.split(' ')[0]))]
	audit('admin', 'edited ' + account.username + ': ' + summary.join(', '), { actor: req.login.username, accountId: account.id, data: { changed: summary } })
	res.json({ ok: true, changed })
})


// A new profile picture, sent as the raw image bytes. The game shows only PNG and JPEG, so that's what's
// taken here: the panel turns a WebP (or anything else the browser opens) into a JPEG before sending it.
// Each upload gets a new name so the game, which caches pictures by name, fetches the new one.
const MAX_PICTURE = 8 * 1024 * 1024
const NOT_GAME_IMAGE = 'The game shows only PNG and JPEG. Upload through the panel, which converts WebP and other images.'
adminApi.post('/players/:id/picture', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const bytes = req.body
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return fail(res, 400, 'Choose an image file first.')
	if (bytes.length > MAX_PICTURE) return fail(res, 400, 'That image is over 8 MB.')
	const extension = gameImageExtension(bytes)
	if (!extension) return fail(res, 400, NOT_GAME_IMAGE)
	const name = 'profile_' + account.id + '_' + Date.now() + extension
	writeFileSync(join(IMAGE_DIR, name), bytes)
	updateAccount(account.id, { profileImage: name })
	audit('admin', 'changed the profile picture of ' + account.username, { actor: req.login.username, accountId: account.id })
	res.json({ profileImage: name })
})

// A photo on a player's photo wall (their profile's photos in the game), as if they'd taken it with the
// share camera. Raw PNG or JPEG bytes; ?description= and ?private=1 are optional.
const MAX_PHOTO = 20 * 1024 * 1024
adminApi.post('/players/:id/photos', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const bytes = req.body
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return fail(res, 400, 'Choose an image file first.')
	if (bytes.length > MAX_PHOTO) return fail(res, 400, 'That image is over 20 MB.')
	const extension = gameImageExtension(bytes)
	if (!extension) return fail(res, 400, NOT_GAME_IMAGE)
	const description = String(req.query.description ?? '').trim().slice(0, 500)
	const image = saveImage({
		bytes, extension, playerId: account.id, type: IMAGE_TYPE.ShareCamera, accessibility: req.query.private === '1' ? 0 : 1,
		description: description ? censorSlurs(description) : null,
	})
	audit('admin', 'posted a photo to the photo wall of ' + account.username, { actor: req.login.username, accountId: account.id })
	res.json({ id: image.Id, name: image.ImageName })
})

// Make one of a player's photos public or private: { private: true|false }.
adminApi.patch('/players/:id/photos/:photoId', need('playerAdmin'), (req, res) => {
	const image = imageById(Number(req.params.photoId))
	if (!image || image.PlayerId !== Number(req.params.id)) return fail(res, 404, 'No such photo.')
	if (typeof req.body?.private !== 'boolean') return fail(res, 400, 'Say whether the photo is private.')
	setImageAccessibility(image, req.body.private ? 0 : 1)
	audit('admin', `made a photo of account ${image.PlayerId} ${req.body.private ? 'private' : 'public'}`, { actor: req.login.username, accountId: image.PlayerId })
	res.json({ id: image.Id, private: req.body.private })
})

adminApi.delete('/players/:id/photos/:photoId', need('playerAdmin'), (req, res) => {
	const image = imageById(Number(req.params.photoId))
	if (!image || image.PlayerId !== Number(req.params.id)) return fail(res, 404, 'No such photo.')
	deleteImage(image)
	audit('admin', 'deleted a photo of account ' + image.PlayerId, { actor: req.login.username, accountId: image.PlayerId })
	res.json({ ok: true })
})

adminApi.delete('/players/:id/picture', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	updateAccount(account.id, { profileImage: 'DefaultProfileImage.jpg' })
	audit('admin', 'reset the profile picture of ' + account.username, { actor: req.login.username, accountId: account.id })
	res.json({ profileImage: 'DefaultProfileImage.jpg' })
})

// Lets another Steam account log in as this one. Any account can have several, Coach included: that is
// how an account is shared. The Steam account still has to get past the whitelist when it's on.
adminApi.post('/players/:id/steam', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	if (account.id === COACH_ID && !runsServer(req)) return fail(res, 403, 'Only an owner or co-owner can change who logs in as Coach.')
	const steamId = parseSteamId(req.body?.steam)
	if (!steamId) return fail(res, 400, "That isn't a Steam ID or a Steam profile link.")
	if (steamIdsOf(account.id).includes(steamId)) return fail(res, 409, 'That Steam account is already linked.')
	linkSteam(account.id, steamId)
	audit('admin', 'linked a Steam account to ' + account.username, { actor: req.login.username, accountId: account.id, steamId })
	res.json({ steam: steamIdsOf(account.id) })
})

// Stops a Steam account logging in as this one. It keeps any other accounts it has.
adminApi.delete('/players/:id/steam/:steamId', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	if (account.id === COACH_ID && !runsServer(req)) return fail(res, 403, 'Only an owner or co-owner can change who logs in as Coach.')
	if (!unlinkSteam(account.id, req.params.steamId)) return fail(res, 404, "That Steam account isn't linked.")
	audit('admin', 'unlinked a Steam account from ' + account.username, { actor: req.login.username, accountId: account.id, steamId: req.params.steamId })
	res.json({ steam: steamIdsOf(account.id) })
})

// Ends every session the player has. Their game stops being accepted at once and they log in again.
adminApi.post('/players/:id/signout', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account || account.id === COACH_ID) return fail(res, 404, 'No such player.')
	db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(account.id)
	mergeAccountData(account.id, { tokensValidAfter: Math.floor(Date.now() / 1000) + 1 })
	clearPresence(account.id)
	audit('admin', 'signed ' + account.username + ' out of the game', { actor: req.login.username, accountId: account.id })
	res.json({ ok: true })
})

// Deletes the account and everything saved under it. The username has to be typed back to do it.
adminApi.delete('/players/:id', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	if (account.id === COACH_ID) return fail(res, 400, "The built-in account can't be deleted.")
	if (String(req.body?.confirm ?? '') !== account.username) return fail(res, 400, 'Type the username exactly to delete the account.')
	const steamId = steamIdsOf(account.id)[0] ?? null // its links go with it
	deleteAccount(account.id)
	clearPresence(account.id)
	audit('admin', 'deleted the account ' + account.username + ' (account ' + account.id + ')', {
		actor: req.login.username,
		accountId: account.id,
		steamId,
	})
	res.json({ ok: true })
})

// ---- panel logins: the owner only ----

const oneTimePassword = () => randomBytes(9).toString('base64url')

adminApi.post('/logins', need('logins'), (req, res) => {
	const username = String(req.body?.username ?? '').trim()
	const role = String(req.body?.role ?? '')
	if (!/^[a-z0-9_.-]{3,24}$/i.test(username)) return fail(res, 400, 'Usernames are 3 to 24 letters, numbers, dots, dashes or underscores.')
	if (!grantable(req).includes(role)) return fail(res, role === 'Owner' ? 403 : 400, role === 'Owner' ? 'Only an owner can make someone an owner.' : 'Pick a role for the new login.')
	if (db.prepare('SELECT 1 FROM panel_logins WHERE username = ?').get(username)) return fail(res, 409, "There's already a login called " + username + '.')
	const password = oneTimePassword()
	db.prepare('INSERT INTO panel_logins (username, role, password_hash, must_change, created_at) VALUES (?, ?, ?, 1, ?)')
		.run(username, role, hashPassword(password), now())
	audit('admin', 'created a panel login for ' + username + ' (' + role + ')', { actor: req.login.username })
	res.json({ username, role, password })
})

adminApi.post('/logins/:username/reset', need('logins'), (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.params.username)
	if (!row) return fail(res, 404, 'No such login.')
	if (row.role === 'Owner' && row.username.toLowerCase() !== req.login.username.toLowerCase()) return fail(res, 403, "The owner's password can only be changed by the owner.")
	const password = oneTimePassword()
	db.prepare('UPDATE panel_logins SET password_hash = ?, must_change = 1 WHERE username = ?').run(hashPassword(password), row.username)
	db.prepare('DELETE FROM panel_sessions WHERE username = ?').run(row.username)
	audit('admin', "reset " + row.username + "'s panel password", { actor: req.login.username })
	res.json({ username: row.username, password })
})

adminApi.delete('/logins/:username', need('logins'), (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.params.username)
	if (!row) return fail(res, 404, 'No such login.')
	if (row.username.toLowerCase() === req.login.username.toLowerCase()) return fail(res, 403, "You can't remove your own login.")
	if (ownerOnly(req, row)) return fail(res, 403, "Only an owner can remove an owner's login.")
	if (row.role === 'Owner' && ownerCount() <= 1) return fail(res, 403, "The last owner's login can't be removed.")
	db.prepare('DELETE FROM panel_sessions WHERE username = ?').run(row.username)
	db.prepare('DELETE FROM panel_logins WHERE username = ?').run(row.username)
	audit('admin', "removed " + row.username + "'s panel login", { actor: req.login.username })
	res.json({ ok: true })
})

// Changing a login's role. Only an owner makes owners or changes one; there is always at least one owner.
adminApi.patch('/logins/:username', need('logins'), (req, res) => {
	const row = db.prepare('SELECT * FROM panel_logins WHERE username = ?').get(req.params.username)
	if (!row) return fail(res, 404, 'No such login.')
	const role = String(req.body?.role ?? '')
	if (ownerOnly(req, row)) return fail(res, 403, "Only an owner can change an owner's role.")
	if (!grantable(req).includes(role)) return fail(res, role === 'Owner' ? 403 : 400, role === 'Owner' ? 'Only an owner can make someone an owner.' : 'Pick a role.')
	if (role === row.role) return res.json({ ok: true })
	if (row.role === 'Owner' && ownerCount() <= 1) return fail(res, 403, 'The server needs at least one owner.')
	db.prepare('UPDATE panel_logins SET role = ? WHERE username = ?').run(role, row.username)
	db.prepare('DELETE FROM panel_sessions WHERE username = ?').run(row.username) // signs in again with the new role
	audit('admin', `made ${row.username} ${role === 'Admin' ? 'an admin' : role === 'CoOwner' ? 'a co-owner' : 'a ' + role.toLowerCase()}`, { actor: req.login.username })
	res.json({ ok: true })
})

// ---- rooms ----

adminApi.get('/rooms', need('rooms'), (_req, res) => {
	const live = allInstances()
	const names = new Map(listAccounts().map((a) => [a.id, a.username]))
	res.json({
		rooms: allRoomSummaries().map((r) => ({
			...r,
			creator: names.get(r.creatorId) ?? 'Player' + r.creatorId,
			instances: live.filter((i) => i.roomId === r.id).map((i) => ({ id: i.roomInstanceId, players: i.players.map((p) => names.get(p) ?? String(p)), isPrivate: i.isPrivate })),
		})),
	})
})

adminApi.get('/rooms/:id', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	res.json({ room, saves: Object.fromEntries((room.SubRooms ?? []).map((s) => [s.SubRoomId, subRoomSaves(s.SubRoomId)])) })
})

// The settings the game's own room screens change, on/off ones by the room's field name.
const ROOM_SWITCHES = {
	CloningAllowed: 'cloning allowed', SupportsScreens: 'screens', SupportsWalkVR: 'walk VR', SupportsTeleportVR: 'teleport VR', SupportsVRLow: 'low-end VR',
	SupportsQuest2: 'Quest 2', SupportsMobile: 'mobile', SupportsJuniors: 'juniors', SupportsLevelVoting: 'level voting', ExcludeFromLists: 'hidden from lists',
	ExcludeFromSearch: 'hidden from search', IsRRO: 'Rec Room Original', IsRecRoomApproved: 'approved',
}
const VISIBILITY = { 0: 'private', 1: 'public', 2: 'unlisted' }
/** Tells the game of everyone in the room (and anyone who runs it) what the room looks like now. */
const pushRoomEdit = (room) => room && pushRoomToRoom(room, room.CreatorAccountId, ...roomRoles(room).filter((r) => r.Role >= ROLE.CoOwner).map((r) => r.AccountId))

// Anything about a room: name, description, visibility, warnings, max players, its switches, its picture (an
// image name the server has). Every change is audited one by one, with the old and new value.
adminApi.patch('/rooms/:id', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	const body = req.body ?? {}
	const patch = {}
	const changes = []
	const change = (field, label, from, to) => { patch[field] = to; changes.push({ field, label, from, to }) }
	if (typeof body.name === 'string' && body.name.trim() && body.name.trim() !== room.Name) {
		const name = body.name.trim()
		if (room.CreatorAccountId === COACH_ID) return fail(res, 400, "An official room's name is what the game looks it up by, so it can't change.")
		const bad = roomNameRejection(name, 'room name')
		if (bad) return fail(res, 400, bad)
		if (db.prepare('SELECT id FROM rooms WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, room.RoomId)) return fail(res, 409, 'Another room already has that name.')
		change('Name', 'name', room.Name, name)
	}
	if (typeof body.description === 'string' && body.description !== (room.Description ?? '')) change('Description', 'description', room.Description ?? '', body.description.slice(0, 1000))
	if (body.accessibility !== undefined && Number(body.accessibility) !== room.Accessibility) {
		if (!(Number(body.accessibility) in VISIBILITY)) return fail(res, 400, 'Unknown visibility.')
		change('Accessibility', 'visibility', VISIBILITY[room.Accessibility] ?? room.Accessibility, Number(body.accessibility))
	}
	if (typeof body.imageName === 'string' && body.imageName.trim() && body.imageName.trim() !== room.ImageName) {
		const imageName = body.imageName.trim()
		if (!/^[\w./-]+$/.test(imageName) || imageName.includes('..')) return fail(res, 400, "That isn't an image name.")
		change('ImageName', 'picture', room.ImageName ?? '', imageName)
	}
	if (body.warningMask !== undefined && Number(body.warningMask) !== (room.WarningMask ?? 0)) {
		if (!Number.isSafeInteger(Number(body.warningMask)) || Number(body.warningMask) < 0) return fail(res, 400, 'Unknown content warning.')
		change('WarningMask', 'content warnings', room.WarningMask ?? 0, Number(body.warningMask))
	}
	if (typeof body.customWarning === 'string' && body.customWarning !== (room.CustomWarning ?? '')) change('CustomWarning', 'custom warning', room.CustomWarning ?? '', body.customWarning.slice(0, 100) || null)
	for (const [field, label] of Object.entries(ROOM_SWITCHES)) {
		if (typeof body[field] === 'boolean' && body[field] !== (room[field] === true)) change(field, label, room[field] === true, body[field])
	}
	if (body.maxPlayers !== undefined) {
		const max = Number(body.maxPlayers)
		if (!Number.isInteger(max) || max < 1 || max > 100) return fail(res, 400, 'Max players is 1 to 100.')
		const sub = Number(body.subRoomId ?? room.SubRooms[0]?.SubRoomId)
		const current = room.SubRooms.find((s) => s.SubRoomId === sub)
		if (!current) return fail(res, 404, 'No such subroom.')
		if (current.MaxPlayers !== max) {
			modifySubRoom(room.RoomId, sub, { maxPlayers: max })
			changes.push({ field: 'MaxPlayers', label: `max players in ${current.Name || 'subroom ' + sub}`, from: current.MaxPlayers, to: max })
		}
	}
	if (changes.length === 0) return res.json({ ok: true, changed: [] })
	const updated = Object.keys(patch).length ? editRoom(room.RoomId, (r) => Object.assign(r, patch)) : getRoomById(room.RoomId)
	pushRoomEdit(updated)
	audit('admin', `edited the room ${room.Name}: ` + changes.map((c) => `${c.label} ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join('; '), {
		actor: req.login.username, data: { roomId: room.RoomId, changes },
	})
	res.json({ ok: true, changed: changes.map((c) => c.field) })
})

// A new room picture, as raw PNG or JPEG bytes (the panel converts anything else). It's also kept as a room
// photo, so it can be picked again later.
// ---- importing rooms (src/roomimport.js): Rec Room's data export, or a .room / .binpb save ----
const importOwner = (text) => {
	const t = String(text ?? '').trim()
	if (!t) return getAccount(2) ?? getAccount(COACH_ID)
	return /^\d+$/.test(t) ? getAccount(Number(t)) : getAccountByUsername(t.replace(/^@/, ''))
}
const importDone = (req, res, how, done) => {
	for (const room of done.rooms) audit('admin', `imported the room ${room.name} (${how}; ${room.subRooms.length} subroom(s))`, { actor: req.login.username, data: { roomId: room.id } })
	res.json({ ...done, rooms: done.rooms })
}
adminApi.get('/room-import', need('rooms'), (_req, res) => res.json({ bases: importBases(), gameVersion: GAME_ROOM_VERSION }))
// an uploaded zip of a room's folder, or one save
adminApi.post('/room-import', need('rooms'), (req, res) => {
	const bytes = req.body
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return fail(res, 400, 'Choose a file first.')
	const owner = importOwner(req.query.owner)
	if (!owner) return fail(res, 400, 'Nobody is called that: use a username or an account id for the owner.')
	try { importDone(req, res, 'uploaded ' + String(req.query.filename ?? 'file'), importUpload(bytes, String(req.query.filename ?? 'room.room'), { accountId: owner.id, baseRoomId: req.query.base || null, name: req.query.name || null, credit: String(req.query.credit ?? '') })) }
	catch (err) { fail(res, 400, err.message) }
})
// from a folder or a file on the server's own PC (where a data export usually is already)
adminApi.post('/room-import/path', need('server'), (req, res) => {
	const body = req.body ?? {}
	const owner = importOwner(body.owner)
	if (!owner) return fail(res, 400, 'Nobody is called that: use a username or an account id for the owner.')
	try { importDone(req, res, 'from ' + body.path, importPath(body.path, { accountId: owner.id, baseRoomId: body.base || null, name: body.name || null, credit: String(body.credit ?? '') })) }
	catch (err) { fail(res, 400, err.message) }
})

adminApi.post('/rooms/:id/image', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	const bytes = req.body
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return fail(res, 400, 'Choose an image file first.')
	if (bytes.length > MAX_PHOTO) return fail(res, 400, 'That image is over 20 MB.')
	const extension = gameImageExtension(bytes)
	if (!extension) return fail(res, 400, NOT_GAME_IMAGE)
	const image = saveImage({ bytes, extension, playerId: room.CreatorAccountId ?? COACH_ID, type: IMAGE_TYPE.RoomThumbnail, roomId: room.RoomId })
	const updated = editRoom(room.RoomId, (r) => { r.ImageName = image.ImageName })
	pushRoomEdit(updated)
	audit('admin', `uploaded a new picture for the room ${room.Name}`, { actor: req.login.username, data: { roomId: room.RoomId, from: room.ImageName, to: image.ImageName } })
	res.json({ imageName: image.ImageName })
})

// Photos to pick a room picture from: the ones taken in this room first, then everyone's latest public ones.
adminApi.get('/rooms/:id/photos', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	const row = (r) => ({ id: r.id, name: r.name, by: r.player_id, takenHere: r.room_id === room.RoomId, at: r.created_at })
	const here = db.prepare('SELECT * FROM images WHERE room_id = ? ORDER BY id DESC LIMIT 60').all(room.RoomId).map(row)
	const recent = db.prepare('SELECT * FROM images WHERE accessibility = 1 AND (room_id IS NULL OR room_id <> ?) AND type IN (?, ?) ORDER BY id DESC LIMIT 60')
		.all(room.RoomId, IMAGE_TYPE.ShareCamera, IMAGE_TYPE.RoomThumbnail).map(row)
	res.json({ current: room.ImageName ?? '', photos: [...here, ...recent] })
})

const ROLE_NAMES = { [ROLE.None]: 'nothing', [ROLE.Host]: 'host', [ROLE.Moderator]: 'moderator', [ROLE.CoOwner]: 'co-owner', [ROLE.Creator]: 'creator' }
const playerFrom = (value) => {
	const text = String(value ?? '').trim()
	const tagged = /#(\d+)\s*$/.exec(text)?.[1] ?? (/^\d+$/.test(text) ? text : null)
	return tagged ? getAccount(Number(tagged)) : getAccountByUsername(text.replace(/^@/, ''))
}

// Puts a player in a role in the room straight away, co-owner included, with no invite to accept.
adminApi.post('/rooms/:id/roles', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	const account = playerFrom(req.body?.player)
	if (!account) return fail(res, 404, 'No such player. Use their username or account id.')
	const role = Number(req.body?.role)
	if (![ROLE.Host, ROLE.Moderator, ROLE.CoOwner].includes(role)) return fail(res, 400, 'A role is host, moderator or co-owner.')
	if (account.id === room.CreatorAccountId) return fail(res, 400, `${account.username} created the room already.`)
	const before = roleIn(room, account.id)
	const updated = editRoom(room.RoomId, (r) => {
		const roles = roomRoles(r).filter((x) => x.AccountId !== account.id)
		roles.push({ AccountId: account.id, Role: role, LastChangedByAccountId: COACH_ID, InvitedRole: ROLE.None })
		r.Roles = roles
	})
	pushRoomEdit(updated)
	pushRoomToRoom(updated, account.id)
	audit('admin', `made ${account.username} ${ROLE_NAMES[role]} of the room ${room.Name} (was ${ROLE_NAMES[before] ?? before})`, { actor: req.login.username, accountId: account.id, data: { roomId: room.RoomId, from: before, to: role } })
	res.json({ ok: true, roles: roomRoles(updated) })
})

adminApi.delete('/rooms/:id/roles/:accountId', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	const accountId = Number(req.params.accountId)
	if (accountId === room.CreatorAccountId) return fail(res, 400, "The creator can't be removed. Hand the room to someone else first.")
	const before = roleIn(room, accountId)
	const updated = editRoom(room.RoomId, (r) => { r.Roles = roomRoles(r).filter((x) => x.AccountId !== accountId) })
	pushRoomEdit(updated)
	pushRoomToRoom(updated, accountId)
	audit('admin', `took ${getAccount(accountId)?.username ?? 'account ' + accountId} off the room ${room.Name} (was ${ROLE_NAMES[before] ?? before})`, { actor: req.login.username, accountId, data: { roomId: room.RoomId, from: before } })
	res.json({ ok: true, roles: roomRoles(updated) })
})

// Hands the room to another player; the old creator stays on as co-owner.
adminApi.post('/rooms/:id/creator', need('rooms'), (req, res) => {
	const room = getRoomById(Number(req.params.id))
	if (!room) return fail(res, 404, 'No such room.')
	if (room.IsDorm) return fail(res, 400, "A dorm belongs to its player and can't be handed over.")
	const account = playerFrom(req.body?.player)
	if (!account) return fail(res, 404, 'No such player. Use their username or account id.')
	if (account.id === room.CreatorAccountId) return fail(res, 400, `${account.username} already owns it.`)
	const updated = transferRoomOwnership(room.RoomId, room.CreatorAccountId, account.id)
	if (!updated) return fail(res, 400, "That room can't be handed over.")
	pushRoomEdit(updated)
	audit('admin', `handed the room ${room.Name} from ${getAccount(room.CreatorAccountId)?.username ?? room.CreatorAccountId} to ${account.username}`, { actor: req.login.username, accountId: account.id, data: { roomId: room.RoomId, from: room.CreatorAccountId, to: account.id } })
	res.json({ ok: true, roles: roomRoles(updated) })
})

adminApi.post('/rooms/:id/subrooms/:sub/restore', need('rooms'), (req, res) => {
	const room = publishSave(Number(req.params.id), Number(req.params.sub), Number(req.body?.saveId))
	if (!room) return fail(res, 404, 'No such save.')
	audit('admin', 'restored save ' + req.body.saveId + ' in ' + room.Name, { actor: req.login.username, data: { roomId: room.RoomId } })
	res.json({ ok: true })
})

adminApi.post('/rooms/:id/subrooms/:sub/clear', need('rooms'), (req, res) => {
	const room = clearSubRoomSave(Number(req.params.id), Number(req.params.sub))
	if (!room) return fail(res, 404, 'No such room.')
	audit('admin', 'cleared what was built in ' + room.Name, { actor: req.login.username, data: { roomId: room.RoomId } })
	res.json({ ok: true })
})

// ---- talking to players ----

// A message from Coach in one player's inbox (and on their screen if they're in the game).
adminApi.post('/players/:id/message', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account || account.id === COACH_ID) return fail(res, 404, 'No such player.')
	const text = String(req.body?.message ?? '').trim()
	if (!text || text.length > 500) return fail(res, 400, 'A message is 1 to 500 characters.')
	sendMessage(COACH_ID, account.id, 100, text) // a Coach message, not a text message
	audit('admin', 'messaged ' + account.username + ': ' + text, { actor: req.login.username, accountId: account.id })
	res.json({ ok: true })
})

// A Coach announcement: on the screen of everyone in the game now, and (keep, the default) in every
// player's inbox too, so whoever is offline reads it at their next login.
adminApi.post('/broadcast', need('server'), (req, res) => {
	const text = String(req.body?.message ?? '').trim()
	if (!text || text.length > 500) return fail(res, 400, 'A message is 1 to 500 characters.')
	const sent = coachAnnounce(text, { keep: req.body?.keep !== false })
	audit('admin', 'announced to everyone (' + sent + ' online): ' + text, { actor: req.login.username })
	res.json({ sent })
})

// ---- maintenance ----

adminApi.get('/maintenance', need('maintenance'), (_req, res) => res.json(maintenanceState()))

// { in: "15m" | "1h" | "" } (empty starts it now), or the older { inMinutes } / { at }.
adminApi.post('/maintenance', need('maintenance'), (req, res) => {
	if (req.body?.in !== undefined) {
		if (String(req.body.in).trim() === '') {
			const message = String(req.body?.message ?? '').trim().slice(0, 300)
			startMaintenanceNow(message)
			audit('admin', 'started maintenance now' + (message ? ': ' + message : ''), { actor: req.login.username })
			return res.json(maintenanceState())
		}
		const ms = parseDuration(req.body.in)
		if (ms === null) return fail(res, 400, `"${String(req.body.in).trim()}" isn't a length of time. Try 15m, 1h or 2 hours, or leave it empty to start now.`)
		req.body.inMinutes = ms / 60_000
	}
	const minutes = Number(req.body?.inMinutes)
	const at = typeof req.body?.at === 'string' && req.body.at ? Date.parse(req.body.at) : Date.now() + minutes * 60_000
	if (Number.isNaN(at) || at < Date.now() - 60_000 || at > Date.now() + 7 * 24 * 3600_000) return fail(res, 400, 'Pick a time within the next week.')
	const message = String(req.body?.message ?? '').trim().slice(0, 300)
	scheduleMaintenance(new Date(Math.max(at, Date.now())).toISOString(), message)
	audit('admin', 'scheduled maintenance for ' + new Date(at).toISOString() + (message ? ': ' + message : ''), { actor: req.login.username })
	res.json(maintenanceState())
})

adminApi.post('/maintenance/start', need('maintenance'), (req, res) => {
	start()
	res.json(maintenanceState())
})

adminApi.delete('/maintenance', need('maintenance'), (req, res) => {
	if (maintenanceActive()) endMaintenance()
	else cancelMaintenance()
	audit('admin', 'ended or cancelled maintenance', { actor: req.login.username })
	res.json(maintenanceState())
})

// ---- Photon (owner only; the ids are never sent back) ----

adminApi.put('/photon', need('settings'), (req, res) => {
	const body = req.body ?? {}
	const clean = (v) => (typeof v === 'string' ? v.trim() : undefined)
	const ids = { realtimeAppId: clean(body.realtimeAppId), voiceAppId: clean(body.voiceAppId), chatAppId: clean(body.chatAppId) }
	for (const value of Object.values(ids)) {
		if (value && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return fail(res, 400, 'A Photon app id looks like 8-4-4-4-12 hex digits.')
	}
	const region = clean(body.region)
	if (region !== undefined && !/^[a-z]{2,6}$/.test(region)) return fail(res, 400, 'A Photon region is a short code like us, eu or asia.')
	savePhoton({ ...Object.fromEntries(Object.entries(ids).filter(([, v]) => v)), region })
	audit('admin', 'changed the Photon apps', { actor: req.login.username, data: { changed: Object.keys(ids).filter((k) => ids[k]).concat(region ? ['region'] : []) } })
	res.json({ ok: true })
})

// ---- server page ----

adminApi.delete('/unanswered', need('server'), (req, res) => {
	clearUnanswered()
	res.json({ ok: true })
})

// ---- test case management: the build's QA to-do list, worked through in the game ----

const planDetail = (plan) => ({
	...tcm.planView(plan),
	cases: tcm.casesOf(plan.id).map((c) => ({
		id: c.id, key: `BP-${c.id}`, title: c.title, description: c.description, roomName: c.room_name, tags: JSON.parse(c.tags), link: c.link,
		reporter: c.reporter_id ? { id: c.reporter_id, name: getAccount(c.reporter_id)?.display_name ?? `Account ${c.reporter_id}` } : null,
		attachments: JSON.parse(c.attachments || '[]'), createdAt: c.created_at,
	})),
	passes: tcm.passesOf(plan.id).map(tcm.panelPass),
})
const idOf = (req, name = 'id') => Number(req.params[name])

adminApi.get('/testcases', need('testcases'), (_req, res) => res.json(tcm.plans().map(planDetail)))
adminApi.post('/testcases/plans', need('testcases'), (req, res) => {
	const id = tcm.createPlan(req.body ?? {})
	if (!id) return fail(res, 400, 'Give the plan a name.')
	audit('admin', `made test plan ${id}`, { actor: req.login.username })
	res.json(planDetail(tcm.planById(id)))
})
adminApi.patch('/testcases/plans/:id', need('testcases'), (req, res) => {
	if (!tcm.updatePlan(idOf(req), req.body ?? {})) return fail(res, 404, 'No such plan.')
	res.json(planDetail(tcm.planById(idOf(req))))
})
adminApi.delete('/testcases/plans/:id', need('testcases'), (req, res) => {
	if (!tcm.deletePlan(idOf(req))) return fail(res, 404, 'No such plan.')
	audit('admin', `deleted test plan ${idOf(req)}`, { actor: req.login.username })
	res.json({ ok: true })
})
adminApi.post('/testcases/plans/:id/cases', need('testcases'), (req, res) => {
	const id = tcm.createCase(idOf(req), req.body ?? {})
	if (!id) return fail(res, 400, tcm.planById(idOf(req)) ? 'Give the test case a title.' : 'No such plan.')
	res.json(planDetail(tcm.planById(idOf(req))))
})
adminApi.patch('/testcases/cases/:id', need('testcases'), (req, res) => {
	const c = tcm.caseById(idOf(req))
	if (!c || !tcm.updateCase(c.id, req.body ?? {})) return fail(res, 404, 'No such test case.')
	res.json(planDetail(tcm.planById(c.plan_id)))
})
// A screenshot or log a bug report attached, as the game sent it.
adminApi.get('/testcases/cases/:id/files/:name', need('testcases'), (req, res) => {
	const c = tcm.caseById(idOf(req))
	const file = c && JSON.parse(c.attachments || '[]').find((a) => a.name === req.params.name)
	if (!file) return fail(res, 404, 'No such attachment.')
	res.sendFile(join(DATA_DIR, 'bugreports', String(c.id), file.name), { dotfiles: 'deny' })
})

adminApi.delete('/testcases/cases/:id', need('testcases'), (req, res) => {
	const c = tcm.caseById(idOf(req))
	if (!c) return fail(res, 404, 'No such test case.')
	tcm.deleteCase(c.id)
	res.json(planDetail(tcm.planById(c.plan_id)))
})
adminApi.post('/testcases/plans/:id/passes', need('testcases'), (req, res) => {
	const id = tcm.startPass(idOf(req), req.body ?? {})
	if (!id) return fail(res, 404, 'No such plan.')
	audit('admin', `started test pass ${id}`, { actor: req.login.username })
	res.json(planDetail(tcm.planById(idOf(req))))
})
adminApi.post('/testcases/passes/:id/close', need('testcases'), (req, res) => {
	const pass = tcm.passById(idOf(req))
	if (!pass) return fail(res, 404, 'No such test pass.')
	tcm.closePass(pass.id)
	res.json(planDetail(tcm.planById(pass.plan_id)))
})
adminApi.delete('/testcases/passes/:id', need('testcases'), (req, res) => {
	const pass = tcm.passById(idOf(req))
	if (!pass) return fail(res, 404, 'No such test pass.')
	tcm.deletePass(pass.id)
	res.json(planDetail(tcm.planById(pass.plan_id)))
})

// ---- the store: what each storefront sells, and for how much ----

/** The game keeps balances as 32-bit numbers; nothing the panel sets goes past this. */
const MAX_INT = 2_147_483_647
/** A number from the panel, written with or without commas (2,147,483,647). */
const panelNumber = (v) => (typeof v === 'string' ? Number(v.replace(/[,\s_]/g, '')) : Number(v))

const STORE_CURRENCIES = { 2: 'Tokens', 0: 'Tickets', 3: 'Gold', 4: 'Silver' }
const itemKind = (d) => (d.IsQuery ? 'random' : d.AvatarItemDesc ? 'avatar' : d.EquipmentModificationGuid ? 'equipment' : d.ConsumableItemDesc ? 'consumable' : 'other')
const toStoreRow = (item) => ({
	id: item.PurchasableItemId, name: item.GiftDrop.FriendlyName || '(unnamed)', kind: itemKind(item.GiftDrop), rarity: item.GiftDrop.Rarity ?? 0,
	key: item.GiftDrop.AvatarItemDesc || item.GiftDrop.EquipmentModificationGuid || item.GiftDrop.ConsumableItemDesc || '',
	prices: item.Prices.map((p) => ({ currencyType: p.CurrencyType, price: p.Price })), featured: !!item.IsFeatured,
	set: item.GiftDrop.ItemSetId ? item.GiftDrop.ItemSetFriendlyName || `Set ${item.GiftDrop.ItemSetId}` : '',
})
/**
 * Puts an item in a set (the store groups a set's items together), by the set's name: a name any
 * storefront already uses keeps that set's id, a new one gets the next id. An empty name takes it out.
 */
function setItemSet(drop, name) {
	const n = String(name ?? '').trim().slice(0, 80)
	if (!n) { drop.ItemSetId = 0; drop.ItemSetFriendlyName = ''; return }
	const all = storefrontTypes().flatMap((t) => storefront(t)?.StoreItems ?? []).map((i) => i.GiftDrop)
	const same = all.find((d) => d.ItemSetId && (d.ItemSetFriendlyName || '').toLowerCase() === n.toLowerCase())
	drop.ItemSetId = same ? same.ItemSetId : Math.max(0, ...all.map((d) => d.ItemSetId || 0)) + 1
	drop.ItemSetFriendlyName = n
}
const storeType = (req, res) => {
	const type = Number(req.params.type)
	const sf = Number.isSafeInteger(type) ? storefront(type) : null
	if (!sf) { fail(res, 404, 'No such storefront.'); return null }
	return { type, sf: structuredClone(sf) }
}
const validPrice = (v) => Number.isSafeInteger(v) && v >= 0 && v <= MAX_INT

// ---- custom equipment skins (src/skins.js) ----

const TEMPLATE_DIR = join(DATA_DIR, 'skin-templates') // the built-in skins' own textures, exported by tools/kb/export_skin_templates.py
const templatesOf = (prefabName, guid, name) => {
	const key = skinTemplateKey(prefabName, guid)
	return { guid, name, key, templates: key ? Object.keys(SKIN_SLOTS).filter((slot) => existsSync(join(TEMPLATE_DIR, key, slot + '.png'))) : [] }
}
const skinsView = () => ({
	// each with its tool's parts: what a model can be uploaded for, and the game's own model of each
	// (and the tool's own attachment sets, which the skin can switch on or off)
	skins: listSkins().map((s) => ({ ...s, parts: skinParts(s.prefabName, s.baseGuid), extras: skinExtras(s.prefabName, s.baseGuid), objectNames: skinObjectNames(s.prefabName) })),
	slots: SKIN_SLOTS,
	// the game's own skins by tool: what a new skin can be modelled on, and whether its textures were exported to paint over
	// (each tool's first entry, guid '', is the default item: the tool with no skin on)
	tools: Object.values(builtInSkins().reduce((tools, e) => {
		const tool = (tools[e.PrefabName] ??= { prefabName: e.PrefabName, skins: [templatesOf(e.PrefabName, '', 'The default item (no skin)')] })
		tool.skins.push(templatesOf(e.PrefabName, e.ModificationGuid, e.FriendlyName))
		return tools
	}, {})).sort((a, b) => a.prefabName.localeCompare(b.prefabName)),
})

adminApi.get('/skins', need('skins'), (_req, res) => res.json(skinsView()))

adminApi.post('/skins', need('skins'), (req, res) => {
	const made = createSkin({ name: req.body?.name, baseGuid: req.body?.baseGuid ?? '', prefabName: req.body?.prefabName, createdBy: req.login.username })
	if (made.error) return fail(res, 400, made.error)
	audit('admin', 'made the equipment skin "' + made.skin.name + '" for ' + made.skin.prefabName, { actor: req.login.username })
	res.json({ ...skinsView(), made: made.skin.guid })
})

adminApi.patch('/skins/:guid', need('skins'), (req, res) => {
	const body = req.body ?? {}
	const changed = updateSkin(req.params.guid, { name: body.name, baseGuid: body.baseGuid, rarity: body.rarity, enabled: body.enabled, prefabName: body.prefabName })
	if (changed.error) return fail(res, changed.error === 'No such skin.' ? 404 : 400, changed.error)
	audit('admin', 'changed the equipment skin "' + changed.skin.name + '"', { actor: req.login.username })
	res.json(skinsView())
})

adminApi.delete('/skins/:guid', need('skins'), (req, res) => {
	const skin = getSkin(req.params.guid)
	if (!skin || !deleteSkin(req.params.guid)) return fail(res, 404, 'No such skin.')
	audit('admin', 'deleted the equipment skin "' + skin.name + '"', { actor: req.login.username })
	res.json(skinsView())
})

// One texture: raw PNG or JPEG bytes.
adminApi.post('/skins/:guid/textures/:slot', need('skins'), (req, res) => {
	const error = saveSkinTexture(req.params.guid, req.params.slot, req.body)
	if (error) return fail(res, error === 'No such skin.' ? 404 : 400, error)
	audit('admin', 'set the ' + req.params.slot + ' texture of the equipment skin "' + getSkin(req.params.guid).name + '"', { actor: req.login.username })
	res.json(skinsView())
})

adminApi.delete('/skins/:guid/textures/:slot', need('skins'), (req, res) => {
	if (!deleteSkinTexture(req.params.guid, req.params.slot)) return fail(res, 404, 'That skin has no such texture.')
	res.json(skinsView())
})

adminApi.get('/skins/:guid/textures/:slot', need('skins'), (req, res) => sendSkinTexture(res, req.params.guid, req.params.slot))

// One model of a skin: a Wavefront OBJ for one part of its tool (?lods=1: for that part's other detail levels too).
adminApi.post('/skins/:guid/models/:part', need('skins'), (req, res) => {
	const error = saveSkinModel(req.params.guid, req.params.part, req.body, { allLods: req.query.lods === '1', fit: req.query.fit === '1' })
	if (error) return fail(res, error === 'No such skin.' ? 404 : 400, error)
	audit('admin', 'set the model of ' + req.params.part + ' on the equipment skin "' + getSkin(req.params.guid).name + '"', { actor: req.login.username })
	res.json(skinsView())
})

adminApi.delete('/skins/:guid/models/:part', need('skins'), (req, res) => {
	if (!deleteSkinModel(req.params.guid, req.params.part)) return fail(res, 404, 'That skin has no model for that part.')
	res.json(skinsView())
})

adminApi.get('/skins/:guid/models/:part', need('skins'), (req, res) => sendSkinModel(res, req.params.guid, req.params.part))

// ---- a skin's scene: its own extra models, and the tool's own attachment sets ----

// A new attachment: a Wavefront OBJ (?name= what to call it).
adminApi.post('/skins/:guid/attachments', need('skins'), (req, res) => {
	const made = addSkinAttachment(req.params.guid, req.body, req.query.name)
	if (made.error) return fail(res, made.error === 'No such skin.' ? 404 : 400, made.error)
	audit('admin', 'added an attachment to the equipment skin "' + getSkin(req.params.guid).name + '"', { actor: req.login.username })
	res.json({ ...skinsView(), made: made.id })
})

// The whole scene saved at once: { attachments: [{ id, name, position, rotation, scale, look, color, visible }], objects: { name: 'on'|'off'|'' } }
adminApi.patch('/skins/:guid/scene', need('skins'), (req, res) => {
	const body = req.body ?? {}
	const error = (body.attachments !== undefined ? updateSkinAttachments(req.params.guid, body.attachments) : null) ?? (body.objects !== undefined ? setSkinObjects(req.params.guid, body.objects) : null)
	if (error) return fail(res, error === 'No such skin.' ? 404 : 400, error)
	if (!getSkin(req.params.guid)) return fail(res, 404, 'No such skin.')
	res.json(skinsView())
})

adminApi.post('/skins/:guid/attachments/:id/duplicate', need('skins'), (req, res) => {
	const made = duplicateSkinAttachment(req.params.guid, req.params.id)
	if (made.error) return fail(res, 400, made.error)
	res.json({ ...skinsView(), made: made.id })
})

adminApi.delete('/skins/:guid/attachments/:id', need('skins'), (req, res) => {
	const was = getSkin(req.params.guid)?.attachments.find((a) => a.id === req.params.id)
	if (!deleteSkinAttachment(req.params.guid, req.params.id)) return fail(res, 404, 'That skin has no such attachment.')
	// (said in the audit log: a model that is gone from a skin with nothing to say why is hard to explain afterwards)
	audit('admin', 'removed the model "' + (was?.name ?? req.params.id) + '" from the equipment skin "' + (getSkin(req.params.guid)?.name ?? req.params.guid) + '"', { actor: req.login.username })
	res.json(skinsView())
})

adminApi.post('/skins/:guid/attachments/:id/texture', need('skins'), (req, res) => {
	const error = saveSkinAttachmentTexture(req.params.guid, req.params.id, req.body)
	if (error) return fail(res, error === 'No such skin.' ? 404 : 400, error)
	res.json(skinsView())
})

adminApi.get('/skins/:guid/attachments/:id/:kind', need('skins'), (req, res) => sendSkinAttachmentFile(res, req.params.guid, req.params.id, req.params.kind))

// One of the game's own tool models, to edit or to preview (there once tools/kb/export_skin_bases.py has been run on this PC).
adminApi.get('/skins/game-models/:file', need('skins'), (req, res) => {
	const file = String(req.params.file)
	const path = join(SKIN_MODEL_DIR, file)
	if (!/^[\w.-]+\.obj$/.test(file) || !existsSync(path)) return fail(res, 404, "That model hasn't been exported on the server's PC.")
	res.type('text/plain').sendFile(path)
})

// A built-in skin's own texture, to paint over (only there once the export tool has been run on this PC).
// (:guid is a built-in skin's guid, or a tool's own folder, "tool-MakerPen", for the default item)
adminApi.get('/skins/templates/:guid/:slot', need('skins'), (req, res) => {
	const key = String(req.params.guid)
	if (!/^[\w-]+$/.test(key) || !(req.params.slot in SKIN_SLOTS)) return fail(res, 404, 'No such template.')
	const path = join(TEMPLATE_DIR, key, req.params.slot + '.png')
	if (!existsSync(path)) return fail(res, 404, "Those textures haven't been exported on the server's PC.")
	res.sendFile(path)
})

// ---- custom clothing looks (src/looks.js): the recolour builder and the custom clothing builder ----

const looksView = () => ({ looks: listLooks(), slots: LOOK_SLOTS, colours: LOOK_COLOURS })

// Custom cheer badges (src/badges.js): the Badges tab. A picture arrives as the raw PNG with the name and who may wear it
// in the query (?name=...&everyone=1).
const badgesView = () => ({ roles: BADGE_ROLES, bases: badgeBases(), badges: listBadges().map((b) => ({ ...b, granted: b.granted.map((id) => ({ id, username: getAccount(id)?.username ?? '?' })) })) })
adminApi.get('/badges/bases/:name', need('skins'), (req, res) => {
	const png = badgeBase(String(req.params.name))
	if (!png) return fail(res, 404, 'No such base badge.')
	res.setHeader('Content-Type', 'image/png')
	res.send(png)
})
adminApi.get('/badges', need('skins'), (_req, res) => res.json(badgesView()))
adminApi.post('/badges', need('skins'), (req, res) => {
	const made = createBadge({ name: req.query.name, png: req.body, everyone: req.query.everyone === '1', roles: String(req.query.roles ?? '').split(',').filter(Boolean), colored: req.query.colored !== '0' })
	if (made.error) return fail(res, 400, made.error)
	audit('admin', 'made the cheer badge "' + made.badge.name + '" (number ' + made.badge.category + ')', { actor: req.login.username })
	res.json({ ...badgesView(), made: made.badge.category })
})
adminApi.patch('/badges/:category(\\d+)', need('skins'), (req, res) => {
	const done = updateBadge(Number(req.params.category), { name: req.body?.name, everyone: req.body?.everyone, roles: req.body?.roles, colored: req.body?.colored })
	if (done.error) return fail(res, done.error === 'No such badge.' ? 404 : 400, done.error)
	audit('admin', 'changed the cheer badge "' + done.badge.name + '"', { actor: req.login.username })
	res.json(badgesView())
})
adminApi.post('/badges/:category(\\d+)/picture', need('skins'), (req, res) => {
	const done = setBadgePicture(Number(req.params.category), req.body)
	if (done.error) return fail(res, done.error === 'No such badge.' ? 404 : 400, done.error)
	audit('admin', 'changed the picture of the cheer badge "' + done.badge.name + '"', { actor: req.login.username })
	res.json(badgesView())
})
adminApi.post('/badges/:category(\\d+)/grant', need('skins'), (req, res) => {
	const who = Number.isSafeInteger(req.body?.accountId) ? getAccount(req.body.accountId) : typeof req.body?.username === 'string' ? getAccountByUsername(req.body.username.replace(/^@/, '').trim()) : null
	if (!who) return fail(res, 404, 'No player with that username.')
	const done = grantBadge(Number(req.params.category), who.id, req.body?.granted !== false)
	if (done.error) return fail(res, 404, done.error)
	audit('admin', (req.body?.granted !== false ? 'gave' : 'took') + ' the cheer badge "' + done.badge.name + '" ' + (req.body?.granted !== false ? 'to' : 'from') + ' @' + who.username, { actor: req.login.username })
	res.json(badgesView())
})
adminApi.delete('/badges/:category(\\d+)', need('skins'), (req, res) => {
	const done = deleteBadge(Number(req.params.category))
	if (done.error) return fail(res, 404, done.error)
	audit('admin', 'deleted the cheer badge number ' + req.params.category, { actor: req.login.username })
	res.json(badgesView())
})

adminApi.get('/looks', need('skins'), (_req, res) => res.json(looksView()))

// What a look can start from: the game's own looks by name (?q=), or every look ("swatch") of one item (?item=).
adminApi.get('/looks/bases', need('skins'), (req, res) => res.json({ bases: searchLookBases({ text: req.query.q, item: String(req.query.item ?? '') }) }))

// One of the game's own masks or logos, to preview and paint over (there once the export tool has been run on this PC).
adminApi.get('/looks/templates/:name', need('skins'), (req, res) => {
	const name = String(req.params.name)
	const path = join(LOOK_TEMPLATE_DIR, name + '.png')
	if (!/^[\w .()&+,'-]+$/.test(name) || !existsSync(path)) return fail(res, 404, "That texture hasn't been exported on the server's PC.")
	res.sendFile(path)
})

// An item's own model, for the 3D preview (there once tools/kb/export_look_meshes.py has been run on this PC).
adminApi.get('/looks/models/:item', need('skins'), (req, res) => {
	const path = join(LOOK_TEMPLATE_DIR, 'meshes', String(req.params.item).replace(/[^\w-]/g, '_') + '.obj')
	if (!existsSync(path)) return fail(res, 404, "That item's model hasn't been exported on the server's PC.")
	res.type('text/plain').sendFile(path)
})

// Its second UV set (where a logo sits), one "u v" line per point of the model.
adminApi.get('/looks/models/:item/uv1', need('skins'), (req, res) => {
	const path = join(LOOK_TEMPLATE_DIR, 'meshes', String(req.params.item).replace(/[^\w-]/g, '_') + '.uv1')
	if (!existsSync(path)) return fail(res, 404, 'That model has no second UV set.')
	res.type('text/plain').sendFile(path)
})

adminApi.post('/looks', need('skins'), (req, res) => {
	const body = req.body ?? {}
	const made = createLook({ name: body.name, kind: body.kind, baseDesc: body.baseDesc, colors: body.colors, createdBy: req.login.username })
	if (made.error) return fail(res, 400, made.error)
	audit('admin', 'made the clothing look "' + made.look.name + '" (' + made.look.kind + ') from ' + (made.look.base?.name ?? made.look.baseDesc), { actor: req.login.username })
	res.json({ ...looksView(), made: made.look.guid })
})

adminApi.patch('/looks/:guid', need('skins'), (req, res) => {
	const body = req.body ?? {}
	const changed = updateLook(req.params.guid, { name: body.name, colors: body.colors, decal: body.decal, glow: body.glow, rarity: body.rarity, enabled: body.enabled })
	if (changed.error) return fail(res, changed.error === 'No such look.' ? 404 : 400, changed.error)
	audit('admin', 'changed the clothing look "' + changed.look.name + '"', { actor: req.login.username })
	res.json(looksView())
})

adminApi.delete('/looks/:guid', need('skins'), (req, res) => {
	const look = getLook(req.params.guid)
	if (!look || !deleteLook(req.params.guid)) return fail(res, 404, 'No such look.')
	audit('admin', 'deleted the clothing look "' + look.name + '"', { actor: req.login.username })
	res.json(looksView())
})

// One texture of a custom look: raw PNG or JPEG bytes.
adminApi.post('/looks/:guid/textures/:slot', need('skins'), (req, res) => {
	const error = saveLookTexture(req.params.guid, req.params.slot, req.body)
	if (error) return fail(res, error === 'No such look.' ? 404 : 400, error)
	audit('admin', 'set the ' + req.params.slot + ' texture of the clothing look "' + getLook(req.params.guid).name + '"', { actor: req.login.username })
	res.json(looksView())
})

adminApi.delete('/looks/:guid/textures/:slot', need('skins'), (req, res) => {
	if (!deleteLookTexture(req.params.guid, req.params.slot)) return fail(res, 404, 'That look has no such texture.')
	res.json(looksView())
})

adminApi.get('/looks/:guid/textures/:slot', need('skins'), (req, res) => sendLookTexture(res, req.params.guid, req.params.slot))

// ---- custom gift box types (src/giftboxes.js) ----

const giftBoxesView = () => ({
	boxes: listGiftBoxes(), shapes: GIFTBOX_SHAPES,
	// the game's own wraps, to paint over (there once they have been exported on this PC)
	templates: existsSync(GIFTBOX_TEMPLATE_DIR) ? readdirSync(GIFTBOX_TEMPLATE_DIR).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).sort() : [],
})

adminApi.get('/giftboxes', need('skins'), (_req, res) => res.json(giftBoxesView()))

adminApi.get('/giftboxes/templates/:name', need('skins'), (req, res) => {
	const name = String(req.params.name)
	const path = join(GIFTBOX_TEMPLATE_DIR, name + '.png')
	if (!/^[\w.-]+$/.test(name) || !existsSync(path)) return fail(res, 404, 'No such template.')
	res.sendFile(path)
})

adminApi.post('/giftboxes', need('skins'), (req, res) => {
	const body = req.body ?? {}
	const made = createGiftBox({ name: body.name, label: body.label, shape: body.shape, createdBy: req.login.username })
	if (made.error) return fail(res, 400, made.error)
	audit('admin', 'made the gift box type "' + made.box.name + '" (number ' + made.box.context + ')', { actor: req.login.username })
	res.json({ ...giftBoxesView(), made: made.box.context })
})

adminApi.patch('/giftboxes/:context', need('skins'), (req, res) => {
	const body = req.body ?? {}
	const changed = updateGiftBox(req.params.context, { name: body.name, label: body.label, shape: body.shape, enabled: body.enabled })
	if (changed.error) return fail(res, changed.error === 'No such gift box.' ? 404 : 400, changed.error)
	audit('admin', 'changed the gift box type "' + changed.box.name + '"', { actor: req.login.username })
	res.json(giftBoxesView())
})

adminApi.delete('/giftboxes/:context', need('skins'), (req, res) => {
	const box = getGiftBox(req.params.context)
	if (!box || !deleteGiftBox(req.params.context)) return fail(res, 404, 'No such gift box.')
	audit('admin', 'deleted the gift box type "' + box.name + '"', { actor: req.login.username })
	res.json(giftBoxesView())
})

// A box's wrap: raw PNG or JPEG bytes.
adminApi.post('/giftboxes/:context/wrap', need('skins'), (req, res) => {
	const error = saveGiftBoxWrap(req.params.context, req.body)
	if (error) return fail(res, error === 'No such gift box.' ? 404 : 400, error)
	audit('admin', 'set the wrap of the gift box type "' + getGiftBox(req.params.context).name + '"', { actor: req.login.username })
	res.json(giftBoxesView())
})

adminApi.delete('/giftboxes/:context/wrap', need('skins'), (req, res) => {
	if (!deleteGiftBoxWrap(req.params.context)) return fail(res, 404, 'That box has no wrap of its own.')
	res.json(giftBoxesView())
})

adminApi.get('/giftboxes/:context/wrap', need('skins'), (req, res) => sendGiftBoxWrap(res, req.params.context))

// ---- the launcher's update feed (src/launcher.js): what every player's launcher installs ----
// Owners and co-owners only: whatever is published here runs on every player's PC.

const MAX_LAUNCHER_FILE = 200 * 1024 * 1024
// Built on this PC, next to the server (lunar's Blueprint folder): [install path, where the build leaves it]
const LOCAL_BUILD = [
	['BepInEx/plugins/BlueprintPatch.dll', join(ROOT, '..', 'patch', 'bin', 'Release', 'BlueprintPatch.dll')],
	// Skate 3's simulation (chasm's engine, used with permission; never in a repo): every player gets it, each brings their own Skate 3 data
	['BepInEx/Blueprint/skate/SkateVRuntime.dll', join(ROOT, '..', 'game', 'BepInEx', 'Blueprint', 'skate', 'SkateVRuntime.dll')],
	[LAUNCHER_FILE, join(ROOT, '..', 'launcher', 'blueprint-launcher', 'dist', 'BlueprintLauncher.exe')],
]

function launcherView() {
	const m = launcherManifest()
	return {
		version: m.version, notes: m.notes, updatedAt: m.updatedAt, steam: m.steam, tools: m.tools,
		files: Object.entries(m.files).map(([path, f]) => ({ path, ...f })).sort((a, b) => a.path.localeCompare(b.path)),
		// what "take this PC's build" would publish: which of the built files are there, and whether they differ
		local: LOCAL_BUILD.map(([path, from]) => {
			if (!existsSync(from)) return { path, found: false, same: false }
			const sha256 = createHash('sha256').update(readFileSync(from)).digest('hex')
			return { path, found: true, same: m.files[path]?.sha256 === sha256 }
		}),
	}
}

adminApi.get('/launcher', need('launcher'), (_req, res) => res.json(launcherView()))

adminApi.patch('/launcher', need('launcher'), (req, res) => {
	const body = req.body ?? {}
	const change = {}
	if (body.version !== undefined) {
		const version = String(body.version).trim()
		if (!/^[0-9A-Za-z][0-9A-Za-z.\-_ ]{0,39}$/.test(version)) return fail(res, 400, 'Give the update a version, like 1.2.0 (letters, numbers, dots and dashes).')
		change.version = version
	}
	if (body.notes !== undefined) {
		if (String(body.notes).length > 4000) return fail(res, 400, 'Those notes are over 4,000 characters.')
		change.notes = String(body.notes)
	}
	if (body.steamManifest !== undefined) {
		const id = String(body.steamManifest).trim()
		if (!/^\d{5,25}$/.test(id)) return fail(res, 400, "A Steam manifest id is a long number, like 3332492622123310277.")
		change.steam = { manifest: id }
	}
	for (const [field, key] of [['bepinexUrl', 'bepinex'], ['depotDownloaderUrl', 'depotDownloader']]) {
		if (body[field] === undefined) continue
		const url = String(body[field]).trim()
		if (!/^https:\/\/\S+\.zip$/i.test(url)) return fail(res, 400, 'That has to be an https link to a .zip file.')
		// a new link comes with the zip's SHA-256: launchers refuse to unpack anything that doesn't match
		const sha256 = String(body[field.replace(/Url$/, 'Sha256')] ?? '').trim().toLowerCase()
		if (!/^[0-9a-f]{64}$/.test(sha256)) return fail(res, 400, "A new link needs the zip's SHA-256 too (64 hex characters).")
		change.tools = { ...change.tools, [key]: url, [key + 'Sha256']: sha256 }
	}
	const before = launcherManifest().version
	setLauncherInfo(change)
	audit('admin', 'changed the launcher update' + (change.version && change.version !== before ? ' (version ' + before + ' → ' + change.version + ')' : ''), { actor: req.login.username })
	res.json(launcherView())
})

// One file, raw bytes; ?path= is where it installs inside the game folder ("@launcher" = the launcher itself).
adminApi.post('/launcher/files', need('launcher'), (req, res) => {
	const path = installPath(req.query.path)
	if (!path) return fail(res, 400, "That isn't a place inside the game folder. Use a path like BepInEx/plugins/BlueprintPatch.dll.")
	const bytes = req.body
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return fail(res, 400, 'Choose a file first.')
	if (bytes.length > MAX_LAUNCHER_FILE) return fail(res, 400, 'That file is over 200 MB.')
	if (path === LAUNCHER_FILE && bytes.subarray(0, 2).toString('latin1') !== 'MZ') return fail(res, 400, "The launcher has to be its .exe.")
	const file = publishFile(path, bytes)
	audit('admin', 'published ' + (path === LAUNCHER_FILE ? 'a new launcher' : path) + ' to the launcher (' + file.sha256.slice(0, 12) + ', ' + bytes.length + ' bytes)', { actor: req.login.username })
	res.json(launcherView())
})

adminApi.delete('/launcher/files', need('launcher'), (req, res) => {
	const path = installPath(req.query.path)
	if (!path || !unpublishFile(path)) return fail(res, 404, 'No such file in the update.')
	audit('admin', 'took ' + (path === LAUNCHER_FILE ? 'the launcher' : path) + ' out of the launcher update', { actor: req.login.username })
	res.json(launcherView())
})

// Publishes the patch, the plugins and the launcher as they were last built on this PC, in one go.
adminApi.post('/launcher/local', need('launcher'), (req, res) => {
	const published = []
	for (const [path, from] of LOCAL_BUILD) {
		if (!existsSync(from)) continue
		const bytes = readFileSync(from)
		if (launcherManifest().files[path]?.sha256 === createHash('sha256').update(bytes).digest('hex')) continue
		publishFile(path, bytes)
		published.push(path)
	}
	if (published.length) audit('admin', "published this PC's build to the launcher: " + published.join(', '), { actor: req.login.username })
	res.json({ ...launcherView(), published })
})

adminApi.get('/store', need('store'), (_req, res) => res.json({
	currencies: STORE_CURRENCIES,
	storefronts: storefrontTypes().map((type) => ({ type, name: STOREFRONT_NAMES[type] ?? `Storefront ${type}`, items: storefront(type)?.StoreItems.length ?? 0, edited: isEdited(type) })),
}))

adminApi.get('/store/:type', need('store'), (req, res) => {
	const found = storeType(req, res)
	if (!found) return
	res.json({ type: found.type, name: STOREFRONT_NAMES[found.type] ?? `Storefront ${found.type}`, edited: isEdited(found.type), items: found.sf.StoreItems.map(toStoreRow) })
})

// An item's price (in one currency; sets the subscriber price too) and whether it's featured.
adminApi.patch('/store/:type/items/:id', need('store'), (req, res) => {
	const found = storeType(req, res)
	if (!found) return
	const item = found.sf.StoreItems.find((i) => i.PurchasableItemId === Number(req.params.id))
	if (!item) return fail(res, 404, 'That storefront has no such item.')
	const body = req.body ?? {}
	if (body.price !== undefined) body.price = panelNumber(body.price)
	if (body.price !== undefined) {
		if (!validPrice(body.price)) return fail(res, 400, 'A price is from 0 to 2,147,483,647.')
		const currencyType = Number(body.currencyType ?? item.Prices[0]?.CurrencyType ?? 2)
		if (!(currencyType in STORE_CURRENCIES)) return fail(res, 400, 'No such currency.')
		const price = { CurrencyType: currencyType, Price: body.price, StorefrontSaleData: null, Type: 0 }
		item.Prices = [price]
		item.SubscriberPrices = [{ ...price }]
	}
	if (body.featured !== undefined) item.IsFeatured = body.featured === true
	if (body.set !== undefined) setItemSet(item.GiftDrop, body.set)
	saveStorefront(found.type, found.sf)
	audit('admin', `changed ${item.GiftDrop.FriendlyName || 'an item'} in storefront ${found.type}`, { actor: req.login.username })
	res.json(toStoreRow(item))
})

adminApi.delete('/store/:type/items/:id', need('store'), (req, res) => {
	const found = storeType(req, res)
	if (!found) return
	const at = found.sf.StoreItems.findIndex((i) => i.PurchasableItemId === Number(req.params.id))
	if (at < 0) return fail(res, 404, 'That storefront has no such item.')
	const [gone] = found.sf.StoreItems.splice(at, 1)
	saveStorefront(found.type, found.sf)
	audit('admin', `took ${gone.GiftDrop.FriendlyName || 'an item'} out of storefront ${found.type}`, { actor: req.login.username })
	res.json({ ok: true })
})

// Puts a catalog item up for sale: { kind: avatar|equipment|consumable, key, price, currencyType, featured }.
adminApi.post('/store/:type/items', need('store'), (req, res) => {
	const found = storeType(req, res)
	if (!found) return
	const body = req.body ?? {}
	const list = body.kind === 'equipment' ? catalog.equipment : body.kind === 'consumable' ? catalog.consumables : body.kind === 'avatar' ? catalog.avatarItems : null
	if (!list) return fail(res, 400, 'Pick what kind of item it is.')
	const entry = list.find((i) => (i.AvatarItemDesc ?? i.ModificationGuid ?? i.ConsumableItemDesc) === body.key)
	if (!entry) return fail(res, 404, 'No such item in the catalog.')
	body.price = panelNumber(body.price)
	if (!validPrice(body.price)) return fail(res, 400, 'A price is from 0 to 2,147,483,647.')
	const currencyType = Number(body.currencyType ?? 2)
	if (!(currencyType in STORE_CURRENCIES)) return fail(res, 400, 'No such currency.')
	const already = found.sf.StoreItems.find((i) => [i.GiftDrop.AvatarItemDesc, i.GiftDrop.EquipmentModificationGuid, i.GiftDrop.ConsumableItemDesc].includes(body.key))
	if (already) return fail(res, 409, 'That storefront already sells it.')
	// ids above everything any storefront uses, so a purchase finds this item and nothing else
	const id = Math.max(900000, ...storefrontTypes().flatMap((t) => storefront(t)?.StoreItems ?? []).map((i) => i.PurchasableItemId)) + 1
	const price = { CurrencyType: currencyType, Price: body.price, StorefrontSaleData: null, Type: 0 }
	const item = {
		GiftDrop: {
			AvatarItemDesc: entry.AvatarItemDesc ?? '', AvatarItemType: entry.AvatarItemType ?? 0, ConsumableItemDesc: entry.ConsumableItemDesc ?? '', Context: 0,
			Currency: 0, CurrencyType: 0, EquipmentModificationGuid: entry.ModificationGuid ?? '', EquipmentPrefabName: entry.PrefabName ?? '',
			FriendlyName: entry.FriendlyName ?? '', GiftDropId: id, IsQuery: false, ItemSetFriendlyName: '', ItemSetId: 0, Rarity: entry.Rarity ?? 0,
			SubscribersOnly: false, Tooltip: entry.Tooltip ?? '', Unique: false,
		},
		IsFeatured: body.featured === true, Prices: [price], PurchasableItemId: id, SubscriberPrices: [{ ...price }], Type: 0,
	}
	if (body.set) setItemSet(item.GiftDrop, body.set)
	found.sf.StoreItems.unshift(item)
	saveStorefront(found.type, found.sf)
	audit('admin', `put ${item.GiftDrop.FriendlyName || 'an item'} up for sale in storefront ${found.type}`, { actor: req.login.username })
	res.json(toStoreRow(item))
})

adminApi.post('/store/:type/reset', need('store'), (req, res) => {
	const type = Number(req.params.type)
	if (!storefrontTypes().includes(type)) return fail(res, 404, 'No such storefront.')
	resetStorefront(type)
	audit('admin', `reset storefront ${type} to the original`, { actor: req.login.username })
	res.json({ ok: true, edited: isEdited(type) })
})

// ---- gifts: an item (or tokens) in a gift box, opened in game like any other ----

// ---- Items: the whole items database, to look through and take things out of ----
adminApi.get('/items', need('skins'), (req, res) => {
	const kind = ITEM_KINDS.includes(req.query.kind) ? req.query.kind : 'avatar'
	const offset = Math.max(0, Number(req.query.offset) || 0)
	res.json({ kind, offset, ...listItems(kind, req.query.q, offset, 60), removed: removedItems(), counts: Object.fromEntries(ITEM_KINDS.map((k) => [k, listItems(k, '', 0, 0).total])) })
})
adminApi.delete('/items/:kind/:key', need('skins'), (req, res) => {
	const done = removeItem(req.params.kind, req.params.key, req.login.username)
	if (done.error) return fail(res, 400, done.error)
	audit('admin', `took the item "${done.item.FriendlyName || req.params.key}" (${req.params.kind}) out of the game`, { actor: req.login.username })
	res.json({ ok: true })
})
adminApi.post('/items/:kind/:key/restore', need('skins'), (req, res) => {
	const done = restoreItem(req.params.kind, req.params.key)
	if (done.error) return fail(res, 400, done.error)
	audit('admin', `put the item "${done.item.FriendlyName || req.params.key}" (${req.params.kind}) back in the game`, { actor: req.login.username })
	res.json({ ok: true })
})

adminApi.get('/catalog', need('gifts'), (req, res) => {
	const kind = ['avatar', 'equipment', 'consumable'].includes(req.query.kind) ? req.query.kind : 'avatar'
	res.json(searchCatalog(kind, req.query.q, 60).map((i) => ({
		kind, key: i.AvatarItemDesc ?? i.ModificationGuid ?? i.ConsumableItemDesc, name: i.FriendlyName || '(unnamed)', rarity: i.Rarity,
	})))
})

function giftHandler(req, res) {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	const body = req.body ?? {}
	const message = typeof body.message === 'string' && body.message.trim() ? body.message.trim().slice(0, 150) : 'A gift for you <3'
	let drop
	let what
	if (body.kind === 'tokens') {
		const amount = panelNumber(body.amount)
		if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_INT) return fail(res, 400, 'Tokens have to be from 1 to 2,147,483,647.')
		drop = { Currency: amount, CurrencyType: 2, Rarity: 0, Context: 0 }
		what = amount + ' tokens'
	} else if (body.kind === 'xp') {
		// XP in a gift box: added at once (levelling up as far as it reaches), and the box shows how much
		const amount = panelNumber(body.amount)
		if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_INT) return fail(res, 400, 'XP has to be from 1 to 2,147,483,647.')
		drop = { Xp: amount, Rarity: 0, Context: 0 }
		what = amount + ' XP'
	} else {
		const list = body.kind === 'equipment' ? catalog.equipment : body.kind === 'consumable' ? catalog.consumables : catalog.avatarItems
		const item = list.find((i) => (i.AvatarItemDesc ?? i.ModificationGuid ?? i.ConsumableItemDesc) === body.key)
		if (!item) return fail(res, 400, 'Pick an item from the list first.')
		drop = {
			AvatarItemDesc: item.AvatarItemDesc ?? '', AvatarItemType: item.AvatarItemType ?? 0, EquipmentPrefabName: item.PrefabName ?? '',
			EquipmentModificationGuid: item.ModificationGuid ?? '', ConsumableItemDesc: item.ConsumableItemDesc ?? '',
			FriendlyName: item.FriendlyName, Tooltip: item.Tooltip, Rarity: item.Rarity ?? 0, Context: 0,
		}
		what = item.FriendlyName || 'an item'
		if (receiverOwns(account.id, drop)) {
			return fail(res, 409, `${account.username} already has ${what}${accountData(account).devLocker === true ? ' (they have the dev locker, which gives them everything)' : ''}.`)
		}
	}
	const count = Math.min(Math.max(Number(body.count) || 1, 1), 999)
	// The box the game draws. A plain context-0 box can show "cannot display", so a store gift box by default.
	const giftContext = Number.isInteger(body.giftContext) && body.giftContext >= 0 ? body.giftContext : 500
	// Who the box says it's from: Coach unless the panel names someone (an id, a username, or the picker's "Name (@user) #id").
	let from = COACH_ID
	const fromText = String(body.from ?? '').trim()
	if (fromText) {
		const tagged = /#(\d+)\s*$/.exec(fromText)?.[1] ?? (/^\d+$/.test(fromText) ? fromText : null)
		const sender = tagged ? getAccount(Number(tagged)) : getAccountByUsername(fromText.replace(/^@/, ''))
		if (!sender) return fail(res, 400, `Nobody called "${fromText}". Use their username, their account id, or pick them from the list.`)
		from = sender.id
	}
	const granted = grantGiftDrop(account.id, drop, message, { copies: count, giftContext, fromPlayerId: from })
	if (body.kind === 'tokens') credit(account.id, drop.Currency)
	pushGift(account.id, granted.id, granted.content)
	let levels = []
	if (body.kind === 'xp') levels = addXp(account.id, drop.Xp).levelsReached
	audit('admin', `gifted ${account.username} ${what}${count > 1 && body.kind === 'consumable' ? ' x' + count : ''}${from !== COACH_ID ? ' from ' + getAccount(from).username : ''}${giftContext !== 500 ? ' (gift box ' + (listGiftBoxes().find((b) => b.context === giftContext)?.name ?? giftContext) + ')' : ''}`, { actor: req.login.username, accountId: account.id })
	res.json({ ok: true, giftId: granted.id, ...(body.kind === 'xp' ? { level: getAccount(account.id).level, levelsReached: levels } : {}) })
}
adminApi.post('/players/:id/gift', need('gifts'), giftHandler)

// The same gift to many: everyone, or everyone in the game now.
adminApi.post('/gift/mass', need('gifts'), (req, res) => {
	const online = new Set(connectedAccountIds())
	const ids = listAccounts().filter((a) => a.id !== COACH_ID && !stressAccounts.has(a.id) && (req.body?.to !== 'online' || online.has(a.id))).map((a) => a.id)
	let sent = 0
	let skipped = 0
	let error = null
	for (const id of ids) {
		let code = 200
		let out = null
		giftHandler({ params: { id }, body: req.body, login: req.login }, { status(c) { code = c; return this }, json(v) { out = v } })
		if (code === 200) sent++
		else if (code === 409) skipped++ // they already have it
		else { error = out?.error; break }
	}
	if (error) return fail(res, 400, error)
	res.json({ sent, skipped })
})

// ---- testing: made-up players the panel acts for, to try friends, blocking and the like from a real game ----

const testOnline = new Set() // test players shown as online; their presence is kept fresh below
setInterval(() => { for (const id of testOnline) touchPresence(id) }, 30_000).unref()

const isTestPlayer = (account) => !!account && accountData(account).testPlayer === true
const testPlayers = () => listAccounts().filter(isTestPlayer)
const isTestTarget = (account) => !!account && !isTestPlayer(account) && account.id !== COACH_ID && !stressAccounts.has(account.id) && !!presenceOf(account.id)

adminApi.get('/testing', need('playerAdmin'), (_req, res) => {
	res.json({
		players: testPlayers().map((a) => ({ account: a.id, username: a.username, online: testOnline.has(a.id), relationships: relationshipsOf(a.id) })),
		// only players in the game right now can be acted on
		realPlayers: listAccounts().filter(isTestTarget).map((a) => ({ account: a.id, username: a.username })),
		// names for the relationships listed above, online or not
		names: Object.fromEntries(listAccounts().map((a) => [a.id, a.username])),
	})
})

adminApi.post('/testing/players', need('playerAdmin'), (req, res) => {
	const count = Math.min(Math.max(Number(req.body?.count) || 1, 1), 10)
	const made = []
	for (let i = 0; i < count; i++) {
		let n = 1
		while (db.prepare('SELECT 1 FROM accounts WHERE username = ?').get('Test_' + n)) n++
		const account = createAccount({ username: 'Test_' + n, displayName: 'Test ' + n, steamId: null, role: 'Player' })
		mergeAccountData(account.id, { testPlayer: true })
		made.push(account.username)
	}
	audit('admin', 'made test players ' + made.join(', '), { actor: req.login.username })
	res.json({ made })
})

const TEST_ACTIONS = {
	'friend-request': (me, other) => sendFriendRequest(me, other),
	accept: (me, other) => acceptFriendRequest(me, other),
	unfriend: (me, other) => removeFriend(me, other),
	block: (me, other) => setRelationshipFlag(me, other, 'ignored', true),
	unblock: (me, other) => setRelationshipFlag(me, other, 'ignored', false),
	mute: (me, other) => setRelationshipFlag(me, other, 'muted', true),
	unmute: (me, other) => setRelationshipFlag(me, other, 'muted', false),
	// A chat message, in the Messages app, like a real player's (not a Coach-style popup).
	message: (me, other, text) => sendDirectChat(me, other, text || 'Hi from a test player'),
	join: (me, other) => joinPlayerInstance(me, other),
	'accept-invite': (me, other) => acceptLatestInvite(me, other),
	'accept-role': (me) => acceptRoleInvites(me),
	// a real cheer: credit spent, counted, and played on their screen. Text names the kind (default helpful).
	cheer: (me, other, text) => {
		const why = giveCheer(me, other, cheerCategoryOf(text || 'helpful'))
		return why ? { error: why } : null
	},
	report: (me, other, text) => fileReport(me, { reportedId: other, category: 103, details: text || 'Reported by a test player', roomId: presenceOf(other)?.roomInstance?.roomId ?? null }),
	introduce: (me, other, text) => sendPlayerMessage(me, other, 130, text),
	gift: (me, other) => {
		const item = catalog.avatarItems[Math.floor(Math.random() * catalog.avatarItems.length)]
		const granted = grantGiftDrop(other, { ...item, Context: 0 }, 'From a test player', { fromPlayerId: me })
		pushGift(other, granted.id, granted.content)
	},
}

adminApi.post('/testing/players/:id/act', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!isTestPlayer(account)) return fail(res, 404, 'No such test player.')
	const action = String(req.body?.action ?? '')
	if (action === 'online' || action === 'offline') {
		if (action === 'online') { testOnline.add(account.id); touchPresence(account.id) } else { testOnline.delete(account.id); clearPresence(account.id) }
		return res.json({ ok: true })
	}
	const fn = TEST_ACTIONS[action]
	if (!fn) return fail(res, 400, 'Unknown action.')
	const other = getAccount(Number(req.body?.target))
	if (!other || other.id === account.id) return fail(res, 400, 'Pick a player for the test player to act on.')
	if (!isTestTarget(other)) return fail(res, 400, other.username + " isn't online. Test players only act on players in the game right now.")
	// Joining someone puts the test player online (it has to be, to be in a room).
	if (['join', 'accept-invite'].includes(action)) { testOnline.add(account.id); touchPresence(account.id) }
	const result = fn(account.id, other.id, String(req.body?.text ?? '').slice(0, 500))
	if (result?.error) return fail(res, 400, result.error)
	res.json({ ok: true, ...(typeof result?.accepted === 'number' ? { accepted: result.accepted } : {}) })
})

adminApi.delete('/testing/players/:id', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!isTestPlayer(account)) return fail(res, 404, 'No such test player.')
	testOnline.delete(account.id)
	clearPresence(account.id)
	db.prepare('DELETE FROM relationships WHERE owner_id = ? OR other_id = ?').run(account.id, account.id)
	db.prepare('DELETE FROM messages WHERE from_player_id = ? OR to_player_id = ?').run(account.id, account.id)
	deleteAccount(account.id)
	audit('admin', 'removed test player ' + account.username, { actor: req.login.username })
	res.json({ ok: true })
})


// ---- BlueNet: every photo players take, newest first ----

// Share-camera photos by default; ?all=1 adds outfit, room, profile and invention pictures. ?player= one
// player's, ?before= the id to page back from.
adminApi.get('/bluenet', need('bluenet'), (req, res) => {
	const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 200)
	const where = []
	const args = []
	if (req.query.all !== '1') where.push('i.type = 1')
	if (Number(req.query.player) > 0) { where.push('i.player_id = ?'); args.push(Number(req.query.player)) }
	if (Number(req.query.before) > 0) { where.push('i.id < ?'); args.push(Number(req.query.before)) }
	const rows = db.prepare(`SELECT i.*, a.username, a.display_name, a.profile_image, r.name AS room_name FROM images i
		LEFT JOIN accounts a ON a.id = i.player_id LEFT JOIN rooms r ON r.id = i.room_id
		${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.id DESC LIMIT ?`).all(...args, limit + 1)
	const tagged = new Set(rows.flatMap((r) => JSON.parse(r.tagged_player_ids || '[]')))
	const names = new Map(tagged.size ? db.prepare(`SELECT id, display_name FROM accounts WHERE id IN (${[...tagged].map(() => '?').join(',')})`).all(...tagged).map((a) => [a.id, a.display_name]) : [])
	res.json({
		photos: rows.slice(0, limit).map((r) => ({
			id: r.id, name: r.name, type: r.type, private: r.accessibility === 0, description: r.description ?? '', cheers: r.cheer_count, createdAt: r.created_at,
			player: { id: r.player_id, username: r.username ?? null, displayName: r.display_name ?? null, profileImage: r.profile_image ?? 'DefaultProfileImage.jpg' },
			room: r.room_id ? { id: r.room_id, name: r.room_name ?? null } : null,
			tagged: JSON.parse(r.tagged_player_ids || '[]').map((id) => ({ id, displayName: names.get(id) ?? null })),
		})),
		more: rows.length > limit,
		total: db.prepare('SELECT COUNT(*) AS n FROM images WHERE type = 1').get().n,
	})
})

// ---- the loading screen's tips ----

adminApi.get('/tips', need('content'), (_req, res) => res.json({ tips: tipSettings(), images: builtInImages() }))
adminApi.put('/tips', need('content'), (req, res) => {
	const saved = saveTips(req.body?.tips)
	if (saved.error) return fail(res, 400, saved.error)
	audit('admin', 'changed the loading screen tips', { actor: req.login.username })
	res.json({ tips: saved.tips, images: builtInImages() })
})
adminApi.post('/tips/reset', need('content'), (req, res) => {
	const reset = resetTips()
	audit('admin', 'put the default loading screen tips back', { actor: req.login.username })
	res.json({ ...reset, images: builtInImages() })
})
adminApi.post('/tips/image', need('content'), (req, res) => {
	if (Buffer.isBuffer(req.body) && req.body.length > 20 * 1024 * 1024) return fail(res, 400, 'That image is over 20 MB.')
	const stored = storeTipImage(req.body)
	if (stored.error) return fail(res, 400, stored.error)
	res.json(stored)
})

// ---- the weekly challenge ----

adminApi.get('/challenge', need('content'), (_req, res) => res.json(challengeOverview()))
adminApi.put('/challenge', need('content'), (req, res) => {
	const body = req.body ?? {}
	const result = saveChallengeSettings({
		reward: body.reward === null ? null : body.reward ? { kind: String(body.reward.kind), key: String(body.reward.key) } : undefined,
		required: body.required,
		challenges: body.challenges === null ? null : Array.isArray(body.challenges) ? body.challenges : undefined,
	})
	if (result.error) return fail(res, 400, result.error)
	const view = challengeOverview()
	audit('admin', 'changed the weekly challenge: ' + (view.chosen ? view.week.challenges.map((c) => c.description).join('; ') : 'random challenges') + '; reward ' + (view.reward?.random ? 'a random skin each week' : view.reward?.name) + ' for ' + view.required, { actor: req.login.username })
	res.json(view)
})

// ---- cases: reports from the game ----

adminApi.get('/cases', need('cases'), (req, res) => {
	const playerId = req.query.player ? Number(req.query.player) : null
	res.json({ cases: listCases({ status: req.query.status === 'closed' ? 'closed' : 'open', playerId: Number.isSafeInteger(playerId) ? playerId : null }), open: openCaseCount(), counts: caseCounts() })
})

adminApi.get('/cases/:id', need('cases'), (req, res) => {
	const found = getCase(Number(req.params.id))
	return found ? res.json(found) : fail(res, 404, 'No such case.')
})

adminApi.post('/cases/:id', need('cases'), (req, res) => {
	const body = req.body ?? {}
	const action = String(body.action ?? '')
	const result = actOnCase(Number(req.params.id), { action, reason: body.reason, notes: body.notes, hours: body.hours, length: body.length, closeOthers: body.closeOthers === true }, req.login.username)
	if (result.error) return fail(res, 400, result.error)
	if (action !== 'note') {
		audit('admin', `${action === 'reopen' ? 'reopened' : 'closed'} case ${req.params.id}` + (action === 'reopen' ? '' : ` (${result.case.outcome})`) + (result.closed.length > 1 ? ` and ${result.closed.length - 1} more` : ''),
			{ actor: req.login.username, accountId: result.case.reported?.id ?? null })
	}
	res.json(result)
})

// ---- the dorm's community board ----

adminApi.get('/board', need('content'), (_req, res) => res.json(boardSettings()))

adminApi.put('/board', need('content'), (req, res) => {
	const before = boardSettings()
	const saved = saveBoard(req.body ?? {})
	if (saved.error) return fail(res, 400, saved.error)
	// Files the board no longer shows are deleted, unless they're also uploads still waiting to be used.
	const used = new Set([...saved.images.map((i) => i.imageName), ...saved.videos.flatMap((v) => [v.blobName, v.thumbnail])])
	dropBoardMedia([...before.images.map((i) => i.imageName), ...before.videos.flatMap((v) => [v.blobName, v.thumbnail])].filter((n) => n && !used.has(n)))
	audit('admin', 'changed the community board', { actor: req.login.username })
	res.json(saved)
})

// { url }: a YouTube video downloaded for the board. Answers what to add to its videos (save to put it up).
adminApi.post('/board/youtube', need('content'), async (req, res) => {
	const got = await importYouTube(req.body?.url)
	if (got.error) return fail(res, 400, got.error)
	audit('admin', 'downloaded a YouTube video for the board: ' + got.sourceUrl, { actor: req.login.username })
	res.json(got)
})

// A photo or video for the board, as raw bytes with its own content type. Answers the name to put in
// the board's images or videos; it shows once the board is saved with it.
const MAX_BOARD_MEDIA = 200 * 1024 * 1024
adminApi.post('/board/media', need('content'), (req, res) => {
	if (Buffer.isBuffer(req.body) && req.body.length > MAX_BOARD_MEDIA) return fail(res, 400, 'That file is over 200 MB.')
	const stored = storeBoardMedia(req.body, req.headers['content-type'] ?? '')
	if (stored.error) return fail(res, 400, stored.error)
	res.json(stored)
})

/** A test player says yes to every room role it's been invited to (co-owner, moderator, host). */
function acceptRoleInvites(accountId) {
	const rooms = db.prepare('SELECT id FROM rooms WHERE data LIKE ?').all('%"InvitedRole"%').map((r) => getRoomById(r.id))
	let accepted = 0
	for (const room of rooms) {
		const entry = (room?.Roles ?? []).find((r) => r.AccountId === accountId && r.InvitedRole)
		if (entry && answerRoomRoleInvite(room.RoomId, accountId, entry.InvitedRole)) accepted++
	}
	return accepted ? { accepted } : { error: 'No room role invites to accept.' }
}

// ---- what a player has made and done ----

adminApi.get('/players/:id/stats', need('players'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	res.json(playerStats(account.id))
})

// ---- bans with a reason and a length ----

// { reason, hours }: hours 0 or missing bans for good. Signs them out of the game at once.
adminApi.post('/players/:id/ban', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	if (account.id === COACH_ID) return fail(res, 400, "The built-in account can't be banned.")
	// { length: "30m" | "7d" | "permanent" }; the older { hours } (0 = for good) still works.
	let ms
	if (req.body?.length !== undefined) {
		const parsed = banLength(req.body.length)
		if (parsed.error) return fail(res, 400, parsed.error)
		ms = parsed.ms
	} else {
		const hours = Number(req.body?.hours ?? 0)
		if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 365 * 10) return fail(res, 400, 'The ban length has to be a number of hours (0 for permanent).')
		ms = hours * 3_600_000
	}
	banPlayer(account.id, { reason: String(req.body?.reason ?? ''), ms })
	const after = getAccount(account.id)
	audit('admin', `banned ${account.username} ${after.banned_until ? 'until ' + after.banned_until : 'permanently'}` + (after.ban_reason ? ` (${after.ban_reason})` : ''),
		{ actor: req.login.username, accountId: account.id })
	res.json({ ok: true, bannedUntil: after.banned_until ?? null, banReason: after.ban_reason ?? '' })
})

adminApi.delete('/players/:id/ban', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account) return fail(res, 404, 'No such player.')
	if (account.banned) {
		updateAccount(account.id, { banned: false })
		audit('admin', 'unbanned ' + account.username, { actor: req.login.username, accountId: account.id })
	}
	res.json({ ok: true })
})

// ---- passwords and IP bans ----

// A new game password made up for the player, shown once so it can be handed over. Their old one stops working.
adminApi.post('/players/:id/password/reset', need('playerAdmin'), (req, res) => {
	const account = getAccount(Number(req.params.id))
	if (!account || account.id === COACH_ID) return fail(res, 404, 'No such player.')
	const words = randomBytes(9).toString('base64url').replace(/[-_]/g, 'x')
	const password = 'bp-' + words.slice(0, 4) + '-' + words.slice(4, 8) + '-' + words.slice(8, 12)
	setPassword(account.id, password)
	// It lasts a day, and stops being needed once they set their own in game. Anyone in the account now
	// (with the old password, or anyone else's) is signed out.
	const until = new Date(Date.now() + 24 * 3600_000).toISOString()
	mergeAccountData(account.id, { tempPasswordUntil: until })
	signOutNow(account.id)
	audit('admin', 'reset the game password of ' + account.username + ' (temporary, for 24 hours) and signed them out everywhere', { actor: req.login.username, accountId: account.id })
	res.json({ password, until })
})

adminApi.get('/ipbans', need('playerAdmin'), (_req, res) => res.json(allIpBans()))

// { ip, reason, accountId? }: nobody can log in from it after this; everyone seen on it is signed out now.
adminApi.post('/ipbans', need('playerAdmin'), (req, res) => {
	const result = banIp(req.body?.ip, { reason: req.body?.reason ?? '', by: req.login.username, accountId: Number(req.body?.accountId) || null })
	if (result.error) return fail(res, 400, result.error)
	for (const id of result.accounts) if (id !== COACH_ID) signOutNow(id)
	audit('admin', `banned the IP address ${result.ip}` + (result.accounts.length ? ` (used by ${result.accounts.length} ${result.accounts.length === 1 ? 'account' : 'accounts'})` : ''), { actor: req.login.username })
	res.json({ ok: true, ip: result.ip, signedOut: result.accounts.length })
})

adminApi.delete('/ipbans/:ip', need('playerAdmin'), (req, res) => {
	if (!unbanIp(req.params.ip)) return fail(res, 404, "That address isn't banned.")
	audit('admin', 'lifted the ban on IP address ' + req.params.ip, { actor: req.login.username })
	res.json({ ok: true })
})

// ---- stress tests ----

adminApi.get('/stress', need('stress'), (_req, res) => res.json({
	areas: Object.entries(AREAS).map(([key, a]) => ({ key, label: a.label, actions: Object.keys(a.actions) })),
	limits: { players: MAX_PLAYERS, seconds: MAX_SECONDS },
	run: stressStatus(),
}))

// { players, seconds, areas }: starts a run in the background; poll GET /stress for its progress.
adminApi.post('/stress', need('stress'), (req, res) => {
	const run = startStress(req.body ?? {}, req.login.username)
	if (run.error) return fail(res, 409, run.error)
	audit('admin', `started a stress test: ${run.settings.players} players for ${run.settings.seconds}s`, { actor: req.login.username })
	res.json(run)
})

adminApi.delete('/stress', need('stress'), (_req, res) => res.json({ stopping: stopStress() }))

// Must stay last.
adminApi.use((_req, res) => fail(res, 404, 'No such panel route.'))
