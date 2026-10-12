// The Econ service: avatars, items, inventory, the store. This is the first slice of it, the part the
// game reads while logging in. Routes, shapes and the default catalogs in ../../static come from
// RecFlare's econ worker (MIT, djdevin).
import { Router } from 'express'
import { accountData, getAccount } from '../accounts.js'
import { accountIdFromRequest } from '../jwt.js'
import { staticJson } from '../config.js'
import { db, getBlob, getSetting, setBlob } from '../db.js'
import { requireAccount } from './common.js'

export const econ = Router()

const defaultAvatarItems = staticJson('default-avatar-items.json')
const defaultBaseAvatarItems = staticJson('default-base-avatar-items.json')
const defaultAvatar = staticJson('default-avatar.json')
const myProgress = staticJson('my-progress.json')
const starting = staticJson('starting-avatar.json')

const pick = (list) => list[Math.floor(Math.random() * list.length)]

/**
 * A new player's look: a random default hair style, natural hair colour and skin colour, in the
 * plain Rec Room crew-neck tee. The face (eyes, mouth, face and body shape) comes from the default
 * avatar. An outfit entry is "<item id>,,<slot>": slot 0 is hair, slot 1 the shirt.
 */
function randomAvatar() {
	const hairColor = pick(starting.naturalHairColors)
	const face = JSON.parse(defaultAvatar.FaceFeatures)
	face.hairSecondaryColorId = hairColor
	face.beardColorId = hairColor
	face.beardSecondaryColorId = hairColor
	return {
		OutfitSelections: pick(starting.hairItems) + ',,0;' + starting.shirt + ',,1',
		FaceFeatures: JSON.stringify(face),
		SkinColor: pick(starting.skinColors),
		HairColor: hairColor,
	}
}

/**
 * An all-black look: the default outfit with black skin and hair. Which of the game's colours is black is a
 * setting (blackAvatarSkinColor, blackAvatarHairColor): the colour ids carry no names, so the defaults are the
 * last skin and hair colours in the game's lists, the darkest if they run light to dark as its palettes do.
 */
function blackAvatar() {
	const skin = getSetting('blackAvatarSkinColor') || starting.skinColors.at(-1)
	const hair = getSetting('blackAvatarHairColor') || starting.naturalHairColors.at(-1)
	const face = JSON.parse(defaultAvatar.FaceFeatures)
	face.hairSecondaryColorId = hair
	face.beardColorId = hair
	face.beardSecondaryColorId = hair
	return { OutfitSelections: defaultAvatar.OutfitSelections, FaceFeatures: JSON.stringify(face), SkinColor: skin, HairColor: hair }
}

/** The player's avatar. The first time it is asked for, a random one is made and kept, so it stays theirs. */
/** A saved avatar the game can draw: an object with its outfit. An empty one ({}) makes login fail with "doll". */
const isAvatar = (a) => a !== null && typeof a === 'object' && !Array.isArray(a) && !Buffer.isBuffer(a) && typeof a.OutfitSelections === 'string' && a.OutfitSelections !== ''

export function avatarOf(accountId) {
	const saved = getBlob(accountId, 'avatar')
	if (isAvatar(saved)) return saved
	if (!getAccount(accountId)) return randomAvatar()
	const made = randomAvatar()
	setBlob(accountId, 'avatar', made)
	return made
}

// ---- items ----

econ.get('/api/avatar/v1/defaultunlocked', (_req, res) => res.json(defaultAvatarItems))
econ.get('/api/avatar/v1/defaultbaseavataritems', (_req, res) => res.json(defaultBaseAvatarItems))

// What the player owns, then the default catalog. Nobody owns anything extra yet.


// ---- the avatar itself ----

econ.get('/api/avatar/v2', requireAccount, (req, res) => res.json(avatarOf(req.accountId)))

econ.post('/api/avatar/v2/set', requireAccount, (req, res) => {
	const avatar = req.body
	if (!isAvatar(avatar)) return res.status(400).end()
	if (!getAccount(req.accountId)) return res.status(404).end()
	setBlob(req.accountId, 'avatar', avatar)
	res.json(avatar)
})

// Someone else's avatar: only the four fields other players need to draw it.
econ.get('/api/avatar/v2/:id', (req, res, next) => {
	const id = Number(req.params.id)
	if (!Number.isSafeInteger(id)) return next()
	// Panel switches, for everyone but the player: a hidden avatar shows as the default one (this served the
	// colour lists in starting-avatar.json, an avatar with every field missing), and a black avatar as a black one.
	const flags = accountData(getAccount(id) ?? {})
	const others = accountIdFromRequest(req) !== id
	const avatar = others && flags.blackAvatar === true ? blackAvatar() : others && flags.hideAvatar === true ? defaultAvatar : avatarOf(id)
	res.json({
		OutfitSelections: avatar.OutfitSelections,
		FaceFeatures: avatar.FaceFeatures,
		SkinColor: avatar.SkinColor,
		HairColor: avatar.HairColor,
	})
})

// Saved outfit slots and pending gifts: none yet.

// ---- things read at login that are empty until they are built ----

// Daily objectives. The client knows what they are; the server keeps how far each player has got, as
// the client reports it (updateobjective), and serves it back here. A player with none gets the default.
econ.get('/api/objectives/v1/myprogress', requireAccount, (req, res) => {
	const rows = db.prepare('SELECT * FROM objective_progress WHERE account_id = ? ORDER BY grp, idx').all(req.accountId)
	if (!rows.length) return res.json(myProgress)
	const groups = [...new Set(rows.map((r) => r.grp))]
	res.json({
		Objectives: rows.map((r) => ({ Index: r.idx, Group: r.grp, Progress: r.progress, VisualProgress: r.visual_progress, IsCompleted: r.completed === 1, HasClaimedReward: r.claimed === 1 })),
		ObjectiveGroups: groups.map((g) => ({ Group: g, IsCompleted: false, ClearedAt: rows.find((r) => r.grp === g).updated_at.replace(/Z$/, '') })),
	})
})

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
