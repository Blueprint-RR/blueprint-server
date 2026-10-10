// What the game asked for, kept in memory for the admin panel: the latest requests, and a running
// count of every path nothing answered. Those unanswered paths are the to-do list: play, then read it.
const MAX_RECENT = 400
const recent = []
const unanswered = new Map()

export function recordRequest({ method, path, status, ms, stub, account }) {
	recent.push({ at: Date.now(), method, path, status, ms, stub: !!stub, account: account ?? null })
	if (recent.length > MAX_RECENT) recent.splice(0, recent.length - MAX_RECENT)
	if (stub) {
		const bare = path.split('?')[0]
		const key = method + ' ' + bare
		const entry = unanswered.get(key) ?? { method, path: bare, count: 0, first: Date.now(), last: 0 }
		entry.count++
		entry.last = Date.now()
		unanswered.set(key, entry)
	}
}

export const recentRequests = (limit = 150) => recent.slice(-limit).reverse()
export const unansweredRequests = () => [...unanswered.values()].sort((a, b) => b.last - a.last)
export const clearUnanswered = () => unanswered.clear()

const startedAt = Date.now()
export const uptimeSeconds = () => Math.round((Date.now() - startedAt) / 1000)

export function say(tag, message) {
	console.log(new Date().toISOString().slice(11, 19) + ' [' + tag + '] ' + message)
}
