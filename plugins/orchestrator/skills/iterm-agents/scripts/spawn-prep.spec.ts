import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseLauncherArgs } from '../../../core/launcher.ts'
import { AUDIT_NAME_SHAPE, prepared, prepareSpawn, Refused, TITLE_SHAPE, type PrepDeps } from './spawn-prep.ts'

const deps = (over: Partial<PrepDeps> = {}): PrepDeps & { warned: string[]; ran: string[][] } => {
  const warned: string[] = []
  const ran: string[][] = []
  return {
    env: {}, cwd: '/c', lint: '/lint.sh', warned, ran, home: '/h',
    read: path => (path === '/h/.claude/claude-orchestrator/models.json' ? '{"light":"m-1-2/low"}' : null),
    isDir: path => path === '/w', isFile: path => path === 'b.md',
    run: async argv => {
      ran.push([...argv])
      return { status: 1, stdout: ' finding \n', stderr: '' }
    },
    warn: line => warned.push(line),
    ...over,
  }
}

const spawnOf = (...words: string[]) => parseLauncherArgs('spawn', ['--dir', '/w', ...words]).options

async function refusal(words: string[], over: Partial<PrepDeps> = {}): Promise<string> {
  try {
    await prepareSpawn(spawnOf(...words), deps(over))
  } catch (error) {
    if (error instanceof Refused) return error.message
    throw error
  }
  return 'prepared'
}

