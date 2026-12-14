import './test-tmp.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { appendEventOver, journalIoOf, randomPart, type JournalIo } from './journal.ts'
import { appendEvent } from './journal-sync.ts'
import { foldedText, foldWeekly, JOURNAL_FOLD_FILE, JOURNAL_MAX_EVENTS, journalFileOf, learningEvent, parseFold, parseJournalEvent } from './learning.ts'

const NOW = '2026-11-14T10:15:00Z'
const scratch = () => mkdtempSync(join(tmpdir(), 'journal-'))

function eventAt(at: string, random = randomPart()) {
  const event = learningEvent({ at, random, kind: 'refusal', source: { plugin: 'orchestrator', code: 'orchestrator.kill.refused' }, trust: 'computed' })
  assert.ok(event)
  return event
}

// The I/O a hooks module hands in, played by this machine's own processes.
function realIo(): JournalIo & { runs: string[][] } {
  const runs: string[][] = []
  let count = 0
  return {
    runs,
    write: async (path, text) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
    read: async path => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
    list: async dir => (existsSync(dir) ? readdirSync(dir) : []),
    run: async argv => {
      runs.push([...argv])
      const ran = spawnSync(argv[0] ?? 'false', argv.slice(1), { encoding: 'utf8' })
      return { exitCode: ran.status ?? 1, stderr: ran.stderr }
    },
    mtimeMs: async () => undefined,
    sleep: async () => undefined,
    now: () => Date.parse(NOW),
    tag: () => `t${++count}`,
  }
}

const secondsAgo = (seconds: number) => new Date(Date.parse(NOW) - seconds * 1000).toISOString().replace('.000Z', 'Z')
const aged = (days: number) => secondsAgo(days * 86_400)

for (const [label, append] of [
  ['over a hooks module\'s I/O', async (dir: string, event: { id: string; at: string }, prune: boolean) => appendEventOver(realIo(), dir, event, NOW, prune)],
  ['from a script', async (dir: string, event: { id: string; at: string }) => appendEvent(dir, event, NOW)],
] as const) {
  describe(`a journal written ${label}`, () => {
    it('holds one file per event, named by its identifier, read back whole by core\'s reader', async () => {
      const dir = join(scratch(), 'orchestrator', 'journal')
      const event = eventAt(NOW)
      await append(dir, event, true)
      assert.deepEqual(readdirSync(dir), [journalFileOf(event.id)])
      assert.deepEqual(parseJournalEvent(JSON.parse(readFileSync(join(dir, journalFileOf(event.id)), 'utf8'))), event)
    })

    it('is pruned of what is past the retention, and of no file it did not write', async () => {
      const dir = join(scratch(), 'journal')
      mkdirSync(dir, { recursive: true })
      const old = eventAt(aged(91))
      writeFileSync(join(dir, journalFileOf(old.id)), JSON.stringify(old))
      writeFileSync(join(dir, 'notes.txt'), 'kept')
      const event = eventAt(NOW)
      await append(dir, event, true)
      assert.deepEqual(readdirSync(dir).sort(), [JOURNAL_FOLD_FILE, journalFileOf(event.id), 'notes.txt'].sort())
    })

    it('counts what it drops into its fold file, by signature and week, and adds to the counts already there', async () => {
      const dir = join(scratch(), 'journal')
      mkdirSync(dir, { recursive: true })
      const first = eventAt(aged(100))
      const second = eventAt(aged(99), '0000000b')
      for (const old of [first, second]) writeFileSync(join(dir, journalFileOf(old.id)), JSON.stringify(old))
      await append(dir, eventAt(NOW), true)
      const folded = parseFold(readFileSync(join(dir, JOURNAL_FOLD_FILE), 'utf8'))?.counts
      assert.equal(folded?.reduce((sum, line) => sum + line.count, 0), 2)
      assert.ok(folded?.every(line => line.signature === 'refusal:orchestrator.kill.refused'))
      const third = eventAt(aged(98), '0000000c')
      writeFileSync(join(dir, journalFileOf(third.id)), JSON.stringify(third))
      await append(dir, eventAt(NOW, '0000000d'), true)
      assert.equal(parseFold(readFileSync(join(dir, JOURNAL_FOLD_FILE), 'utf8'))?.counts?.reduce((sum, line) => sum + line.count, 0), 3)
    })

    it('never counts an event twice: one a removal left behind, already counted and pending, is removed without being counted again', async () => {
      const dir = join(scratch(), 'journal')
      mkdirSync(dir, { recursive: true })
      const left = eventAt(aged(100))
      writeFileSync(join(dir, journalFileOf(left.id)), JSON.stringify(left))
      // What the earlier prune wrote before its removal did not happen.
      writeFileSync(join(dir, JOURNAL_FOLD_FILE), foldedText(foldWeekly([left]), [left.id]))
      const other = eventAt(aged(99), '0000000b')
      writeFileSync(join(dir, journalFileOf(other.id)), JSON.stringify(other))
      await append(dir, eventAt(NOW), true)
      const folded = parseFold(readFileSync(join(dir, JOURNAL_FOLD_FILE), 'utf8'))
      assert.equal(folded?.counts.reduce((sum, line) => sum + line.count, 0), 2)
      assert.deepEqual([...(folded?.pending ?? [])].sort(), [left.id, other.id].sort())
      assert.ok(!readdirSync(dir).includes(journalFileOf(left.id)))
      assert.ok(!readdirSync(dir).includes(journalFileOf(other.id)))
    })

    it('drops nothing, and says why, when the fold file it holds cannot be read', async () => {
      const dir = join(scratch(), 'journal')
      mkdirSync(dir, { recursive: true })
      const old = eventAt(aged(100))
      writeFileSync(join(dir, journalFileOf(old.id)), JSON.stringify(old))
      writeFileSync(join(dir, JOURNAL_FOLD_FILE), 'garbled')
      await assert.rejects(append(dir, eventAt(NOW), true), /fold/)
      assert.ok(readdirSync(dir).includes(journalFileOf(old.id)))
      assert.equal(readFileSync(join(dir, JOURNAL_FOLD_FILE), 'utf8'), 'garbled')
    })

    it('writes no fold file when nothing is dropped', async () => {
      const dir = join(scratch(), 'journal')
      await append(dir, eventAt(NOW), true)
      assert.ok(!existsSync(join(dir, JOURNAL_FOLD_FILE)))
    })
  })
}

