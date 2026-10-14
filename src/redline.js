// Redline: the developers' menu in the game (the patch's Redline.cs: spawn tools, no damage, rapid fire, a player
// list with teleporting). The patch only shows it to an account this server says is a developer.
//
//     GET /blueprint/redline/v1?hub=<the game's live-updates connection id>   ->   { allowed, username }
//
// The game is known by its hub connection, as for the watch style (the patch can't read the game's token). A cheat
// that happens inside one player's game can't be stopped from here: this decides who is OFFERED the menu, no more.
import { Router } from 'express'
import { getAccount } from './accounts.js'
import { hubAccount } from './recnet/notify.js'

export const isDeveloper = (account) => !!account && account.role === 'Developer'

export const redlineFeed = Router()

redlineFeed.get('/v1', (req, res) => {
	const accountId = hubAccount(String(req.query.hub ?? ''))
	const account = accountId === null ? null : getAccount(accountId)
	res.setHeader('Cache-Control', 'no-store')
	res.json({ signedIn: accountId !== null, allowed: isDeveloper(account), username: account?.username ?? null })
})
