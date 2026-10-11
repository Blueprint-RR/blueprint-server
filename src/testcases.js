// Test case management: the build's QA to-do list. Plans and their test cases are made on the panel;
// a test pass is one run through a plan, and testers work through it in the game's Test Case Management
// screen: claim a case, pass, fail or block it, ask for a retest, and leave comments.
//
// The game reads (api/testcasemanagement/...): v1/testplans, v1/testpasssummary, v1/testpass/{id}, and
// acts on v1/testcase/{id}/claim|unclaim|comment|status. A case's status: 0 not yet tested, 1 claimed,
// 2 failed, 3 passed, 4 blocked.
import express, { Router } from 'express'
import { getAccount } from './accounts.js'
import { db, now } from './db.js'
import { field, requireAccount } from './recnet/common.js'

export const STATUS = { NotYetTested: 0, Claimed: 1, Failed: 2, Passed: 3, Blocked: 4 }
const STATUS_WORDS = { untested: 0, notyettested: 0, claimed: 1, fail: 2, failed: 2, pass: 3, passed: 3, block: 4, blocked: 4 }
const MAX_TEXT = 4000

const list = (json) => {
	try {
		const v = JSON.parse(json)
		return Array.isArray(v) ? v : []
	} catch {
		return []
	}
}
const text = (v, max = MAX_TEXT) => String(v ?? '').trim().slice(0, max)
const tagList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(','))
	.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)

// ---- the panel's side: plans, cases, passes ----

export const plans = () => db.prepare('SELECT * FROM test_plans ORDER BY id DESC').all()
export const planById = (id) => db.prepare('SELECT * FROM test_plans WHERE id = ?').get(id) ?? null
export const casesOf = (planId) => db.prepare('SELECT * FROM test_cases WHERE plan_id = ? ORDER BY id').all(planId)
export const caseById = (id) => db.prepare('SELECT * FROM test_cases WHERE id = ?').get(id) ?? null
export const passesOf = (planId) => db.prepare('SELECT * FROM test_passes WHERE plan_id = ? ORDER BY id DESC').all(planId)
export const passById = (id) => db.prepare('SELECT * FROM test_passes WHERE id = ?').get(id) ?? null

export function createPlan({ name, description }) {
	const n = text(name, 120)
	if (!n) return null
	return Number(db.prepare('INSERT INTO test_plans (name, description, created_at) VALUES (?, ?, ?)').run(n, text(description), now()).lastInsertRowid)
}

export function updatePlan(id, { name, description }) {
	const plan = planById(id)
	if (!plan) return false
	db.prepare('UPDATE test_plans SET name = ?, description = ? WHERE id = ?')
		.run(name !== undefined ? text(name, 120) || plan.name : plan.name, description !== undefined ? text(description) : plan.description, id)
	return true
}

export const deletePlan = (id) => db.prepare('DELETE FROM test_plans WHERE id = ?').run(id).changes > 0