describe('a hooks module\'s journal', () => {
  it('says a removal that failed, leaves the events, and counts them once when the next prune removes them', async () => {
    const dir = join(scratch(), 'journal')
    mkdirSync(dir, { recursive: true })
    const olds = [eventAt(aged(100)), eventAt(aged(99), '0000000b')]
    for (const old of olds) writeFileSync(join(dir, journalFileOf(old.id)), JSON.stringify(old))
    const io = realIo()
    const failing: JournalIo = { ...io, run: async argv => (argv[0] === 'rm' && argv.some(arg => arg.endsWith('.json')) ? { exitCode: 1, stderr: 'busy' } : io.run(argv)) }
    await assert.rejects(appendEventOver(failing, dir, eventAt(NOW), NOW, true), /could not be pruned: busy/)
    assert.ok(olds.every(old => readdirSync(dir).includes(journalFileOf(old.id))))
    await appendEventOver(realIo(), dir, eventAt(NOW, '0000000c'), NOW, true)
    assert.ok(olds.every(old => !readdirSync(dir).includes(journalFileOf(old.id))))
    assert.equal(parseFold(readFileSync(join(dir, JOURNAL_FOLD_FILE), 'utf8'))?.counts.reduce((sum, line) => sum + line.count, 0), 2)
  })

  it('lists nothing when asked not to prune', async () => {
    const io = realIo()
    const dir = join(scratch(), 'journal')
    await appendEventOver(io, dir, eventAt(NOW), NOW, false)
    assert.ok(io.runs.every(argv => argv[0] === 'mv'), JSON.stringify(io.runs))
  })

  it('keeps the count past which the oldest go', async () => {
    const io = realIo()
    const dir = join(scratch(), 'journal')
    mkdirSync(dir, { recursive: true })
    const names = Array.from({ length: JOURNAL_MAX_EVENTS }, (_, i) => journalFileOf(eventAt(secondsAgo(864_000 - i), i.toString(16).padStart(8, '0')).id))
    for (const name of names) writeFileSync(join(dir, name), '{}')
    await appendEventOver(io, dir, eventAt(NOW), NOW, true)
    assert.equal(readdirSync(dir).length, JOURNAL_MAX_EVENTS)
    assert.ok(!readdirSync(dir).includes(names[0]!))
  })

  it('draws a random part of eight lowercase hex digits', () => {
    assert.match(randomPart(), /^[0-9a-f]{8}$/)
  })
})

