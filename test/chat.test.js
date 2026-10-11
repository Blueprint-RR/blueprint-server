// Chat: DMs and group threads, live delivery over the hub, membership, read pointers and party chat.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FORM, useServer, wait } from './harness.js'

const { player } = useServer('chat')

const body = (fields) => new URLSearchParams(fields).toString()
const envelope = (text) => JSON.stringify({ Type: 0, Version: 1, Data: text })
const chatNotes = (p) => p.notes.filter((n) => n.Id === 'ChatMessageReceived').map((n) => n.Msg)

let a, b, c, threadId

test('opening a DM makes one thread for the pair, and both get the "started a chat" notice live', async () => {
	a = await player('76561190000000401')
	b = await player('76561190000000402')
	c = await player('76561190000000403')
	const opened = await (await a.call('POST', '/svc/chat/thread/withmembers', body({ ids: b.id }), FORM)).json()
	threadId = opened.chatThreadId
	assert.deepEqual(opened.playerIds, [a.id, b.id].sort((x, y) => x - y))
	assert.equal(opened.messages.length, 1)
	await wait()
	const started = chatNotes(b).find((m) => m.chatThreadId === threadId)
	assert.equal(started.senderPlayerId, -5)
	assert.equal(JSON.parse(started.contents).Data, `Player <@U${a.id}> started a chat`)
	// asking again for the same pair finds the same thread
	const again = await (await b.call('POST', '/svc/chat/thread/withmembers', body({ ids: a.id }), FORM)).json()
	assert.equal(again.chatThreadId, threadId)
	assert.equal((await a.call('POST', '/svc/chat/thread/withmembers', body({}), FORM)).status, 400) // nobody to talk to
})

test('a message reaches the other member over the hub and moves the read pointers', async () => {
	b.notes.length = 0
	const sent = await (await a.call('POST', '/svc/chat/thread', body({ ids: b.id, messageContents: envelope('hi b') }), FORM)).json()
	assert.equal(sent.chatResult, 0)
	assert.equal(sent.chatThread.chatThreadId, threadId)
	await wait()
	const got = chatNotes(b).find((m) => m.senderPlayerId === a.id)
	assert.equal(JSON.parse(got.contents).Data, 'hi b') // the envelope is stored as sent

	// the sender has read up to their own message; the receiver hasn't
	const inboxA = await (await a.call('GET', '/svc/chat/thread')).json()
	assert.equal(inboxA[0].lastReadMessageId, got.chatMessageId)
	const inboxB = await (await b.call('GET', '/svc/chat/thread?maxCount=50&mode=0')).json()
	assert.equal(inboxB.length, 1)
	assert.equal(inboxB[0].latestMessage.chatMessageId, got.chatMessageId)
	assert.ok(inboxB[0].lastReadMessageId < got.chatMessageId)

	// the reply goes through /thread/{id}/message
	const reply = await (await b.call('POST', `/svc/chat/thread/${threadId}/message`, body({ messageContents: envelope('hey a') }), FORM)).json()
	assert.equal(reply.ChatResult, 0)
	assert.equal(reply.chatThread.messages[0].senderPlayerId, b.id) // newest first

	// the read pointer only moves forward, and never past the latest message
	assert.equal(await (await b.call('PUT', `/svc/chat/thread/${threadId}/message/1/read`)).json(), 0)
	assert.equal(await (await b.call('PUT', `/svc/chat/thread/${threadId}/read`)).json(), 0)
	const thread = await (await b.call('GET', `/svc/chat/thread/${threadId}`)).json()
	assert.equal(thread.lastReadMessageId, thread.messages[0].chatMessageId)
	assert.equal(await (await b.call('PUT', `/svc/chat/thread/${threadId}/message/999999/read`)).json(), 0)
	assert.equal((await (await b.call('GET', `/svc/chat/thread/${threadId}`)).json()).lastReadMessageId, thread.messages[0].chatMessageId)

	// an empty message posts nothing
	const empty = await (await a.call('POST', `/svc/chat/thread/${threadId}`, body({ messageContents: '' }), FORM)).json()
	assert.equal(empty.ChatResult, 1)
})

