// The chat filter: swearing passes, slurs are masked however they're written, and real words that
// share a slur's letters are left alone.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { censorSlurs, hasSlur } from '../src/slurs.js'

test('swearing is allowed, and ordinary words that contain a slur\'s letters are left alone', () => {
	for (const text of [
		'what the fuck', 'oh shit', 'damn it', 'bitch please', 'you ass', 'bullshit', 'motherfucker', 'cunt', 'piss off',
		'spicy food', 'raccoon', 'cocoon', 'Pakistan', 'a night out', 'denigrate', 'shenanigans', 'Nigeria', 'Niger', 'flame retardant',
		'sofa got wet', 'running away', 'esophagitis', 'anthropophagite', 'this pic is cool', 'Snigger', 'the TARDIS', 'big gerbil', 'bigger', 'trigger', 'digger',
	]) {
		assert.equal(hasSlur(text), false, text)
		assert.equal(censorSlurs(text), text)
	}
})

test('slurs are masked, however they are dressed up', () => {
	const caught = [
		'nigger', 'Nigga', 'NIGGERS', 'niggah', 'niglet', 'my nigga', 'faggot', 'fag', 'fags', 'retard', 'retarded', 'tranny', 'kike', 'chink', 'spic', 'gook', 'dyke', 'coon', 'tard', 'wetback', 'beaner',
		// leetspeak, symbols and repeats
		'n1gg3r', 'n!gga', 'nigg@', 'f4gg0t', 'ph4ggot', 'r3t4rd', 'niiiiggggerrrr', 'faaaag',
		// split up
		'n i g g e r', 'n.i.g.g.e.r', 'n-i-g-g-a', 'n_i_g_g_a', 'ni gg er', 'nig ger', 'f a g', 'fa g', 'r e t a r d', 'n*gger'.replace('*', 'i*'),
		// hidden characters and look-alikes
		'ni​gger', 'n­igger', 'nіgger' /* Cyrillic і */, 'nіggеr' /* Cyrillic і and е */, 'ｎｉｇｇｅｒ', '𝐧𝐢𝐠𝐠𝐞𝐫', 'ⓝⓘⓖⓖⓔⓡ', '🇳🇮🇬🇬🇪🇷', 'níggér', 'n🙂igger',
		// inside other words
		'ihateniggers', 'urafaggot', 'retardo', 'sandnigger',
	]
	for (const text of caught) {
		assert.equal(hasSlur(text), true, text)
		assert.notEqual(censorSlurs(text), text, text)
	}
})

test('only the slur is masked; everything around it is kept', () => {
	assert.equal(censorSlurs('shut up you faggot lol'), 'shut up you [REDACTED] lol')
	assert.equal(censorSlurs('what the fuck nigga'), 'what the fuck [REDACTED]')
	assert.equal(censorSlurs('n i g g e r'), '[REDACTED]')
	assert.equal(censorSlurs('dumb retard'), 'dumb [REDACTED]')
	assert.equal(censorSlurs('nig ger'), '[REDACTED]')
})

test('any Unicode on its own goes through exactly as typed', () => {
	for (const text of [
		'ʕ•ᴥ•ʔ', '(╯°□°)╯︵ ┻━┻', '¯\\_(ツ)_/¯', '♡ ★ ☆ ✿ ❤️ 🔥💀🙏', 'ｈｅｌｌｏ ｗｏｒｌｄ', '𝔥𝔢𝔩𝔩𝔬 𝓽𝓱𝓮𝓻𝓮', '🅷🅴🅻🅻🅾', '🇺🇸🇯🇵',
		'日本語のテキスト', 'Привет, как дела?', 'Γειά σου', 'مرحبا', 'שלום', 'Z̷a̸l̵g̶o̴ text', 'ᴛʜɪꜱ ɪꜱ ꜱᴍᴀʟʟ', '\u200b\u200d zero width', '™ © ® ° ± ÷ × ∞ ≠ √ π',
	]) {
		assert.equal(censorSlurs(text), text, text)
	}
})
