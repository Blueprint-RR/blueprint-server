// Lengths of time typed by people: "15m", "1hr", "2 hours", "7d", "1h30m", "90 seconds". A bare number
// is minutes. Returns milliseconds, or null when it can't be read.
const UNITS = [
	[/^(s|sec|secs|second|seconds)$/, 1000],
	[/^(m|min|mins|minute|minutes)$/, 60_000],
	[/^(h|hr|hrs|hour|hours)$/, 3_600_000],
	[/^(d|day|days)$/, 86_400_000],
	[/^(w|wk|wks|week|weeks)$/, 7 * 86_400_000],
	[/^(mo|mon|month|months)$/, 30 * 86_400_000],
	[/^(y|yr|yrs|year|years)$/, 365 * 86_400_000],
]

export function parseDuration(text) {
	const s = String(text ?? '').trim().toLowerCase().replace(/,|\band\b/g, ' ')
	if (!s) return null
	if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 60_000)
	const parts = [...s.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)]
	// everything typed has to be a number and a unit: "2 hours" yes, "2 hours lol" no
	if (!parts.length || s.replace(/(\d+(?:\.\d+)?)\s*([a-z]+)/g, '').trim() !== '') return null
	let ms = 0
	for (const [, amount, unit] of parts) {
		const found = UNITS.find(([re]) => re.test(unit))
		if (!found) return null
		ms += Number(amount) * found[1]
	}
	return Math.round(ms)
}

export const isPermanent = (text) => /^(perm|permanent|permanently|forever|never|∞)$/.test(String(text ?? '').trim().toLowerCase())

/** "1 hour 30 minutes", for messages. */
export function describeDuration(ms) {
	const out = []
	for (const [name, size] of [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000], ['second', 1000]]) {
		const n = Math.floor(ms / size)
		if (n) { out.push(`${n} ${name}${n === 1 ? '' : 's'}`); ms -= n * size }
	}
	return out.slice(0, 2).join(' ') || '0 seconds'
}

const BAN_MAX_MS = 10 * 365 * 86_400_000

/**
 * A ban length as typed: a duration, or "permanent". Blank or zero is refused: a ban has to last.
 * Returns { ms } (0 = for good) or { error }.
 */
export function banLength(text) {
	if (isPermanent(text)) return { ms: 0 }
	if (String(text ?? '').trim() === '') return { error: 'Type how long the ban lasts, like 30m, 2h, 7d, or permanent.' }
	const ms = parseDuration(text)
	if (ms === null) return { error: `"${String(text).trim()}" isn't a length of time. Try 30m, 2h, 7d, or permanent.` }
	if (ms < 1000) return { error: "A ban has to last at least a second. For no ban, don't ban." }
	if (ms > BAN_MAX_MS) return { error: 'For more than 10 years, use permanent.' }
	return { ms }
}
