// Service discovery: the first thing the game asks for. The reply maps each RecNet service to a base
// address, and every other address the game ever builds comes from it.
//
// Rec Room's own backend put each service on its own subdomain. Blueprint is reached by one address
// and port, so each service gets its own path instead: /svc/accounts, /svc/rooms and so on.
// The service list is RecFlare's (apps/ns/src/endpoints.ts).
import { serviceUrl } from './common.js'

export const SERVICES = {
	Accounts: 'accounts',
	AI: 'ai',
	API: 'api',
	Auth: 'auth',
	BugReporting: 'bugreporting',
	Cards: 'cards',
	CDN: 'cdn',
	Chat: 'chat',
	Clubs: 'clubs',
	CMS: 'cms',
	Commerce: 'commerce',
	Data: 'data',
	DataCollection: 'datacollection',
	Discovery: 'discovery',
	Econ: 'econ',
	GameLogs: 'gamelogs',
	Geo: 'geo',
	Images: 'img',
	Leaderboard: 'leaderboard',
	Link: 'link',
	Lists: 'lists',
	Matchmaking: 'match',
	Moderation: 'moderation',
	Notifications: 'notify',
	PlatformNotifications: 'platformnotifications',
	PlayerSettings: 'playersettings',
	RoomComments: 'roomcomments',
	RoomieIntegrations: 'roomieintegrations',
	Rooms: 'rooms',
	Storage: 'storage',
	Strings: 'strings',
	StringsCDN: 'strings-cdn',
	Studio: 'studio',
	Thorn: 'thorn',
	Videos: 'videos',
	WWW: 'www',
}

export function nameServer(req, res) {
	res.json(Object.fromEntries(Object.entries(SERVICES).map(([label, path]) => [label, serviceUrl(req, path)])))
}
