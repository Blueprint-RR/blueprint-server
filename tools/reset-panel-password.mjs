// Resets a panel login's password when nobody can sign in to do it from the panel (a forgotten owner
// password). Prints a one-time password; the panel asks for a new one at the next sign-in.
// Usage: npm run reset-password -- <username>        (no username: the owner)
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const { db } = await import('../src/db.js')
const { hashPassword } = await import('../src/passwords.js')

const wanted = process.argv[2]
const row = wanted
	? db.prepare('SELECT username FROM panel_logins WHERE username = ?').get(wanted)
	: db.prepare("SELECT username FROM panel_logins WHERE role = 'Owner' ORDER BY created_at LIMIT 1").get()
if (!row) {
	const names = db.prepare('SELECT username, role FROM panel_logins ORDER BY created_at').all().map((r) => `${r.username} (${r.role})`)
	console.error(wanted ? `No panel login called "${wanted}".` : 'No owner login yet.', names.length ? 'Logins: ' + names.join(', ') : '')
	process.exit(1)
}
const password = randomBytes(9).toString('base64url')
db.prepare('UPDATE panel_logins SET password_hash = ?, must_change = 1 WHERE username = ?').run(hashPassword(password), row.username)
db.prepare('DELETE FROM panel_sessions WHERE username = ?').run(row.username)
console.log(`Panel login: ${row.username}`)
console.log(`One-time password: ${password}`)
console.log('Sign in with it at /admin; the panel then asks you to choose your own.')
