// hooks/tests/auditor-watch.test.ts
// The operator's stop of an auditor's watch: `/orchestrator:audit-stop` answered by the module,
// written on his typed command in the auditor's tab alone.
import { expect, test } from 'claude-code/testing'
import { register as registerAuditorWatch } from '../auditor-watch.ts'
import { register as registerAll } from '../register.ts'
import { watchedIn } from '../stop-gate.ts'
import { disk, lockRun, logLineOf } from './fakes.ts'
import { capture, hooksOn, hostOf } from '../../core/capture.ts'
import { fieldsOf, type Events, type Host, type Noun } from '../../core/host.ts'

type World = Host<Noun>
type Run = Events['command.run']

const HOME = '/tmp/h'
const DATA = `${HOME}/.claude/claude-orchestrator`
const WATCH = `${DATA}/auditors/ttys001.watch.json`
const WATCHING = '{"tty":"/dev/ttys001","audited":"Orch: belt"}'
const MARKED = '---\ninstalled-by: claude-orchestrator\n---\nbody\n'

// A session launched as `name`, on ttys001.
function session(name: string, files: Record<string, string> = {}): { dollar: World; files: Map<string, string> } {
  const store = disk(new Map(Object.entries(files)))
  const env: Readonly<Record<string, string>> = { HOME, ORCHESTRATOR_HOST_CLI: 'hostcli' }
  const dollar = hostOf({
    plugin: store.plugin,
    session: { id: async () => 'a1b2c3' },
    env: { get: async (key: string) => env[key] },
    fs: { ...store.fs, list: async () => [], exists: async (path: string) => store.files.has(path) },
    clock: store.clock,
    process: {
      run: async (argv: readonly string[]) => {
        if (logLineOf(argv) !== null) return { exitCode: 0, stdout: '', stderr: '' }
        const lock = lockRun(argv, store.files)
        if (lock !== null) return lock
        if (argv[0] === 'sh') return { exitCode: 0, stdout: '123 ttys001\n', stderr: '' }
        if (argv[0] === 'ps' && argv[1] === '-t') return { exitCode: 0, stdout: `  501 hostcli --name ${name}\n`, stderr: '' }
        if (argv[0] === 'ps') return { exitCode: 0, stdout: '1 ??\n', stderr: '' }
        return store.process.run(argv)
      },
    },
  })
  return { dollar, files: store.files }
}

const hooks = () => hooksOn(capture<World>(on => registerAuditorWatch(on)), 'command.run')

// A run of the command in the form `command`, from the channel `kind`; `passed` when it ran the markdown command beneath.
async function run(dollar: World, kind: string, command = 'orchestrator:audit-stop') {
  const hook = hooks().find(h => h.matcher?.['command'] === command)!
  const e = { command, args: '', origin: { kind } } as Run
  const out = fieldsOf(await hook.handler(dollar, e, async () => ({ passed: true }))) ?? {}
  return { text: String(out['text'] ?? ''), context: out['context'], passed: out['passed'] === true }
}

const stoppedIn = (files: Map<string, string>) => fieldsOf(JSON.parse(files.get(WATCH) ?? '{}'))?.['stopped']

test('the stop is hooked on every form of the command', () => {
  expect(hooks().map(h => h.matcher?.['command'])).toEqual(['orchestrator:orchestrator-audit-stop', 'orchestrator:audit-stop', 'orchestrator-audit-stop'])
})

test('the module mounts the stop: each form of the command is answered by it, not by the command\'s text', () => {
  const mounted = hooksOn(capture<World>(on => registerAll(on as never)), 'command.run').map(h => h.matcher?.['command'])
  for (const form of ['orchestrator:orchestrator-audit-stop', 'orchestrator:audit-stop', 'orchestrator-audit-stop']) expect(mounted).toContain(form)
})

test('the command the operator types stops the watch, the record kept', async () => {
  for (const kind of ['composer', 'bridge']) {
    const { dollar, files } = session('Audit: belt', { [WATCH]: WATCHING })
    expect(watchedIn(files.get(WATCH)!)).toBe('Orch: belt')
    const answer = await run(dollar, kind)
    expect(answer.text).toBe('The watch of Orch: belt is stopped.')
    expect(answer.context).toEqual(['The operator stopped your watch of Orch: belt: end any command you left running for it.'])
    expect(JSON.parse(files.get(WATCH)!)).toEqual({ tty: '/dev/ttys001', audited: 'Orch: belt', stopped: String(stoppedIn(files)) })
    expect(String(stoppedIn(files))).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(watchedIn(files.get(WATCH)!)).toBeNull()
  }
})

test('a second stop says when the first was made, and writes nothing', async () => {
  const first = '{"tty":"/dev/ttys001","audited":"Orch: belt","stopped":"2026-12-01T09:00:00.000Z"}'
  const { dollar, files } = session('Audit: belt', { [WATCH]: first })
  expect((await run(dollar, 'composer')).text).toBe('The watch of Orch: belt was already stopped, at 2026-12-01T09:00:00.000Z.')
  expect(files.get(WATCH)).toBe(first)
})

test('a run the operator did not type stops nothing', async () => {
  for (const kind of ['plugin', 'peer', 'sdk', '']) {
    const { dollar, files } = session('Audit: belt', { [WATCH]: WATCHING })
    expect((await run(dollar, kind)).text).toContain('Nothing stopped')
    expect(files.get(WATCH)).toBe(WATCHING)
  }
})

test('typed outside an auditor\'s tab, or by an auditor that watches no orchestrator, it stops nothing', async () => {
  const elsewhere = session('Orch: belt', { [WATCH]: WATCHING })
  expect((await run(elsewhere.dollar, 'composer')).text).toContain('in the tab of the auditor')
  expect(elsewhere.files.get(WATCH)).toBe(WATCHING)
  for (const record of ['{"tty":"/dev/ttys001"}', 'torn', undefined]) {
    const { dollar, files } = session('Audit: belt', record === undefined ? {} : { [WATCH]: record })
    expect((await run(dollar, 'composer')).text).toBe('Nothing stopped: this auditor watches no orchestrator.')
    expect(files.get(WATCH)).toBe(record)
  }
})

test('the operator\'s own command of the short name runs as he wrote it; the plugin\'s copy stops the watch', async () => {
  const own = session('Audit: belt', { [WATCH]: WATCHING, [`${HOME}/.claude/commands/orchestrator-audit-stop.md`]: '---\ndescription: mine\n---\n' })
  expect((await run(own.dollar, 'composer', 'orchestrator-audit-stop')).passed).toBe(true)
  expect(own.files.get(WATCH)).toBe(WATCHING)
  const copy = session('Audit: belt', { [WATCH]: WATCHING, [`${HOME}/.claude/commands/orchestrator-audit-stop.md`]: MARKED })
  expect((await run(copy.dollar, 'composer', 'orchestrator-audit-stop')).passed).toBe(false)
  expect(typeof stoppedIn(copy.files)).toBe('string')
})