/** A test case in a plan. It joins any pass of that plan that is still open, untested. */
export function createCase(planId, { title, description, roomName, tags, link }) {
	const t = text(title, 200)
	if (!t || !planById(planId)) return null
	const id = Number(db.prepare('INSERT INTO test_cases (plan_id, title, description, room_name, tags, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.run(planId, t, text(description), text(roomName, 120), JSON.stringify(tagList(tags)), text(link, 500), now()).lastInsertRowid)
	for (const pass of passesOf(planId).filter((p) => !p.closed)) {
		db.prepare('INSERT OR IGNORE INTO test_results (pass_id, case_id, updated_at) VALUES (?, ?, ?)').run(pass.id, id, now())
	}
	return id
}

export function updateCase(id, fields) {
	const c = caseById(id)
	if (!c) return false
	const pick = (k, col, max) => (fields[k] !== undefined ? text(fields[k], max) : c[col])
	db.prepare('UPDATE test_cases SET title = ?, description = ?, room_name = ?, tags = ?, link = ? WHERE id = ?').run(
		pick('title', 'title', 200) || c.title, pick('description', 'description'), pick('roomName', 'room_name', 120),
		fields.tags !== undefined ? JSON.stringify(tagList(fields.tags)) : c.tags, pick('link', 'link', 500), id)
	return true
}

export const deleteCase = (id) => db.prepare('DELETE FROM test_cases WHERE id = ?').run(id).changes > 0

/** Starts a pass: every case in the plan, untested. Returns its id. */
export function startPass(planId, { name, description, tags }) {
	const plan = planById(planId)
	if (!plan) return null
	const id = Number(db.prepare('INSERT INTO test_passes (plan_id, name, description, tags, started_at) VALUES (?, ?, ?, ?, ?)')
		.run(planId, text(name, 120) || `${plan.name} pass`, text(description), JSON.stringify(tagList(tags)), now()).lastInsertRowid)
	for (const c of casesOf(planId)) db.prepare('INSERT INTO test_results (pass_id, case_id, updated_at) VALUES (?, ?, ?)').run(id, c.id, now())
	return id
}

export function closePass(id) {
	return db.prepare('UPDATE test_passes SET closed = 1, ended_at = ? WHERE id = ? AND closed = 0').run(now(), id).changes > 0
}

export const deletePass = (id) => db.prepare('DELETE FROM test_passes WHERE id = ?').run(id).changes > 0

// ---- what the game reads ----

const resultsOf = (passId) => db.prepare(`SELECT r.*, c.title, c.description, c.room_name, c.tags, c.link FROM test_results r
	JOIN test_cases c ON c.id = r.case_id WHERE r.pass_id = ? ORDER BY c.id`).all(passId)

const toCase = (r) => ({
	Id: String(r.case_id), Key: `BP-${r.case_id}`, Title: r.title, Description: r.description, RoomName: r.room_name,
	Status: r.status, AssignedPlayerNames: list(r.assigned), Tags: list(r.tags), JiraUrl: r.link,
	Comments: list(r.comments).map((c) => ({ Comment: c.text, CreatedAt: c.at })),
})

function counts(results) {
	const n = (s) => results.filter((r) => r.status === s).length
	return {
		NumTestCases: results.length, NumPassedTestCases: n(STATUS.Passed), NumFailedTestCases: n(STATUS.Failed),
		NumBlockedTestCases: n(STATUS.Blocked), NumRetestTestCases: results.filter((r) => r.retest && r.status === STATUS.NotYetTested).length,
		NumUntestedTestCases: results.filter((r) => r.status === STATUS.NotYetTested || r.status === STATUS.Claimed).length,
	}
}

/** A pass as the game reads it, with every case in it. */
export function passView(pass) {
	const results = resultsOf(pass.id)
	const c = counts(results)
	return {
		Id: pass.id, TestPlanId: pass.plan_id, Name: pass.name, Description: pass.description, StartDate: pass.started_at,
		EndDate: pass.ended_at, WasManuallyClosed: !!pass.closed, TestCases: results.map(toCase), Tags: list(pass.tags),
		NumTestCases: c.NumTestCases, NumPassedTestCases: c.NumPassedTestCases, NumFailedTestCases: c.NumFailedTestCases,
	}
}

/** A plan as the game reads it: its numbers are from its latest pass (all untested before one starts). */
export function planView(plan) {
	const latest = passesOf(plan.id)[0]
	const c = latest ? counts(resultsOf(latest.id)) : { ...counts([]), NumTestCases: casesOf(plan.id).length, NumUntestedTestCases: casesOf(plan.id).length }
	return { Id: plan.id, Name: plan.name, Description: plan.description, ...c, CreatedOnDate: plan.created_at }
}

export const panelPass = (pass) => ({ ...passView(pass), counts: counts(resultsOf(pass.id)) })

export const testCaseManagement = Router()
const T = '/api/testcasemanagement/v1'

testCaseManagement.get(`${T}/testplans`, requireAccount, (_req, res) => res.json(plans().map(planView)))
testCaseManagement.get(`${T}/testpasssummary`, requireAccount, (_req, res) =>
	res.json(db.prepare('SELECT * FROM test_passes ORDER BY closed, id DESC').all().map(passView)))
testCaseManagement.get(`${T}/testpass/:id(\\d+)`, requireAccount, (req, res) => {
	const pass = passById(Number(req.params.id))
	return pass ? res.json(passView(pass)) : res.status(404).end()
})

/** The case's row in the pass the request names, or else the newest open pass that has it. */
function resultFor(req, caseId) {
	const named = Number(field(req, 'testPassId') || field(req, 'TestPassId') || req.query.testPassId)
	if (Number.isInteger(named) && named > 0) return db.prepare('SELECT * FROM test_results WHERE pass_id = ? AND case_id = ?').get(named, caseId) ?? null
	return db.prepare(`SELECT r.* FROM test_results r JOIN test_passes p ON p.id = r.pass_id
		WHERE r.case_id = ? ORDER BY p.closed, p.id DESC LIMIT 1`).get(caseId) ?? null
}

function act(change) {
	return (req, res) => {
		const caseId = Number(req.params.id)
		const row = Number.isInteger(caseId) ? resultFor(req, caseId) : null
		if (!row) return res.status(404).end()
		const account = getAccount(req.accountId)
		const name = account?.display_name || account?.username || `Player ${req.accountId}`
		const next = change({ ...row, assigned: list(row.assigned), comments: list(row.comments) }, req, name)
		if (next === null) return res.status(400).end()
		db.prepare('UPDATE test_results SET status = ?, retest = ?, assigned = ?, comments = ?, updated_at = ? WHERE pass_id = ? AND case_id = ?')
			.run(next.status, next.retest ? 1 : 0, JSON.stringify(next.assigned), JSON.stringify(next.comments), now(), row.pass_id, row.case_id)
		const updated = resultsOf(row.pass_id).find((r) => r.case_id === row.case_id)
		res.json(toCase(updated))
	}
}

const statusFrom = (req, fallback) => {
	const raw = String(field(req, 'status') || field(req, 'Status') || req.query.status || fallback || '').trim()
	if (/^\d+$/.test(raw)) return Object.values(STATUS).includes(Number(raw)) ? Number(raw) : null
	return STATUS_WORDS[raw.toLowerCase().replace(/[^a-z]/g, '')] ?? null
}

const C = `${T}/testcase/:id(\\d+)`
testCaseManagement.all(`${C}/claim`, requireAccount, act((r, _req, name) => ({
	...r, assigned: r.assigned.includes(name) ? r.assigned : [...r.assigned, name], status: r.status === STATUS.NotYetTested ? STATUS.Claimed : r.status,
})))
testCaseManagement.all(`${C}/unclaim`, requireAccount, act((r, _req, name) => {
	const assigned = r.assigned.filter((n) => n !== name)
	return { ...r, assigned, status: r.status === STATUS.Claimed && assigned.length === 0 ? STATUS.NotYetTested : r.status }
}))
testCaseManagement.all(`${C}/comment`, requireAccount, act((r, req, name) => {
	const said = text(field(req, 'comment') || field(req, 'Comment') || (typeof req.body === 'string' ? req.body : ''), 2000)
	if (!said) return null
	return { ...r, comments: [...r.comments, { text: `${name}: ${said}`, at: now() }].slice(-200) }
}))
const setStatus = (fallback) => act((r, req, name) => {
	const status = statusFrom(req, fallback)
	if (status === null) return null
	return { ...r, status, retest: false, assigned: r.assigned.includes(name) || status === STATUS.NotYetTested ? r.assigned : [...r.assigned, name] }
})
testCaseManagement.all(`${C}/status`, requireAccount, setStatus())
testCaseManagement.all(`${C}/pass`, requireAccount, setStatus('passed'))
testCaseManagement.all(`${C}/fail`, requireAccount, setStatus('failed'))
testCaseManagement.all(`${C}/block`, requireAccount, setStatus('blocked'))
// A retest puts the case back to untested, marked as wanting another look.
testCaseManagement.all(`${C}/retest`, requireAccount, act((r) => ({ ...r, status: STATUS.NotYetTested, retest: true })))

// ---- bug reports from the game's own "Send Bug Report" screen ----
//
// The game posts a report to BugReporting /ado/bug (in Rec Room's day, an Azure DevOps work item) and
// gets back its adoWorkItemId, then posts each screenshot and log to /ado/file with that id. Here a
// report becomes a test case in the "Bug reports" plan, which always has an open pass, so it also shows
// in the game's Test Case Management where testers can claim it and mark it fixed.

const BUG_PLAN = 'Bug reports'
const PHASES = ['PreBVT', 'BVT', 'RC', 'Live', 'Unknown']
const MAX_FILE = 15 * 1024 * 1024

/** The plan bug reports go to, and its open pass; both made the first time they're needed. */
function bugPlan() {
	let plan = db.prepare('SELECT * FROM test_plans WHERE name = ?').get(BUG_PLAN)
	if (!plan) plan = planById(createPlan({ name: BUG_PLAN, description: 'Sent from the game with Send Bug Report.' }))
	if (!passesOf(plan.id).some((p) => !p.closed)) startPass(plan.id, { name: 'Open bugs' })
	return plan
}

/** A field from a report, whatever case or casing the client used. */
function pick(body, ...names) {
	if (!body || typeof body !== 'object') return undefined
	for (const [k, v] of Object.entries(body)) if (names.includes(k.toLowerCase())) return v
	return undefined
}

export const bugReporting = Router()
// logs can come as any type (a zip, plain text); whatever the app's parsers left alone is kept as bytes
bugReporting.use(express.raw({ type: () => true, limit: '20mb' }))

bugReporting.post('/ado/bug', requireAccount, async (req, res) => {
	let body = req.body
	if (Buffer.isBuffer(body) || typeof body === 'string') {
		try { body = JSON.parse(String(body)) } catch { body = {} }
	}
	const title = text(pick(body, 'title', 'name', 'summary'), 255) || 'Bug report'
	const description = text(pick(body, 'description', 'body', 'reprosteps', 'details'))
	const phaseRaw = pick(body, 'sdlcphase', 'phase')
	const phase = typeof phaseRaw === 'number' ? PHASES[phaseRaw] : typeof phaseRaw === 'string' ? phaseRaw : ''
	const account = getAccount(req.accountId)
	const reporter = account?.display_name || account?.username || `Player ${req.accountId}`
	const { presenceOf } = await import('./presence.js')
	const instance = presenceOf(req.accountId)?.roomInstance
	const room = instance?.name ? String(instance.name).replace(/^[\^@]/, '') : ''
	const plan = bugPlan()
	const id = createCase(plan.id, { title, description, roomName: room, tags: ['bug', ...(phase ? [phase] : [])] })
	db.prepare('UPDATE test_cases SET reporter_id = ? WHERE id = ?').run(req.accountId, id)
	const pass = passesOf(plan.id).find((p) => !p.closed)
	if (pass) {
		const comment = { text: `Reported by ${reporter}${room ? ` in ${room}` : ''}`, at: now() }
		db.prepare('UPDATE test_results SET comments = ? WHERE pass_id = ? AND case_id = ?').run(JSON.stringify([comment]), pass.id, id)
	}
	res.json({ adoWorkItemId: id, AdoWorkItemId: id, success: true })
})

// A screenshot or log for a report. The game names the report's id however it likes, so any field or query
// value named like an id is tried; failing that, it goes on the player's latest report from the last hour.
// The file comes as multipart, or as the raw body with its name in the query.
bugReporting.post('/ado/file', requireAccount, async (req, res) => {
	const { multipart } = await import('./recnet/common.js')
	const form = await multipart(req)
	const candidates = []
	for (const [k, v] of Object.entries(req.query)) if (/id$|workitem/i.test(k)) candidates.push(v)
	if (form) for (const name of ['adoWorkItemId', 'AdoWorkItemId', 'workItemId', 'WorkItemId', 'bugId', 'BugId', 'id', 'Id']) candidates.push(form.text(name))
	if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) for (const [k, v] of Object.entries(req.body)) if (/id$|workitem/i.test(k)) candidates.push(v)
	let row = null
	for (const c of candidates) {
		const id = Number(c)
		const found = Number.isInteger(id) && id > 0 ? caseById(id) : null
		if (found && found.reporter_id === req.accountId) { row = found; break }
	}
	if (!row) {
		const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
		row = db.prepare('SELECT * FROM test_cases WHERE reporter_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1').get(req.accountId, since) ?? null
	}
	if (!row) return res.status(404).json({ success: false })
	let bytes = null
	let original = ''
	if (form?.file) {
		if (form.file.size > MAX_FILE) return res.status(413).json({ success: false })
		bytes = Buffer.from(await form.file.arrayBuffer())
		original = form.file.name || ''
	} else if (Buffer.isBuffer(req.body) && req.body.length) {
		bytes = req.body
		original = String(req.query.fileName ?? req.query.filename ?? req.query.name ?? '')
	} else if (typeof req.body === 'string' && req.body.length) {
		bytes = Buffer.from(req.body)
		original = String(req.query.fileName ?? req.query.filename ?? 'log.txt')
	}
	if (!bytes || bytes.length > MAX_FILE) return res.status(400).json({ success: false })
	const { mkdirSync, writeFileSync } = await import('node:fs')
	const { join } = await import('node:path')
	const { DATA_DIR } = await import('./config.js')
	const dir = join(DATA_DIR, 'bugreports', String(row.id))
	mkdirSync(dir, { recursive: true })
	const isImage = bytes[0] === 0x89 || (bytes[0] === 0xff && bytes[1] === 0xd8)
	const safe = (original || (isImage ? 'screenshot.png' : 'log.txt')).replace(/[^\w.-]+/g, '_').slice(-80)
	const name = `${Date.now()}-${safe}`
	writeFileSync(join(dir, name), bytes)
	const list = JSON.parse(row.attachments || '[]')
	list.push({ name, original: original || safe, size: bytes.length, at: now() })
	db.prepare('UPDATE test_cases SET attachments = ? WHERE id = ?').run(JSON.stringify(list), row.id)
	res.json({ success: true })
})
