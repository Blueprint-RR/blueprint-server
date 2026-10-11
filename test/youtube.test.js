// Board videos from a YouTube link: which links count, and what the panel hears when yt-dlp isn't there.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'blueprint-youtube-'))
process.env.BLUEPRINT_DATA = dataDir
process.env.BLUEPRINT_YTDLP = join(dataDir, 'no-such-yt-dlp')
const { importYouTube, youTubeId } = await import('../src/board.js')
after(() => rmSync(dataDir, { recursive: true, force: true }))

test('YouTube links of every usual shape give the video id', () => {
	for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube.com/watch?feature=share&v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=3',
		'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ']) {
		assert.equal(youTubeId(url), 'dQw4w9WgXcQ', url)
	}
	assert.equal(youTubeId('https://vimeo.com/123'), null)
	assert.equal(youTubeId('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'), null)
})

test('a bad link, or no yt-dlp on the server, is said plainly', async () => {
	assert.match((await importYouTube('not a link')).error, /isn't a YouTube video link/)
	assert.match((await importYouTube('https://youtu.be/dQw4w9WgXcQ')).error, /yt-dlp isn't installed/)
})