test('only members read or post; a member can pull someone in, and leaving takes you off the thread', async () => {
	assert.equal((await c.call('GET', `/svc/chat/thread/${threadId}`)).status, 404)
	assert.equal((await c.call('POST', `/svc/chat/thread/${threadId}`, body({ messageContents: envelope('let me in') }), FORM)).status, 404)
	assert.equal(await (await c.call('POST', `/svc/chat/thread/${threadId}/member/${c.id}`)).json(), 3)

	assert.equal(await (await a.call('POST', `/svc/chat/thread/${threadId}/member/${c.id}`)).json(), 0)
	assert.equal(await (await a.call('POST', `/svc/chat/thread/${threadId}/member/${c.id}`)).json(), 4)
	await wait()
	assert.ok(chatNotes(c).some((m) => JSON.parse(m.contents).Data === `Player <@U${c.id}> joined`))
	const asC = await (await c.call('GET', `/svc/chat/thread/${threadId}`)).json()
	assert.equal(asC.playerIds.length, 3)

	assert.equal(await (await c.call('POST', `/svc/chat/thread/${threadId}/rename`, body({ name: 'the crew' }), FORM)).json(), 0)
	assert.equal((await (await a.call('GET', `/svc/chat/thread/${threadId}`)).json()).chatThreadName, 'the crew')

	assert.equal(await (await c.call('DELETE', `/svc/chat/thread/${threadId}/leave`)).json(), 0)
	assert.equal((await c.call('GET', `/svc/chat/thread/${threadId}`)).status, 404)
	assert.equal((await (await a.call('GET', `/svc/chat/thread/${threadId}`)).json()).playerIds.length, 2)
})

test('snooze and favorite are the caller\'s own, and chat privacy is a per-player setting', async () => {
	assert.equal(await (await a.call('PUT', `/svc/chat/thread/${threadId}/snooze`, body({ snooze: 'True' }), FORM)).json(), 0)
	assert.equal(await (await a.call('PUT', `/svc/chat/thread/${threadId}/favorite`, body({ favorite: 'True' }), FORM)).json(), 0)
	const mine = await (await a.call('GET', `/svc/chat/thread/${threadId}`)).json()
	assert.equal(mine.snoozedUntil, '9999-12-31T23:59:59Z')
	assert.equal(mine.isFavorited, true)
	const theirs = await (await b.call('GET', `/svc/chat/thread/${threadId}`)).json()
	assert.equal(theirs.snoozedUntil, null)
	assert.equal(theirs.isFavorited, false)

	assert.deepEqual(await (await a.call('GET', '/svc/chat/thread/chatPrivacySetting')).json(), { playerId: a.id, directMessagePrivacySetting: 0, groupChatPrivacySetting: 0 })
	const changed = await (await a.call('PUT', '/svc/chat/thread/chatPrivacySetting', body({ directMessagePrivacySetting: 'NoOne' }), FORM)).json()
	assert.equal(changed.directMessagePrivacySetting, 2)
	assert.equal(changed.groupChatPrivacySetting, 0)
})

test('a party chat is made for the caller and found again', async () => {
	assert.deepEqual(await (await c.call('GET', '/svc/chat/thread/party')).json(), {})
	const made = await (await c.call('POST', '/svc/chat/thread/party')).json()
	assert.equal(made.ChatResult, 0)
	assert.equal(made.ChatThread.ChatThreadType, 2)
	const found = await (await c.call('GET', '/svc/chat/thread/party')).json()
	assert.equal(found.ChatThreadId, made.ChatThread.ChatThreadId)
	assert.deepEqual(found.PlayerIds, [c.id])
	assert.equal((await (await c.call('GET', '/svc/chat/settings/partyinvite')).json()).InviteLinkLifetimeInMinutes, 60)
})

test('chat keeps swearing and any Unicode, and masks slurs, here and in the game\'s filter', async () => {
	const said = async (text) => {
		const r = await (await a.call('POST', '/svc/chat/thread', body({ ids: b.id, messageContents: envelope(text) }), FORM)).json()
		return JSON.parse(r.chatThread.latestMessage.contents).Data
	}
	assert.equal(await said('what the fuck lol ʕ•ᴥ•ʔ 🔥'), 'what the fuck lol ʕ•ᴥ•ʔ 🔥')
	assert.equal(await said('shut up n1gg@'), 'shut up [REDACTED]')
	const sanitize = async (Value, extra = {}) => (await a.call('POST', '/svc/api/api/sanitize/v1', { Value, ...extra })).json()
	assert.equal(await sanitize('damn this ┻━┻'), 'damn this ┻━┻')
	assert.equal(await sanitize('you f a g', { ReplacementChar: '42' }), 'you [REDACTED]')
	const pure = async (Value) => (await (await a.call('POST', '/svc/api/api/sanitize/v1/isPure', { Value })).json()).IsPure
	assert.equal(await pure('shit happens'), true)
	assert.equal(await pure('R E T A R D'), false)
	// names with a slur are refused
	const named = await (await a.call('PUT', '/svc/accounts/account/me/displayname', body({ displayName: 'n i g g a' }), FORM)).json()
	assert.equal(named.success, false)
})
