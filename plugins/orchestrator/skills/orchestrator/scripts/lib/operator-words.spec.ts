import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CARRY_MS, carryWords, KEEP_MS, localStamp, parseSent, roundAnswers, SECTION_CAP, sentOn, wordsPath, wordsSection, type Word } from './operator-words.ts'

let dir = ''
test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'words-')) })
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

const NOW = new Date('2026-11-15T12:00:00Z')
const ago = (ms: number, text: string): Word => ({ at: new Date(NOW.getTime() - ms).toISOString(), text })

test('the launcher\'s line reads as his messages, and anything else as an error said', () => {
  assert.deepEqual(parseSent('[{"at":"2026-11-15T10:00:00Z","text":"go","more":1},{"at":"x","text":"no time"},{"at":"2026-11-15T10:00:00Z","text":" "},7]'),
    [{ at: '2026-11-15T10:00:00Z', text: 'go' }])
  assert.ok('error' in parseSent('not json'))
  assert.ok('error' in parseSent('{"at":"x"}'))
})

test('the launcher is asked for the words of a tty, and its refusal is its last line', () => {
  const launcher = join(dir, 'launcher.sh')
  writeFileSync(launcher, '#!/bin/bash\nif [ "$3" = /dev/ttys001 ]; then echo \'[{"at":"2026-11-15T10:00:00Z","text":"said on $1 $2"}]\'; else echo noise >&2; echo "words: no transcript of the session on $3 was found" >&2; exit 1; fi\n')
  chmodSync(launcher, 0o755)
  assert.deepEqual(sentOn(launcher, '/dev/ttys001', {}), [{ at: '2026-11-15T10:00:00Z', text: 'said on $1 $2' }])
  assert.deepEqual(sentOn(launcher, '/dev/ttys002', {}), { error: 'words: no transcript of the session on /dev/ttys002 was found' })
  assert.ok('error' in sentOn(join(dir, 'gone.sh'), '/dev/ttys001', {}))
})

// Seen 2026-12-01: three auditors succeeded one another within 45 minutes; what he told the first never reached the third.
test('what he sent a session reaches the successors of its successor: a day is printed, a week kept, each message once', () => {
  const name = 'Audit: cost [a1b2c3]'
  const first = [ago(3 * 3600 * 1000, 'small fixes take hours'), ago(2 * 3600 * 1000, 'do it yourself')]
  assert.deepEqual(carryWords(dir, name, first, NOW), first)
  // The successor's own session held one message; its successor reads the three, in order, the reference left off the name.
  const second = [ago(600 * 1000, 'no handover without my word')]
  assert.deepEqual(carryWords(dir, 'Audit: cost', second, NOW), [...first, ...second])
  assert.deepEqual(carryWords(dir, name, second, NOW), [...first, ...second], 'a second run adds nothing')
  // Older than a day: kept in the file, printed only when the predecessor itself heard it.
  const old = ago(CARRY_MS + 1000, 'an order of the day before')
  assert.deepEqual(carryWords(dir, name, [old], NOW), [old, ...first, ...second])
  assert.deepEqual(carryWords(dir, name, [], NOW), [...first, ...second])
  assert.equal(readFileSync(wordsPath(dir, name), 'utf8').trim().split('\n').length, 4)
  // Older than a week: dropped from the file.
  carryWords(dir, name, [ago(KEEP_MS + 1000, 'last month')], NOW)
  assert.ok(!readFileSync(wordsPath(dir, name), 'utf8').includes('last month'))
  // A torn line of the file is skipped.
  writeFileSync(wordsPath(dir, name), `{"at":"${first[0]?.at}","text":"small fixes take hours"}\n{"at":\n`)
  assert.deepEqual(carryWords(dir, name, [], NOW), [first[0]])
})

test('the section puts his words first, says a read that failed, and reads no tty for a session woken alone', () => {
  const said = ago(3600 * 1000, 'stop\nlisten first')
  const text = wordsSection(dir, 'Orch: belt', '/dev/ttys009', () => [said], NOW)
  assert.ok(text.startsWith('## His words, first\n\nEvery message he sent `Orch: belt`'))
  assert.ok(text.endsWith(`\n\n[${localStamp(said.at)}] stop\n    listen first`))
  assert.match(localStamp(said.at), /^\d\d\/\d\d \d\d:\d\d$/)
  const failed = wordsSection(dir, 'Orch: belt', '/dev/ttys009', () => ({ error: 'words: no transcript of the session on /dev/ttys009 was found' }), NOW)
  assert.ok(failed.includes('NOT READ on /dev/ttys009: words: no transcript of the session on /dev/ttys009 was found. Ask `Orch: belt` for his messages'))
  assert.ok(failed.includes('] stop\n    listen first'), 'what the state holds is still printed')
  const woken = wordsSection(dir, 'Orch: other', 'none', () => { throw new Error('no tty is read') }, NOW)
  assert.ok(woken.endsWith('\n\nHe sent it no message.'))
})

// Seen 2026-12-01: his two answers in the pane to Orch: Claude plugins' questions were missing from its successor's brief.
test('his answers to the session\'s questions are his words, with their question; another session\'s and a withdrawn one are not', () => {
  mkdirSync(join(dir, 'round'))
  const entry = (file: string, fields: object): void => writeFileSync(join(dir, 'round', `${file}.json`), JSON.stringify(fields))
  const at = ago(3600 * 1000, '').at
  entry('q-1', { status: 'answered', ask: 'Fast lane?', sender: { name: 'Orch: belt' }, answer: { at, text: 'A : yes for the session' } })
  entry('q-2', { status: 'answered', ask: 'Other?', sender: { name: 'Orch: other' }, answer: { at, text: 'B' } })
  entry('q-3', { status: 'withdrawn', ask: 'Gone?', sender: { name: 'Orch: belt' }, answer: { at, text: 'C' } })
  entry('q-4', { status: 'answered', ask: 'Old?', sender: { name: 'Orch: belt' }, answer: { at: ago(CARRY_MS + 1000, '').at, text: 'D' } })
  writeFileSync(join(dir, 'round', 'q-5.json'), '{torn')
  assert.deepEqual(roundAnswers(dir, 'Orch: belt [a1b2c3]').map(word => word.text).sort(), ['[his answer to « Fast lane? »] A : yes for the session', '[his answer to « Old? »] D'])
  const text = wordsSection(dir, 'Orch: belt', '/dev/ttys009', () => [ago(7200 * 1000, '/reload-plugins')], NOW)
  assert.ok(text.endsWith(`[${localStamp(ago(7200 * 1000, '').at)}] /reload-plugins\n[${localStamp(at)}] [his answer to « Fast lane? »] A : yes for the session`))
  assert.ok(!text.includes('Old?') && !text.includes('Other?') && !text.includes('Gone?'))
})

test('past its room the section keeps the newest messages and counts the ones left out', () => {
  const many = Array.from({ length: 40 }, (_, n) => ago((41 - n) * 60 * 1000, `M${n} ${'w'.repeat(1000)}`))
  const text = wordsSection(dir, 'Orch: belt', '/dev/ttys009', () => many, NOW)
  assert.ok(text.length < SECTION_CAP + 2000)
  assert.ok(text.includes('M39 ') && !text.includes('M0 '))
  const kept = (text.match(/\] M\d+ /g) ?? []).length
  assert.ok(text.includes(`${40 - kept} older message(s) left out for room: whole in ${wordsPath(dir, 'Orch: belt')}.`))
})
