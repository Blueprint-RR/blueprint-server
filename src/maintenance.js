// Scheduled maintenance. The panel picks a time; every game online is warned with the game's own
// "server maintenance in N minutes" notice, again as it gets close, and at that time everyone but
// developers and moderators is signed out and kept out until maintenance is ended. The schedule is
// kept in settings, so a restart picks it back up.
import { COACH_ID, getAccount, mergeAccountData } from './accounts.js'
import { audit } from './audit.js'
import { db, getSetting, now, setSetting } from './db.js'
import { GAME_ROLES } from './jwt.js'
import { say } from './log.js'
import { clearPresence } from './presence.js'
import { broadcast, connectedAccountIds, notifyPlayer } from './recnet/notify.js'
import { sendMessage } from './recnet/social.js'

const NOTIFY = { ServerMaintenance: 25, Logout: 6, MessageReceived: 2 }
const LOGOUT_FORCED = 3
// A Coach message (MessageType.CoachMessage), sent to each player.
const COACH_MESSAGE = 100
// "Now" still gives the game a moment to play its maintenance warning before everyone is signed out.
const NOW_GRACE_MS = 15_000
// The game counts down by itself from the minutes it is sent, and only shows its maintenance notice
// with 1 to 60 minutes left: 0 ends the countdown with nothing on screen, and over 60 waits silently.
const REMINDERS_MIN = [60, 30, 15, 5, 1]
const gameMinutes = (minutes) => Math.min(60, Math.max(1, minutes))
let timers = []

export const isStaffRole = (role) => (GAME_ROLES[role] ?? []).some((r) => r === 'developer' || r === 'moderator')
export const maintenanceActive = () => getSetting('maintenanceActive') === true

export function maintenanceState() {
	const at = getSetting('maintenanceAt')
	return { active: maintenanceActive(), at: at || null, message: getSetting('maintenanceMessage') || '' }
}

/**
 * A message from Coach to everyone in the game right now, Coach's own account included, sent to each
 * player as an ordinary message to them (the way a one-to-one Coach message goes, which the game shows).
 * keep: it stays in every player's inbox too, so whoever is offline reads it at their next login.
 * Returns how many accounts were in the game.
 */
export function coachAnnounce(text, { keep = false } = {}) {
	const online = connectedAccountIds()
	const ids = keep ? db.prepare('SELECT id FROM accounts').all().map((r) => r.id) : online
	for (const id of ids) {
		const message = sendMessage(COACH_ID, id, COACH_MESSAGE, text, null, null, { queue: false })
		if (!keep) db.prepare('DELETE FROM messages WHERE id = ?').run(message.Id)
	}
	return online.length
}

/** The game's own maintenance warning (ServerMaintenance), and the same in words from Coach. */
function warn(minutes) {
	const message = getSetting('maintenanceMessage')
	if (minutes <= 60) broadcast(NOTIFY.ServerMaintenance, { StartsInMinutes: gameMinutes(minutes) })
	const when = minutes <= 0 ? 'now' : `in ${minutes} minute${minutes === 1 ? '' : 's'}`
	coachAnnounce(`Blueprint is going down for maintenance ${when}.${message ? ' ' + message : ''}`)
}

function arm() {
	for (const t of timers) clearTimeout(t)
	timers = []
	const at = Date.parse(getSetting('maintenanceAt') || '')
	if (Number.isNaN(at) || maintenanceActive()) return
	const left = at - Date.now()
	for (const minutes of REMINDERS_MIN) {
		const when = left - minutes * 60_000
		if (when > 1000) timers.push(setTimeout(() => warn(minutes), when))
	}
	timers.push(setTimeout(start, Math.max(0, left)))
	for (const t of timers) t.unref?.()
}

/** Schedules maintenance for a time; warns everyone online at once. */
export function scheduleMaintenance(atIso, message = '') {
	setSetting('maintenanceAt', atIso)
	setSetting('maintenanceMessage', message)
	arm()
	const minutes = Math.max(1, Math.round((Date.parse(atIso) - Date.now()) / 60_000))
	warn(minutes)
	say('maintenance', `scheduled for ${atIso} (in ${minutes} min)`)
}

/** Maintenance right away: the game's warning goes out, and everyone is signed out a few seconds later. */
export function startMaintenanceNow(message = '') {
	setSetting('maintenanceAt', new Date(Date.now() + NOW_GRACE_MS).toISOString())
	setSetting('maintenanceMessage', message)
	arm()
	warn(0)
	say('maintenance', `starting now (players are signed out in ${NOW_GRACE_MS / 1000}s)`)
}

export function cancelMaintenance() {
	setSetting('maintenanceAt', '')
	arm()
	coachAnnounce('The scheduled maintenance is cancelled.')
}

/** Maintenance begins: everyone but staff is signed out and kept out. */
export function start() {
	setSetting('maintenanceAt', '')
	setSetting('maintenanceActive', true)
	arm()
	let signedOut = 0
	for (const id of connectedAccountIds()) {
		const account = getAccount(id)
		if (!account || isStaffRole(account.role)) continue
		notifyPlayer(id, NOTIFY.Logout, { Reason: LOGOUT_FORCED })
		db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(id)
		mergeAccountData(id, { tokensValidAfter: Math.floor(Date.now() / 1000) + 1 })
		clearPresence(id)
		signedOut++
	}
	audit('admin', `maintenance started; ${signedOut} player(s) signed out`)
	say('maintenance', `started; ${signedOut} signed out`)
}

export function endMaintenance() {
	setSetting('maintenanceActive', false)
	arm()
	audit('admin', 'maintenance ended')
	say('maintenance', 'ended')
}

// a schedule from before a restart
arm()
