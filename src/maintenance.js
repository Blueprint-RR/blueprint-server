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

const NOTIFY = { ServerMaintenance: 25, Logout: 6, MessageReceived: 2 }
const LOGOUT_FORCED = 3
const COACH_MESSAGE = 100
const REMINDERS_MIN = [30, 15, 5, 1]
let timers = []

export const isStaffRole = (role) => (GAME_ROLES[role] ?? []).some((r) => r === 'developer' || r === 'moderator')
export const maintenanceActive = () => getSetting('maintenanceActive') === true

export function maintenanceState() {
	const at = getSetting('maintenanceAt')
	return { active: maintenanceActive(), at: at || null, message: getSetting('maintenanceMessage') || '' }
}

/** A Coach message on the screen of everyone in the game right now. */
export function coachAnnounce(text) {
	return broadcast(NOTIFY.MessageReceived, { Id: Date.now(), FromPlayerId: COACH_ID, ToPlayerId: 0, SentTime: now(), Type: COACH_MESSAGE, Data: text })
}

function warn(minutes) {
	const message = getSetting('maintenanceMessage')
	broadcast(NOTIFY.ServerMaintenance, { StartsInMinutes: minutes })
	coachAnnounce(`Blueprint is going down for maintenance in ${minutes} minute${minutes === 1 ? '' : 's'}.${message ? ' ' + message : ''}`)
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
