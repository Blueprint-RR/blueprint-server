// The API service: the game's catch-all for configuration, social, avatar, inventory and more.
// This is the first slice of it: what the game reads at startup before it will even log in.
// Shapes and the static catalogs in ../../static come from RecFlare's api worker (MIT, djdevin).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Router } from 'express'
import { GAME_VERSION, ROOT, config } from '../config.js'
import { baseUrl } from './common.js'

export const api = Router()

const staticJson = (name) => JSON.parse(readFileSync(join(ROOT, 'static', name), 'utf8'))
const apiConfigV2 = staticJson('api-config-v2.json')
const gameConfigs = staticJson('gameconfigs-v1-all.json')

// Analytics keys. Blueprint collects nothing, so they are blank and everything is switched off.
api.get('/api/config/v1/amplitude', (_req, res) =>
	res.json({ AmplitudeKey: '', UseRudderStack: false, RudderStackKey: '', UseStatSig: false, StatSigKey: '', StatSigEnvironment: 0 })
)

api.get('/api/config/v1/azurespeech', (_req, res) => res.json({ Key: '', Region: 'eastus', Enabled: false }))

// Crash reporting settings. Nothing can be uploaded from here, so native capture is off.
api.get('/api/config/v1/backtrace', (_req, res) =>
	res.json({
		ReportBudget: 0,
		FilterType: 0,
		SampleRate: 0,
		LogLineCount: 50,
		CaptureNativeCrashes: 0,
		AMRThresholdMS: 0,
		MessageCount: 1000,
		MessageRegex: '^.*$',
		VersionRegex: '.*',
	})
)

// The big startup config. Two things in it are ours: where share links point, and the Photon region.
api.get('/api/config/v2', (req, res) =>
	res.json({
		...apiConfigV2,
		ShareBaseUrl: baseUrl(req) + '/svc/www/{0}',
		PhotonConfig: { ...apiConfigV2.PhotonConfig, CloudRegion: config.photon.region },
	})
)

// 0 = this build is current. Anything else puts up an update wall. Only our one build is current.
api.get('/api/versioncheck/v4', (req, res) => {
	const asked = String(req.query.v ?? '')
	res.json({
		VersionStatus: asked === '' || asked.startsWith(GAME_VERSION) ? 0 : 1,
		UpdateNotificationStage: 0,
		IsVersionIslanded: false,
		IsCrossPlayDisabled: false,
	})
})

api.get('/api/versioncheck/islandedversions', (_req, res) => res.json([]))

// Per-game feature switches, served as RecFlare's 2023 catalog.
api.get('/api/gameconfigs/v1/all', (_req, res) => res.json(gameConfigs))
