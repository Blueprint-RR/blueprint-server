// The chat filter: slurs only. Swearing is allowed and passes through untouched, and so does any
// Unicode (symbols, emoji, kaomoji, other alphabets, fancy letters): nothing is ever removed or blocked
// for what characters it uses. Only a slur is masked, however it's dressed up. Before matching, text is reduced to a skeleton of plain letters:
//   - accents and fancy Unicode go (é, ｆ, 𝐟 become e, f, f)
//   - look-alike letters from other alphabets become Latin (Cyrillic а, Greek ο ...)
//   - leetspeak becomes letters (1 i, 3 e, 4 a, @ a, 0 o, 5 s, $ s, 7 t, 9 g, ph f ...)
//   - anything that isn't a letter is dropped from inside a word (n.i-g_g*e|r), invisible characters too
//   - letters can repeat (niiiigger), and single letters spaced out (n i g g e r) are put back together
//   - a slur split across two or three words (nig ger) is caught when the words make it exactly
// Long slurs are caught anywhere inside a word (so prefixes and suffixes don't hide them). Short ones
// (where ordinary words contain the same letters: spice, cocoon, Pakistan) only as a whole word.
// A handful of real words are let through when written plainly: Niger, Nigeria, retardant...

const HOMOGLYPHS = {
	// Cyrillic
	а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', і: 'i', ї: 'i', ј: 'j', һ: 'h', ԁ: 'd', ԍ: 'g', ү: 'y', ɡ: 'g',
	// Greek
	α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', γ: 'y', ϲ: 'c',
	// other look-alikes
	ı: 'i', ɪ: 'i', ʀ: 'r', ɢ: 'g', ɴ: 'n', ᴀ: 'a', ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ꜰ: 'f', ʜ: 'h', ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ᴏ: 'o', ᴘ: 'p', ꞯ: 'q', ꜱ: 's', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z',
	ø: 'o', ð: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ħ: 'h',
}
const LEET = { 0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l', '¡': 'i', '(': 'c', '<': 'c', '¢': 'c', '§': 's' }

// Letter-shaped emoji: regional indicators (🇳), and the squared, circled and negative ones (🄽 🅝 🅽).
const EMOJI_LETTERS = [[0x1f1e6, 0x1f1ff], [0x1f130, 0x1f149], [0x1f150, 0x1f169], [0x1f170, 0x1f189]]

/** One character of the original as a skeleton letter (or '' when it isn't one). */
function letterOf(ch) {
	const code = ch.codePointAt(0)
	for (const [from, to] of EMOJI_LETTERS) if (code >= from && code <= to) return String.fromCharCode(97 + code - from)
	const lower = ch.toLowerCase()
	if (HOMOGLYPHS[lower]) return HOMOGLYPHS[lower]
	if (LEET[lower] !== undefined) return LEET[lower]
	const plain = lower.normalize('NFKD').replace(/\p{M}/gu, '')
	if (HOMOGLYPHS[plain]) return HOMOGLYPHS[plain]
	return /^[a-z]+$/.test(plain) ? plain : ''
}

/** A word's skeleton: plain letters only. `ph` reads as `f`. Nothing here changes what's shown: it's only read. */
function skeleton(word) {
	let out = ''
	for (const ch of word) out += letterOf(ch)
	return out.replace(/(?<!o)ph/g, 'f') // not after o: esophagitis, anthropophagite
}

// Each letter may repeat. `x+` for every letter of the plain form.
const stretch = (plain) => plain.split('').map((c) => c + '+').join('')
const any = (forms) => forms.map(stretch).join('|')

// Caught anywhere inside a word.
const LONG = new RegExp('(?:' + [
	'n+i+g+(?:e+r+|a+h*|u+h+|u+r+|a+r+|l+e+t+|e+r+o+)', // the n-word and its spellings
	any(['faggot', 'fagot', 'faggit', 'fagget', 'faget', 'fagit']),
	any(['retard']),
	any(['tranny', 'trannie', 'tranni']),
	any(['wetback', 'raghead', 'towelhead', 'sandnigger', 'jigaboo', 'jiggaboo', 'golliwog', 'beaner', 'chingchong', 'porchmonkey', 'junglebunny', 'spearchucker', 'kikes', 'chinks', 'gooks', 'dykes']),
].join('|') + ')')

// Caught only as a whole word (with a plural, or the usual endings).
const SHORT = new RegExp('^(?:' + [
	any(['fag', 'fags', 'fagz', 'faggy', 'faggie', 'fagg']),
	any(['nig', 'nigs', 'nigz']),
	any(['spic', 'spics', 'spick', 'spicks', 'spik']),
	any(['kike', 'kyke']),
	any(['chink']),
	any(['gook']),
	any(['coon', 'coons']),
	any(['dyke']),
	any(['paki', 'pakis']),
	any(['tard', 'tards']),
	any(['tranny']),
].join('|') + ')$')

// Real words with a slur's letters, let through only when written plainly (no look-alikes or leetspeak).
const PLAIN_WORDS = new Set([
	'niger', 'nigeria', 'nigerian', 'nigerians', 'nigerien', 'nigeriens', 'retardant', 'retardants', 'retardation',
	'snigger', 'sniggers', 'sniggered', 'sniggering', 'shenanigan', 'shenanigans', 'tardis',
])

const matchesWord = (skel, plain) => !PLAIN_WORDS.has(plain) && (LONG.test(skel) || SHORT.test(skel))
const matchesJoined = (skel) => SHORT.test(skel) || new RegExp('^(?:' + LONG.source + ')s*$').test(skel)

/**
 * Finds slurs in text. Returns the [start, end) character ranges to mask, merged and in order.
 */
export function findSlurs(text) {
	const value = String(text ?? '')
	// words: runs of anything that isn't whitespace (invisible characters count as part of a word)
	const words = []
	for (const m of value.matchAll(/[^\s]+/gu)) {
		const skel = skeleton(m[0])
		if (!skel) continue
		words.push({ start: m.index, end: m.index + m[0].length, skel, plain: m[0].toLowerCase().replace(/[^a-z]/g, '') })
	}
	// spaced-out single letters (n i g g e r) become one word
	const groups = []
	for (const w of words) {
		const last = groups.at(-1)
		if (w.skel.length === 1 && last?.single) {
			last.end = w.end
			last.skel += w.skel
			last.plain += w.plain
		} else groups.push({ ...w, single: w.skel.length === 1 })
	}
	const ranges = []
	for (let i = 0; i < groups.length; i++) {
		// a slur split across two or three words, when together they make exactly it (the whole of it masked)
		for (let n = 3; n >= 2; n--) {
			if (i + n > groups.length) continue
			const part = groups.slice(i, i + n)
			if (matchesJoined(part.map((g) => g.skel).join(''))) { ranges.push([part[0].start, part.at(-1).end]); break }
		}
		if (matchesWord(groups[i].skel, groups[i].plain)) ranges.push([groups[i].start, groups[i].end])
	}
	ranges.sort((a, b) => a[0] - b[0])
	const merged = []
	for (const r of ranges) {
		const last = merged.at(-1)
		if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
		else merged.push([...r])
	}
	return merged
}

export const hasSlur = (text) => findSlurs(text).length > 0

/** The text with every slur masked, character for character (spaces inside a masked span stay). */
export function censorSlurs(text, replacement = '*') {
	const value = String(text ?? '')
	const mark = [...String(replacement || '*')][0]
	let out = ''
	let at = 0
	for (const [start, end] of findSlurs(value)) {
		out += value.slice(at, start) + [...value.slice(start, end)].map((ch) => (/\s/.test(ch) ? ch : mark)).join('')
		at = end
	}
	return out + value.slice(at)
}
