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
