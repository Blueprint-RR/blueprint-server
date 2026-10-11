// Test case management: plans and cases made on the panel, a pass started, and testers in the game
// claiming, commenting on and passing or failing cases, with the results back on the panel.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer } from './harness.js'

const { player, panelOwner } = useServer('testcases')

test('a plan made on the panel is worked through in the game', async () => {
	const panel = await panelOwner()
	const tester = await player('76561190000000981')
	assert.equal((await panel('POST', '/testcases/plans', { name: '' })).status, 400)
	const plan = (await panel('POST', '/testcases/plans', { name: 'Rooms', description: 'Room loading' })).body
	const withCases = (await panel('POST', `/testcases/plans/${plan.Id}/cases`, { title: 'Private Rec Center loads', roomName: 'RecCenter', tags: 'rooms, private', description: 'Go private from the watch' })).body
	await panel('POST', `/testcases/plans/${plan.Id}/cases`, { title: 'Dorm loads' })
	assert.equal(withCases.cases[0].key, `BP-${withCases.cases[0].id}`)
	assert.deepEqual(withCases.cases[0].tags, ['rooms', 'private'])

	const game = (path, method = 'GET', body) => tester.call(method, '/svc/api/api/testcasemanagement/v1' + path, body, body === undefined ? undefined : FORM)
	assert.equal((await (await game('/testplans')).json())[0].NumUntestedTestCases, 2)
	const started = (await panel('POST', `/testcases/plans/${plan.Id}/passes`, {})).body
	const passId = started.passes[0].Id
	const summary = await (await game('/testpasssummary')).json()
	assert.equal(summary[0].Id, passId)
	assert.equal(summary[0].TestCases.length, 2)

	const caseId = summary[0].TestCases[0].Id
	const claimed = await (await game(`/testcase/${caseId}/claim`, 'POST', '')).json()
	assert.equal(claimed.Status, 1)
	assert.equal(claimed.AssignedPlayerNames.length, 1)
	const commented = await (await game(`/testcase/${caseId}/comment`, 'POST', 'comment=' + encodeURIComponent('sends me to the dorm'))).json()
	assert.match(commented.Comments[0].Comment, /sends me to the dorm$/)
	assert.equal((await (await game(`/testcase/${caseId}/status`, 'POST', 'status=2')).json()).Status, 2)
	assert.equal((await game(`/testcase/${caseId}/status`, 'POST', 'status=9')).status, 400)
	assert.equal((await (await game(`/testcase/${caseId}/retest`, 'POST', '')).json()).Status, 0)
	assert.equal((await (await game(`/testcase/${caseId}/pass`, 'POST', '')).json()).Status, 3)

	const pass = await (await game(`/testpass/${passId}`)).json()
	assert.deepEqual([pass.NumTestCases, pass.NumPassedTestCases], [2, 1])
	const onPanel = (await panel('GET', '/testcases')).body[0]
	assert.equal(onPanel.passes[0].counts.NumPassedTestCases, 1)
	await panel('POST', `/testcases/passes/${passId}/close`)
	assert.equal((await (await game(`/testpass/${passId}`)).json()).WasManuallyClosed, true)
})

test('a bug sent from the game lands in Bug reports with its screenshot, and shows in Test Case Management', async () => {
	const panel = await panelOwner()
	const reporter = await player('76561190000000982')
	const sent = await (await reporter.call('POST', '/svc/bugreporting/ado/bug', { Title: 'Dorm door does nothing', Description: 'Clicked it twice', SdlcPhase: 2 })).json()
	assert.ok(Number.isInteger(sent.adoWorkItemId))
	const shot = new FormData()
	shot.append('adoWorkItemId', String(sent.adoWorkItemId))
	shot.append('file', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), 'screen.png')
	assert.equal((await reporter.call('POST', '/svc/bugreporting/ado/file', shot, null)).status, 200)

	// a log with no id at all, as a plain body: it goes on the reporter's latest report
	assert.equal((await reporter.call('POST', '/svc/bugreporting/ado/file?fileName=game.log', 'line one\nline two', 'text/plain')).status, 200)
	const plan = (await panel('GET', '/testcases')).body.find((p) => p.Name === 'Bug reports')
	const bug = plan.cases.find((c) => c.id === sent.adoWorkItemId)
	assert.equal(bug.title, 'Dorm door does nothing')
	assert.deepEqual(bug.tags, ['bug', 'RC'])
	assert.equal(bug.reporter.id, reporter.id)
	assert.equal(bug.attachments.length, 2)
	assert.match(bug.attachments[1].name, /game\.log$/)
	const open = plan.passes.find((p) => !p.WasManuallyClosed)
	assert.match(open.TestCases.find((c) => Number(c.Id) === bug.id).Comments[0].Comment, /^Reported by/)
	const inGame = await (await reporter.call('GET', '/svc/api/api/testcasemanagement/v1/testpasssummary')).json()
	assert.ok(inGame.some((p) => p.TestCases.some((c) => Number(c.Id) === bug.id)))
})
