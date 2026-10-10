// The Econ service: avatars, items, inventory, the store. This is the first slice of it, the part the
// game reads while logging in. Routes, shapes and the default catalogs in ../../static come from
// RecFlare's econ worker (MIT, djdevin).
import { Router } from 'express'
import { getAccount } from '../accounts.js'
import { staticJson } from '../config.js'
import { getBlob, setBlob } from '../db.js'
import { requireAccount } from './common.js'

export const econ = Router()

const defaultAvatarItems = staticJson('default-avatar-items.json')
const defaultBaseAvatarItems = staticJson('default-base-avatar-items.json')
const defaultAvatar = staticJson('default-avatar.json')
const myProgress = staticJson('my-progress.json')

const str = (v) => (typeof v === 'string' ? v : '')
const num = (v) => (typeof v === 'number' ? v : 0)

/** The camelCase projection /api/avatar/v4/items serves. The two default lists below serve theirs raw. */
const toAvatarItemV4 = (item) => ({
	avatarItemId: num(item.AvatarItemId),
	avatarItemDesc: str(item.AvatarItemDesc),
	friendlyName: str(item.FriendlyName),
	tooltip: str(item.Tooltip),
	tagList: str(item.TagList),
	avatarItemType: num(item.AvatarItemType),
	rarity: num(item.Rarity),
	isBaseAvatarItem: item.IsBaseAvatarItem === true,
})

// ---- items ----

econ.get('/api/avatar/v1/defaultunlocked', (_req, res) => res.json(defaultAvatarItems))
econ.get('/api/avatar/v1/defaultbaseavataritems', (_req, res) => res.json(defaultBaseAvatarItems))

// What the player owns, then the default catalog. Nobody owns anything extra yet.
econ.get('/api/avatar/v4/items', requireAccount, (_req, res) => res.json(defaultAvatarItems.map(toAvatarItemV4)))

econ.get('/econ/customAvatarItems/v1/owned', requireAccount, (_req, res) => res.json({ Results: [], TotalResults: 0 }))

// ---- the avatar itself ----

econ.get('/api/avatar/v2', requireAccount, (req, res) => res.json(getBlob(req.accountId, 'avatar') ?? defaultAvatar))

econ.post('/api/avatar/v2/set', requireAccount, (req, res) => {
	const avatar = req.body
	if (avatar === null || typeof avatar !== 'object' || Array.isArray(avatar) || Buffer.isBuffer(avatar)) return res.status(400).end()
	if (!getAccount(req.accountId)) return res.status(404).end()
	setBlob(req.accountId, 'avatar', avatar)
	res.json(avatar)
})

// Someone else's avatar: only the four fields other players need to draw it.
econ.get('/api/avatar/v2/:id', (req, res, next) => {
	const id = Number(req.params.id)
	if (!Number.isSafeInteger(id)) return next()
	const avatar = getBlob(id, 'avatar') ?? defaultAvatar
	res.json({
		OutfitSelections: avatar.OutfitSelections,
		FaceFeatures: avatar.FaceFeatures,
		SkinColor: avatar.SkinColor,
		HairColor: avatar.HairColor,
	})
})

// Saved outfit slots and pending gifts: none yet.
econ.get('/api/avatar/v3/saved', requireAccount, (_req, res) => res.json([]))
econ.get('/api/avatar/v2/gifts', requireAccount, (_req, res) => res.json([]))

// ---- things read at login that are empty until they are built ----

econ.get('/api/equipment/v2/getUnlocked', requireAccount, (_req, res) => res.json([]))
econ.get('/api/consumables/v2/getUnlocked', requireAccount, (_req, res) => res.json([]))
econ.get('/api/objectives/v1/myprogress', requireAccount, (_req, res) => res.json(myProgress))

// The five-step new player checklist, as RecFlare serves it.
econ.get(['/api/checklist/v1/current', '/api/checklist/v2/current'], requireAccount, (_req, res) =>
	res.json([
		{ Order: 0, Objective: 38, Count: 1, CreditAmount: 25 }, // save an outfit slot
		{ Order: 1, Objective: 32, Count: 1, CreditAmount: 25 }, // visit a custom room
		{ Order: 2, Objective: 2, Count: 1, CreditAmount: 25 }, // add a friend
		{ Order: 3, Objective: 30, Count: 1, CreditAmount: 25 }, // go to the Rec Center
		{ Order: 4, Objective: 6, Count: 1, CreditAmount: 25 }, // cheer a player
	])
)
