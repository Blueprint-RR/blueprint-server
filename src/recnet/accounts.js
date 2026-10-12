// The Accounts service: reading profiles and editing your own. Routes and shapes follow RecFlare's
// accounts worker.
import { Router } from 'express'
import { audit } from '../audit.js'
import {
	USERNAME, getAccount, mergeAccountData, usernameTaken, onAccountChanged, placeholderAccount, searchAccounts, toAccountDto, toSelfAccountDto, updateAccount,
} from '../accounts.js'
import { staticJson } from '../config.js'
import { db } from '../db.js'
import { field, idList, requireAccount } from './common.js'
import { broadcast, notifyPlayer } from './notify.js'
import { censorSlurs, hasSlur } from '../slurs.js'

export const accounts = Router()

const read = (id) => getAccount(id) ?? placeholderAccount(id)

// Every profile change reaches the game at once, as RecFlare's accounts worker sends it: the owner gets
// SelfAccountUpdate and AccountUpdate, and everyone connected gets AccountUpdate. Without these a new
// name or picture only showed up after changing rooms.
const PROFILE_FIELDS = ['username', 'displayName', 'profileImage', 'bannerImage', 'displayEmoji', 'personalPronouns', 'identityFlags', 'role', 'availableUsernameChanges']
onAccountChanged((id, fields) => {
	if (!Object.keys(fields).some((k) => PROFILE_FIELDS.includes(k))) return
	const account = getAccount(id)
	if (!account) return
	notifyPlayer(id, 'SelfAccountUpdate', toSelfAccountDto(account))
	broadcast('AccountUpdate', toAccountDto(account))
})

accounts.get('/', (_req, res) => res.json({ ok: true }))

accounts.get('/account/me', requireAccount, (req, res) => res.json(toSelfAccountDto(read(req.accountId))))

accounts.get('/account/search', (req, res) => {
	const name = String(req.query.name ?? '').trim()
	res.json(name ? searchAccounts(name).map(toAccountDto) : [])
})

// One entry for every id asked about, whether or not the account exists.
accounts.get('/account/bulk', (req, res) => res.json(idList(req.query.id).map((id) => toAccountDto(read(id)))))
// The same lookup with the ids in the body, which the game uses once a friends list would overflow the URL.
// The emoji a player may show next to their name (RecFlare's list, in the picker's order).
const emojis = staticJson('whitelisted-emojis.json')
accounts.get('/emojiConfig/whitelistedEmojis', (_req, res) => res.json(emojis))

accounts.post('/account/bulk', (req, res) => res.json(idList(req.body?.id).map((id) => toAccountDto(read(id)))))

accounts.get('/account/:id/bio', (req, res) => {
	const accountId = Number(req.params.id)
	if (!Number.isSafeInteger(accountId)) return res.status(400).end()
	res.json({ accountId, bio: getAccount(accountId)?.bio ?? '' })
})

accounts.get('/account/:id', (req, res) => {
	const id = Number(req.params.id)
	if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).end()
	res.json(toAccountDto(read(id)))
})

accounts.get('/parentalcontrol/me', requireAccount, (req, res) =>
	res.json({ accountId: req.accountId, disallowInAppPurchases: true })
)

// Never a bare {}: the client's deserializer treats that as a failure.
accounts.get('/accountprivacysettings/:id', (req, res) =>
	res.json({ accountId: Number(req.params.id) || 0, isRecentHistoryVisible: true })
)

// ---- editing your own profile ----

accounts.put('/account/me/displayname', requireAccount, (req, res) => {
	const displayName = field(req, 'displayName').trim().slice(0, 50)
	if (!displayName) return res.status(400).end()
	if (hasSlur(displayName)) return res.json({ success: false, error: "That name isn't allowed." })
	const before = getAccount(req.accountId)
	updateAccount(req.accountId, { displayName })
	if (before && before.display_name !== displayName) audit('account', `changed their display name from "${before.display_name}" to "${displayName}"`, { actor: before.username, accountId: req.accountId })
	res.json({ success: true })
})

// A new @username is the display name too, as in today's Rec Room: nobody has to change both.
accounts.put('/account/me/username', requireAccount, (req, res) => {
	const username = field(req, 'username').trim().replace(/^@/, '')
	const fail = (error) => res.json({ success: false, error, value: null })
	if (!USERNAME.test(username)) return fail('Usernames are 3 to 25 letters, numbers, dots, dashes or underscores.')
	if (hasSlur(username)) return fail("That username isn't allowed.")
	if (usernameTaken(username, req.accountId)) return fail('That username is taken.')
	const before = getAccount(req.accountId)
	const account = updateAccount(req.accountId, { username, displayName: username })
	if (before && before.username !== username) audit('account', `changed their username from @${before.username} to @${username}`, { actor: username, accountId: req.accountId })
	res.json({ success: true, error: '', value: toSelfAccountDto(account) })
})

accounts.put('/account/me/bio', requireAccount, (req, res) => {
	updateAccount(req.accountId, { bio: censorSlurs(field(req, 'bio').slice(0, 1000)) })
	res.json({ success: true })
})

accounts.put('/account/me/profileimage', requireAccount, (req, res) => {
	const imageName = field(req, 'imageName').trim()
	if (!imageName) return res.status(400).end()
	updateAccount(req.accountId, { profileImage: imageName })
	res.json({ success: true })
})

accounts.put('/account/me/identityflags', requireAccount, (req, res) => {
	const identityFlags = Number(field(req, 'identityFlags'))
	if (Number.isNaN(identityFlags)) return res.status(400).end()
	mergeAccountData(req.accountId, { identityFlags })
	res.json({ success: true })
})

accounts.put('/account/me/personalpronouns', requireAccount, (req, res) => {
	const personalPronouns = Number(field(req, 'pronounFlags'))
	if (Number.isNaN(personalPronouns)) return res.status(400).end()
	mergeAccountData(req.accountId, { personalPronouns })
	res.json({ success: true })
})

// The emoji shown beside your name, and your profile banner.
accounts.put('/account/me/emoji', requireAccount, (req, res) => {
	mergeAccountData(req.accountId, { displayEmoji: field(req, 'displayEmoji').trim() })
	res.json({ success: true })
})

accounts.put('/account/me/bannerimage', requireAccount, (req, res) => {
	mergeAccountData(req.accountId, { bannerImage: field(req, 'imageName') })
	res.json({ success: true })
})