describe("the journal's I/O over a hooks module's host", () => {
  it('writes, reads, runs, stats and lists through the host, and reads what it cannot as nothing', async () => {
    const files = new Map<string, string>([['/j/a.json', 'A']])
    const ran: string[][] = []
    const io = journalIoOf({
      fs: {
        write: async (path, text) => { files.set(path, text) },
        read: async (path) => { const text = files.get(path); if (text === undefined) throw new Error('ENOENT'); return text },
        list: async (dir) => { if (dir !== '/j') throw new Error('ENOENT'); return [...files.keys()].map(path => ({ name: path.slice(3), kind: 'file' as const, size: 1, isLink: false })) },
        exists: async (path) => files.has(path),
        stat: async (path) => { if (!files.has(path)) throw new Error('ENOENT'); return { kind: 'file' as const, size: 1, mtimeMs: 7 } },
      },
      process: { run: async (argv) => { ran.push([...argv]); return { exitCode: 0, stdout: '', stderr: '' } } },
      clock: { sleep: async () => undefined, after: () => undefined, now: async () => 0, every: () => ({ cancel: () => undefined }) },
    })
    await io.write('/j/b.json', 'B')
    assert.equal(await io.read('/j/b.json'), 'B')
    assert.equal(await io.read('/j/none.json'), undefined)
    assert.equal(await io.mtimeMs('/j/a.json'), 7)
    assert.equal(await io.mtimeMs('/j/none.json'), undefined)
    assert.deepEqual(await io.list('/j'), ['a.json', 'b.json'])
    assert.deepEqual(await io.list('/none'), [])
    await io.run(['mv', 'a', 'b'])
    await io.sleep(1)
    assert.deepEqual(ran, [['mv', 'a', 'b']])
    assert.notEqual(io.tag(), io.tag())
    assert.equal(typeof io.now(), 'number')
  })

  it('starts its children in the root, the session\'s working directory perhaps removed', async () => {
    const at: (string | undefined)[] = []
    const io = journalIoOf({
      fs: { write: async () => undefined, read: async () => '', list: async () => [], exists: async () => false, stat: async () => ({ kind: 'file' as const, size: 1, isLink: false, mtimeMs: 0 }) },
      process: { run: async (_argv, init) => { at.push(init?.cwd); return { exitCode: 0, stdout: '', stderr: '' } } },
      clock: { sleep: async () => undefined, after: () => undefined, now: async () => 0, every: () => ({ cancel: () => undefined }) },
    })
    await io.run(['mv', '/j/a.tmp', '/j/a.json'])
    assert.deepEqual(at, ['/'])
  })

  it('writes over no fold it cannot read, and drops no event it could not count', async () => {
    const dir = join(scratch(), 'journal')
    mkdirSync(dir, { recursive: true })
    const fold = join(dir, JOURNAL_FOLD_FILE)
    writeFileSync(fold, foldedText([{ signature: 'earlier', week: '2026-08-03', count: 7 }]))
    const old = eventAt(aged(100))
    writeFileSync(join(dir, journalFileOf(old.id)), JSON.stringify(old))
    const real = realIo()
    const io = journalIoOf({
      fs: {
        write: real.write,
        read: async path => { if (path === fold) throw new Error(`EACCES: ${path}`); return readFileSync(path, 'utf8') },
        list: async path => readdirSync(path).map(name => ({ name, kind: 'file' as const, size: 1, isLink: false })),
        exists: async path => existsSync(path),
        stat: async () => ({ kind: 'file' as const, size: 1, mtimeMs: 0 }),
      },
      process: { run: async argv => ({ stdout: '', stderr: '', ...(await real.run(argv)) }) },
      clock: { sleep: async () => undefined, after: () => undefined, now: async () => 0, every: () => ({ cancel: () => undefined }) },
    })
    await assert.rejects(appendEventOver(io, dir, eventAt(NOW), NOW, true), /EACCES/)
    assert.equal(parseFold(readFileSync(fold, 'utf8'))?.counts[0]?.count, 7)
    assert.ok(readdirSync(dir).includes(journalFileOf(old.id)))
  })
})