describe('a spawn prepared from its line', () => {
  it('lets a successor name no directory, which every other spawn owes', async () => {
    const bare = (...words: string[]) => prepareSpawn(parseLauncherArgs('spawn', [...words, '--prompt', 'p']).options, deps())
    await bare('--successor')
    await bare('--coordinator-successor', '--title', 'Coord: a')
    await assert.rejects(bare('--title', 'Work: a', '--model', 'm', '--effort', 'low'), /--dir is required/)
  })

  it('normalizes the title and the tool names', async () => {
    const o = await prepareSpawn(spawnOf('--title', 'Agent : a', '--keep-tool', ' X ', '--drop-tool', 'Y', '--prompt', 'p'), deps())
    assert.equal(o['title'], 'Agent: a')
    assert.deepEqual(o['keep_tool'], ['X'])
    assert.equal(o['brief_prompt'], '')
    assert.equal(o['start_brief'], '')
  })

  it('gives a `Work:` agent a 300000 compaction window when the line gives none, a review and every other role none', async () => {
    const window = async (title: string, ...words: string[]) =>
      (await prepareSpawn(spawnOf('--title', title, '--prompt', 'p', ...words), deps()))['compact_window']
    assert.deepEqual([await window('Work: a'), await window('Agent : a')], [300_000, 300_000])
    assert.equal(await window('Review: a'), 0)
    assert.equal(await window('Work: a', '--compact-window', '150000'), 150_000)
    assert.deepEqual([await window('Orch: a', '--successor'), await window('Audit: a', '--auditor'), await window('Coord: a', '--coordinator-successor')], [0, 0, 0])
  })

  it('builds the brief\'s prompt, and says the lint\'s findings', async () => {
    const d = deps()
    const o = await prepareSpawn(spawnOf('--title', 'Agent: a', '--brief', 'b.md', '--orchestrator', 'Orch: f'), d)
    assert.equal(o['brief_prompt'], 'Read and execute /c/b.md. Your orchestrator is Orch: f.')
    assert.equal(o['lint_verdict'], 'finding')
    assert.equal(o['start_brief'], '/c/b.md')
    assert.deepEqual(d.warned, ['spawn: warning: brief-lint found findings in /c/b.md', 'finding'])
    assert.equal(d.ran[0]?.at(-1), '/c/b.md')
  })

  it('reads a review brief handed in a hand-built « Read and execute » prompt as the session\'s brief, so its cost finds its row', async () => {
    const files: Record<string, string> = { '/b/review.md': '# app — review: x\nCost row: 4\n', '/b/plan.md': '# a plan\nRow: 4\n' }
    const brief = async (...words: string[]) =>
      (await prepareSpawn(spawnOf('--title', 'Review: a', ...words), deps({ read: path => files[path] ?? null })))['start_brief']
    assert.equal(await brief('--prompt', 'Read and execute /b/review.md.'), '/b/review.md')
    assert.equal(await brief('--prompt', 'Read and execute /b/review.md. Your orchestrator is Orch: f.'), '/b/review.md')
    assert.equal(await brief('--prompt', 'Read and execute /b/gone.md.'), '')
    // Only a review's brief: a plan or a phase brief handed this way binds no row.
    assert.equal(await brief('--prompt', 'Read and execute /b/plan.md.'), '')
    assert.equal(await brief('--prompt', 'Record your pass, then read and execute /b/review.md.'), '')
    // A resumed session keeps the brief it started on: a later order is not one.
    assert.equal(await brief('--resume', 'abc-1', '--prompt', 'Read and execute /b/review.md.'), '')
  })

  it('refuses each line that cannot be launched, in the order a reader meets them', async () => {
    const cases: [string[], RegExp][] = [
      [['--keep-tool', ' '], /--keep-tool needs a tool name/],
      [['--keep-tool', 'X', '--drop-tool', 'X'], /'X' is given to both/],
      [['--left-of', 'a', '--right-of', 'b'], /mutually exclusive/],
      [['--resident', '--successor'], /--resident marks a worker/],
      [['--coordinator-successor', '--tier', 'deep'], /--tier is not a coordinator-successor's/],
      [['--coordinator-successor'], /needs --title "Coord: <subject>"/],
      [['--coordinator-successor', '--title', 'Coord:  x'], /the coordinator's title reads/],
      [['--title', 'Coord: c'], /a "Coord:" title is the coordinator's/],
      [['--wake', '--tier', 'deep'], /--tier is not a wake's/],
      [['--no-tab', '--title', 'Work: x'], /--no-tab goes with --wake or --open/],
      [['--wake', '--title', 'Orch: w [ab1]'], /--wake needs the recorded name/],
      [['--wake', '--title', 'Orch: w', '--model', 'm'], /--wake takes the recorded model/],
      [['--successor', '--resume', 'x'], /--resume is a wake's or a closed session's/],
      [['--wake', '--title', 'Orch: w', '--resume', 'a b'], /--resume needs a session id/],
      [['--open', '--title', 'Orch: o', '--plan', '3'], /--plan is 1, 2 or auto/],
      [['--plan', '2'], /--plan routes an orchestrator at its birth/],
      [['--open', '--brief', 'b'], /--brief is not an opening's/],
      [['--open', '--model', 'm'], /an opening types the model/],
      [['--open', '--title', 'x'], /--open needs the new orchestrator's name/],
      [['--open', '--title', 'Orch: o', '--resume', 'x'], /--resume is a wake's or a closed session's/],
      [['--open', '--title-free', '--title', 'Work: x'], /with --title-free the name of a session of no role, got 'Work: x'/],
      [['--open', '--title-free', '--title', 'Orch: x'], /with --title-free the name of a session of no role/],
      [['--open', '--title-free', '--title', 'Audit neutre : x'], /with --title-free the name of a session of no role/],
      [['--open', '--title-free'], /with --title-free the name of a session of no role, got ''/],
      [['--auditor', '--tier', 'deep'], /--tier is not an auditor's/],
      [['--auditor', '--of', 'x'], /--of names the audited orchestrator's tty/],
      [['--auditor', '--model', 'm'], /an auditor takes --model and --effort together/],
      [['--auditor'], /--auditor needs --title/],
      [['--auditor', '--title', 'Agent: a'], /an auditor's title reads/],
      [['--of', 'self'], /it is an auditor's, with --auditor/],
      [['--title', 'Audit neutre : x'], /an audit title is an auditor's/],
      [['--successor', '--left-of', 'a'], /--successor names its own anchor/],
      [['--successor', '--title-free'], /a successor is named after its caller/],
      [['--title', 'Orch: o', '--left-of', 'a'], /an orchestrator's title is a successor's/],
      [['--title', 'Orch: o'], /an orchestrator's tab is opened only/],
      [['--prompt', 'p', '--prompt-file', 'f'], /--prompt and --prompt-file are exclusive/],
      [['--successor', '--brief', 'b.md'], /--successor takes its prompt, not --brief/],
      [['--brief', 'b.md', '--prompt', 'p'], /--brief and --prompt\/--prompt-file/],
      [['--brief', 'b.md'], /--brief without --orchestrator/],
      [['--brief', 'nope.md', '--orchestrator', 'o'], /brief not found: nope.md/],
      [[], /no startup prompt/],
      [['--prompt', 'p', '--tier', 'deep', '--model', 'm'], /--tier and --model are mutually exclusive/],
      [['--prompt', 'p', '--inherit-model', '--tier', 'deep'], /--inherit-model is exclusive/],
      [['--prompt', 'p', '--inherit-model', '--effort', 'low'], /drop --effort/],
      [['--prompt', 'p', '--effort', 'huge'], /unknown effort: huge/],
    ]
    for (const [words, expected] of cases) assert.match(await refusal(words), expected, words.join(' '))
    assert.match(await refusal(['--open', '--title', 'Orch: o'], { env: { ORCHESTRATOR_SELF_TTY: '/dev/ttys1' } }), /--open reads its caller/)
    assert.equal(await refusal(['--title', 'Agent: a', '--tier', 'light', '--prompt', 'p', '--resume', 'abc-123']), 'prepared')
    assert.match(await refusal(['--title', 'Agent: a', '--prompt', 'p', '--resume', 'a b']), /--resume needs a session id/)
    // A closed agent's resume may name its plan, and its tier is not bound: the transcript's pair is its own.
    assert.equal(await refusal(['--title', 'Agent: a', '--prompt', 'p', '--resume', 'abc-123', '--plan', '2']), 'prepared')
    assert.match(await refusal(['--title', 'Agent: a', '--prompt', 'p', '--plan', '2']), /--plan routes an orchestrator at its birth/)
    // ...but a tier it names is read all the same: an unbound or unknown one is refused, a resume's included.
    assert.match(await refusal(['--title', 'Agent: a', '--tier', 'deepest', '--prompt', 'p', '--resume', 'abc-123']), /unknown tier: deepest/)
    assert.match(await refusal(['--title', 'Agent: a', '--tier', 'deep', '--prompt', 'p', '--resume', 'abc-123']), /tier deep is not bound .* in the tier map \/h\/\.claude\/claude-orchestrator\/models\.json/)
    assert.match(await refusal(['--prompt', 'p', '--tier', 'deep']), /tier deep is not bound/)
    assert.equal(await refusal(['--prompt', 'p', '--model', 'm', '--effort', 'low']), 'prepared')
    // An auditor resumed at its orchestrator's wake: its session's own pair, its name as it was.
    const woken = ['--auditor', '--of', '/dev/ttys5', '--prompt', 'p', '--resume', 'abc-123']
    assert.equal(await refusal([...woken, '--title', 'Audit: a']), 'prepared')
    assert.equal(await refusal([...woken, '--title', 'Audit neutre : a']), 'prepared')
    assert.match(await refusal(['--auditor', '--title', 'Audit neutre : a', '--prompt', 'p']), /an auditor's title reads/)
    assert.match(await refusal(['--auditor', '--title', 'Audit: a', '--prompt', 'p', '--resume', 'abc-123']), /an auditor's with --of/)
    assert.match(await refusal([...woken, '--title', 'Audit: a', '--model', 'm', '--effort', 'low']), /runs on its session's own model and effort/)
    assert.match(await refusal(['--prompt', 'p'], { isDir: () => false }), /directory not found: \/w/)
    assert.equal(await refusal(['--prompt', 'p', '--tier', 'light']), 'prepared')
    assert.match(await refusal(['--prompt', 'p', '--tier', 'deepest']), /resolve-tier: unknown tier: deepest/)
    const d = deps()
    assert.deepEqual((await prepareSpawn(spawnOf('--prompt', 'p', '--tier', 'light'), d))['tier_bound'], ['m-1-2', 'low'])
    assert.match(d.warned[0] ?? '', /tier light is bound to the versioned identifier m-1-2, .* alias m instead/)
    assert.equal((await prepareSpawn(spawnOf('--prompt', 'p'), d))['tier_bound'], null)
  })

  it('opens a primary session of no role with --open --title-free, under the name the line gives', async () => {
    assert.equal(await refusal(['--open', '--title-free', '--title', 'Fable: migration', '--resume', 'abc-1', '--prompt', 'p']), 'prepared')
    const o = await prepareSpawn(spawnOf('--open', '--title-free', '--title', 'Fable: migration', '--prompt', 'p'), deps())
    assert.deepEqual([o['open_'], o['title_free'], o['title']], [true, true, 'Fable: migration'])
  })

  it('opens it beside the session --right-of names, by its tty alone, and never an orchestrator', async () => {
    const free = ['--open', '--title-free', '--title', 'Fable: x', '--prompt', 'p']
    assert.equal(await refusal([...free, '--right-of', '/dev/ttys004']), 'prepared')
    assert.match(await refusal([...free, '--right-of', 'self']), /--right-of is not an opening's/)
    assert.match(await refusal([...free, '--left-of', '/dev/ttys004']), /--left-of is not an opening's/)
    assert.match(await refusal(['--open', '--title', 'Orch: x', '--right-of', '/dev/ttys004', '--prompt', 'p']), /--right-of is not an opening's/)
  })

  it('takes back a session ended at rest with the command its line gave, whatever its name: one of no role, a reviewer, a worker', async () => {
    // The line of 2026-12-24, as its holder ran it and was refused: « --resume is a wake's or a worker's ».
    const line = (title: string) => ['--resume', 'f395bfc1-e540-4b48-93d6-89a5576e491f', '--title', title, '--prompt-file', 'f']
    for (const title of ["Fable: agents à l'arrêt", 'Review: app#12', 'Work: a']) {
      const o = await prepareSpawn(spawnOf(...line(title)), deps())
      // The name it had is the name it keeps, the role's shape or not.
      assert.deepEqual([o['title'], o['title_free']], [title, true], title)
    }
    assert.equal(await refusal([...line("Fable: agents à l'arrêt"), '--plan', '2']), 'prepared')
    // A name is still owed, and a fresh session's is still held to the shape.
    assert.equal((await prepareSpawn(spawnOf('--resume', 'abc-1', '--prompt', 'p'), deps()))['title_free'], false)
    assert.equal((await prepareSpawn(spawnOf('--title', 'Fable: a', '--prompt', 'p'), deps()))['title_free'], false)
    // A role's name is resumed by its own way in, as before.
    assert.match(await refusal(line('Orch: o')), /an orchestrator's tab is opened only/)
    assert.match(await refusal(line('Coord: c')), /a "Coord:" title is the coordinator's/)
    assert.match(await refusal(line('Audit: a')), /an audit title is an auditor's/)
    for (const [flag, title] of [['--open', 'Orch: o'], ['--coordinator-successor', 'Coord: c'], ['--successor', 'Orch: o']] as const) {
      assert.match(await refusal([...line(title), flag]), /--resume is a wake's or a closed session's/, flag)
    }
  })

  it('lets --plan route an auditor, the coordinator\'s successor, an orchestrator\'s successor and an auditor\'s own', async () => {
    const moved = (words: string[], env: Record<string, string> = {}): Promise<string> =>
      refusal([...words, '--prompt', 'p', '--plan', '2'], { env })
    const marked = { ORCHESTRATOR_AUDITOR: '1' }
    assert.equal(await moved(['--auditor', '--title', 'Audit: a']), 'prepared')
    assert.equal(await moved(['--coordinator-successor', '--title', 'Coord: c']), 'prepared')
    assert.equal(await moved(['--successor'], marked), 'prepared')
    assert.equal(await moved(['--successor', '--title', 'Orch: o'], marked), 'prepared')
    assert.equal(await refusal(['--successor', '--prompt', 'p', '--plan', '1']), 'prepared')
    assert.equal(await refusal(['--successor', '--prompt', 'p', '--plan', 'auto']), 'prepared')
    assert.match(await moved(['--title', 'Agent: a'], marked), /--plan routes an orchestrator at its birth/)
  })

  it('holds a title to the shape core names, and a read auditor\'s name to its qualified form', () => {
    assert.equal(TITLE_SHAPE.test('Agent: a'), true)
    assert.equal(TITLE_SHAPE.test('Audit: a'), false)
    assert.equal(TITLE_SHAPE.test('Agent: a\n'), false)
    assert.equal(AUDIT_NAME_SHAPE.test('Audit neutre : x'), true)
  })

  it('takes a Work: title wherever it takes an Agent: one', async () => {
    for (const title of ['Work: a', 'Work : a']) assert.equal((await prepareSpawn(spawnOf('--title', title, '--prompt', 'p'), deps()))['title'], 'Work: a', title)
    assert.equal(await refusal(['--title', 'Work: a', '--tier', 'light', '--prompt', 'p', '--resume', 'abc-123']), 'prepared')
    assert.equal(await refusal(['--title', 'Work: a', '--prompt', 'p', '--resume', 'abc-123', '--plan', '2']), 'prepared')
    assert.equal(TITLE_SHAPE.test('Work: a'), true)
    assert.equal(TITLE_SHAPE.test('Worker: a'), false)
  })

  it('reads a rotation\'s own refusals before its spawn\'s, and leaves other commands as they are', async () => {
    const rotation = async (words: string[]): Promise<string> => {
      try {
        await prepared(parseLauncherArgs('rotate', words), deps())
      } catch (error) {
        if (error instanceof Refused) return error.message
        throw error
      }
      return 'prepared'
    }
    assert.equal(await rotation(['--dir', '/w']), 'rotate: --old-tty is required')
    assert.match(await rotation(['--old-tty', 't', '--successor']), /--successor is not a rotation's/)
    assert.match(await rotation(['--old-tty', 't', '--no-verify']), /--no-verify is not a rotation's/)
    assert.equal(await rotation(['--old-tty', 't', '--odd']), 'spawn: unknown option --odd')
    assert.equal(await rotation(['--old-tty', 't', '--dir', '/w', '--prompt', 'p']), 'prepared')
    const done = await prepared(parseLauncherArgs('rotate', ['--old-tty', 't', '--dir', '/w', '--prompt', 'p', '--title', 'Agent : r']), deps())
    assert.equal(done.rest?.options['title'], 'Agent: r')
    assert.equal(done.rest?.unknown, undefined)
    const close = parseLauncherArgs('close', ['--tty', 't'])
    assert.equal(await prepared(close, deps()), close)
    assert.equal((await prepared(parseLauncherArgs('spawn', ['--dir', '/w', '--prompt', 'p']), deps())).options['compact_window'], 0)
  })
})
