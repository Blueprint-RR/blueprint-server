// Typed lengths of time, for maintenance and bans: "15m", "1hr", "2 hours", "7d", "permanent".
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { banLength, parseDuration } from '../src/duration.js'

test('lengths of time are read the way people type them', () => {
	const MIN = 60_000, HOUR = 60 * MIN
	assert.equal(parseDuration('15m'), 15 * MIN)
	assert.equal(parseDuration('1hr'), HOUR)
	assert.equal(parseDuration('2 hours'), 2 * HOUR)
	assert.equal(parseDuration('1h30m'), 90 * MIN)
	assert.equal(parseDuration('1 hour, 30 minutes'), 90 * MIN)
	assert.equal(parseDuration('30 seconds'), 30_000)
	assert.equal(parseDuration('7d'), 7 * 24 * HOUR)
	assert.equal(parseDuration('1.5h'), 90 * MIN)
	assert.equal(parseDuration('20'), 20 * MIN) // a bare number is minutes
	assert.equal(parseDuration('soon'), null)
	assert.equal(parseDuration('2 hours lol'), null)
	assert.equal(parseDuration(''), null)
})

test('a ban has to last: blank and zero are refused, permanent is for good', () => {
	assert.deepEqual(banLength('permanent'), { ms: 0 })
	assert.deepEqual(banLength('Forever'), { ms: 0 })
	assert.deepEqual(banLength('10m'), { ms: 600_000 })
	assert.match(banLength('').error, /how long/)
	assert.match(banLength('0m').error, /at least a second/)
	assert.match(banLength('banana').error, /isn't a length of time/)
})
