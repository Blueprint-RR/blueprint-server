// Fires every route RecFlare defines at the running Blueprint server and lists the ones nothing
// answered (the server logs those as [STUB]). Usage: node tools/coverage.mjs <recflare apps dir> <server log file>
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const { issueAccessToken } = await import('../src/jwt.js')
// An account that doesn't exist, so the replay can't write over anyone's real data (it once blanked lunar's avatar).
const token = issueAccessToken({ accountId: 999999999, steamId: null, role: 'developer', issuer: 'https://localhost:2306', version: '20230616' })

const [appsDir, logFile] = process.argv.slice(2)
const files = (dir) => readdirSync(dir).flatMap((n) => {
	const p = join(dir, n)
	if (statSync(p).isDirectory()) return n === 'test' || n === 'node_modules' ? [] : files(p)
	return /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : []
})
const routes = []
for (const app of readdirSync(appsDir)) {
	const src = join(appsDir, app, 'src')
	try { statSync(src) } catch { continue }
	for (const f of files(src)) {
		const text = readFileSync(f, 'utf8')
		for (const m of text.matchAll(/\.(get|post|put|delete|patch|all)\(\s*(?:\n\s*)?['"`](\/[^'"`]*)['"`]/g)) {
			routes.push({ app, method: m[1] === 'all' ? 'get' : m[1], path: m[2] })
		}
	}
}
const sample = (p) => p.replace(/:([A-Za-z_]+)\{[^}]*\}/g, '1').replace(/:([A-Za-z_]+)\??/g, '1').replace(/\*$/, 'x')
const seen = new Set()
let fired = 0
const startLines = readFileSync(logFile, 'utf8').split('\n').length
for (const r of routes) {
	const url = `https://localhost:2306/svc/${r.app}${sample(r.path)}`
	const key = r.method + ' ' + url
	if (seen.has(key)) continue
	seen.add(key)
	await fetch(url, { method: r.method.toUpperCase(), headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: r.method === 'get' ? undefined : '{}' }).catch(() => {})
	fired++
}
await new Promise((ok) => setTimeout(ok, 500))
const stubs = readFileSync(logFile, 'utf8').split('\n').slice(startLines - 1).filter((l) => l.includes('[STUB]'))
const byApp = {}
for (const l of stubs) {
	const m = l.match(/\[STUB\] (\w+) \/svc\/([^/?]+)(\S*)/)
	if (!m) continue
	;(byApp[m[2]] ??= []).push(m[1] + ' ' + m[3])
}
console.log(`fired ${fired} RecFlare routes, ${stubs.length} unanswered`)
for (const [app, list] of Object.entries(byApp).sort((a, b) => b[1].length - a[1].length)) {
	console.log(`\n== ${app} (${list.length})`)
	for (const x of [...new Set(list)]) console.log('  ' + x)
}
