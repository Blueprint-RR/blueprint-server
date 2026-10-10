// This build of the game refuses plain http ("Invalid URI scheme"), so the server has to speak https.
// It makes its own certificate the first time it starts and keeps it in data/certs. Nobody else
// signed it, which is fine: the Blueprint patch tells the game not to check.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import selfsigned from 'selfsigned'
import { DATA_DIR } from './config.js'

export function certificate() {
	const dir = join(DATA_DIR, 'certs')
	const keyPath = join(dir, 'blueprint.key')
	const certPath = join(dir, 'blueprint.crt')
	if (!existsSync(keyPath) || !existsSync(certPath)) {
		mkdirSync(dir, { recursive: true })
		const made = selfsigned.generate([{ name: 'commonName', value: 'Blueprint' }], {
			days: 3650,
			keySize: 2048,
			algorithm: 'sha256',
			extensions: [
				{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] },
			],
		})
		writeFileSync(keyPath, made.private, { mode: 0o600 })
		writeFileSync(certPath, made.cert)
	}
	return { key: readFileSync(keyPath), cert: readFileSync(certPath) }
}
