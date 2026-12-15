// What an auditor's spawn records of its watch (iterm_agent.py, `remember_watch`), read by the
// module's auditor-watch.ts: the whole spawn run with the terminal stubbed under it, the record
// read on the tty the auditor's host runs on.
import '../../../core/test-tmp.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
// The tty the auditor's host is given, and the tab's that shows it where it has a home of its own.
const HOST = '/dev/ttys960'
const TAB = '/dev/ttys950'
const CALLER = '/dev/ttys900'

/*
 * `spawn <words>` from a caller on CALLER, with no terminal: `placed` is `window`, the auditor a
 * window of its orchestrator's home, or `home`, in a home of its own shown by a tab. `ps` is the
 * process table the names are read on, `earlier` the watch records left before the spawn.
 */
function spawnAuditor(placed: 'window' | 'home', words: readonly string[], ps: readonly string[], earlier: Record<string, object> = {}): (tty: string) => unknown {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'watch-record-')))
  const state = join(work, 'state')
  for (const dir of [join(state, 'auditors'), join(work, 'config'), join(work, 'projects', 'p'), join(work, 'tmux')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(work, 'ps.txt'), `${ps.join('\n')}\n`)
  writeFileSync(join(work, 'trust.json'), JSON.stringify({ projects: { [work]: { hasTrustDialogAccepted: true } } }))
  writeFileSync(join(work, 'projects', 'p', 's-caller.jsonl'), `${JSON.stringify({ type: 'api-request', sessionId: 's-caller', querySource: 'repl_main_thread', params: { model: 'a-model', output_config: { effort: 'high' } } })}\n`)
  // The session a wake resumes: its transcript is there.
  writeFileSync(join(work, 'projects', 'p', 's-aud.jsonl'), `${JSON.stringify({ type: 'api-request', sessionId: 's-aud', querySource: 'repl_main_thread', params: { model: 'a-model', output_config: { effort: 'high' } } })}\n`)
  for (const [tty, record] of Object.entries(earlier)) writeFileSync(join(state, 'auditors', `${tty}.watch.json`), JSON.stringify(record))
  const probe = [
    'import sys, iterm_agent as m',
    `HOST, TAB = '${HOST}', '${TAB}'`,
    'm.run = lambda fn: {"probe": True, "ids": ("sess-aud", "tab-aud"), "owner": "S-ME"}.get(fn.__name__)',
    'm.repair_auditor_place = lambda auditor, audited, term=None: ("", 0)',
    'm.make_home = lambda socket, title, cwd, program, what: HOST',
    'm.open_home_tab = lambda socket, title, anchor, what, place=None: (TAB, {"terminal": m.ITERM})',
    'm.open_audit_window = lambda *a: (HOST, "")',
    `m.audited_home = lambda anchor, own: (${placed === 'window' ? '"orch-0"' : '""'}, "")`,
    'm.apply_chain_plan = lambda *a: None',
    'm.cmd_spawn(m.args_from_line("spawn", sys.argv[1:]))',
  ].join('\n')
  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'], HOME: work, CLAUDE_CONFIG_DIR: join(work, 'config'), CLAUDE_CODE_SESSION_ID: 's-caller',
    ORCHESTRATOR_STATE_DIR: state, ORCHESTRATOR_PROJECTS_DIR: join(work, 'projects'), ORCHESTRATOR_PS_TABLE: join(work, 'ps.txt'),
    ORCHESTRATOR_TRUST_FILE: join(work, 'trust.json'), ORCHESTRATOR_HOST_CLI: 'hostcli', ORCHESTRATOR_LOGIN_SHELL: '/bin/sh',
    ORCHESTRATOR_SELF_TTY: CALLER, ORCHESTRATOR_SELF_ID: 'S-ME', ORCHESTRATOR_BACKEND: 'api',
    TMUX_TMPDIR: join(work, 'tmux'), ORCHESTRATOR_TEST_TMUX_ROOT: work, PYTHONPATH: HERE, ORCHESTRATOR_ADAPTER_NODE: process.execPath,
  }
  const done = spawnSync('python3', ['-c', probe, '--dir', work, '--prompt', 'p', '--no-verify', ...words], { env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`)
  assert.match(done.stdout, new RegExp(`^${HOST}$`, 'm'))
  return tty => {
    const path = join(state, 'auditors', `${tty.split('/').at(-1)}.watch.json`)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
  }
}

const AUDITOR = ['--auditor', '--trust', '--title', 'Audit: tm']
const orchestrator = (tty: string, name = 'Orch: belt'): string => `${tty} hostcli --name ${name}`

describe('the watch an auditor\'s spawn records', () => {
  it('names the caller\'s orchestration, without its reference, for a window of its home', () => {
    const read = spawnAuditor('window', AUDITOR, [orchestrator(CALLER, 'Orch: belt [a1b2c3]')])
    assert.deepEqual(read(HOST), { tty: HOST, audited: 'Orch: belt', auditor: 'Audit: tm' })
  })

  it('is keyed by the host\'s tty, never by the tab\'s that shows a home of its own', () => {
    const read = spawnAuditor('home', AUDITOR, [orchestrator(CALLER)])
    assert.deepEqual(read(HOST), { tty: HOST, audited: 'Orch: belt', auditor: 'Audit: tm' })
    assert.equal(read(TAB), undefined)
  })

  it('reads the orchestrator on the tty --of names, not the caller\'s', () => {
    const read = spawnAuditor('window', [...AUDITOR, '--of', '/dev/ttys555'], [orchestrator(CALLER, 'Coord: general'), orchestrator('/dev/ttys555', 'Orch: hull')])
    assert.deepEqual(read(HOST), { tty: HOST, audited: 'Orch: hull', auditor: 'Audit: tm' })
  })

  it('watches nothing where no orchestrator runs, and replaces what an earlier audit left on the tty', () => {
    const earlier = { ttys960: { tty: HOST, audited: 'Orch: former', stopped: '2026-11-30T10:00:00.000Z' } }
    const read = spawnAuditor('window', AUDITOR, [orchestrator(CALLER, 'Agent: belt-p3')], earlier)
    assert.deepEqual(read(HOST), { tty: HOST })
  })

  it('keeps the operator\'s stop when the auditor\'s session is resumed, on whatever tty, and takes no other auditor\'s', () => {
    const resumed = [...AUDITOR, '--of', '/dev/ttys555', '--resume', 's-aud']
    const woken = [orchestrator(CALLER, 'Coord: general'), orchestrator('/dev/ttys555')]
    const stop = '2026-12-01T09:00:00.000Z'
    const earlier = { ttys930: { tty: '/dev/ttys930', audited: 'Orch: belt', auditor: 'Audit: tm', stopped: stop }, ttys931: { tty: '/dev/ttys931', audited: 'Orch: belt', auditor: 'Audit: other' } }
    assert.deepEqual(spawnAuditor('window', resumed, woken, earlier)(HOST), { tty: HOST, audited: 'Orch: belt', auditor: 'Audit: tm', stopped: stop })
    // A fresh audit of the same name starts watching; another auditor's stop, or another orchestrator's, is not its own.
    assert.deepEqual(spawnAuditor('window', AUDITOR, [orchestrator(CALLER)], earlier)(HOST), { tty: HOST, audited: 'Orch: belt', auditor: 'Audit: tm' })
    const others = { ttys930: { tty: '/dev/ttys930', audited: 'Orch: belt', auditor: 'Audit: other', stopped: stop }, ttys931: { tty: '/dev/ttys931', audited: 'Orch: hull', auditor: 'Audit: tm', stopped: stop } }
    assert.deepEqual(spawnAuditor('window', resumed, woken, others)(HOST), { tty: HOST, audited: 'Orch: belt', auditor: 'Audit: tm' })
  })

  it('keeps whom a resumed auditor audited, its name and the operator\'s stop, when its orchestrator\'s name is not read yet', () => {
    // After a restart the orchestrator --of names is not up, or not named yet: no orchestrator is read on its tty.
    const resumed = [...AUDITOR, '--of', '/dev/ttys555', '--resume', 's-aud']
    const coordinator = [orchestrator(CALLER, 'Coord: general')]
    const stop = '2026-12-01T09:00:00.000Z'
    const earlier = { ttys930: { tty: '/dev/ttys930', audited: 'Orch: belt', auditor: 'Audit: tm', stopped: stop }, ttys931: { tty: '/dev/ttys931', audited: 'Orch: hull', auditor: 'Audit: other' } }
    assert.deepEqual(spawnAuditor('window', resumed, coordinator, earlier)(HOST), { tty: HOST, audited: 'Orch: belt', auditor: 'Audit: tm', stopped: stop })
    // A fresh audit of the same name, with no orchestrator to read, watches nothing.
    assert.deepEqual(spawnAuditor('window', AUDITOR, [orchestrator(CALLER, 'Agent: belt-p3')], earlier)(HOST), { tty: HOST })
  })

  it('goes to an auditor\'s successor from its predecessor\'s record, the operator\'s stop with it', () => {
    const successor = ['--successor', '--trust']
    const watching = spawnAuditor('home', successor, [orchestrator(CALLER, 'Audit: tm')], { ttys900: { tty: CALLER, audited: 'Orch: belt' } })
    assert.deepEqual(watching(HOST), { tty: HOST, audited: 'Orch: belt' })
    const stopped = spawnAuditor('home', successor, [orchestrator(CALLER, 'Audit: tm')], { ttys900: { tty: CALLER, audited: 'Orch: belt', stopped: '2026-12-01T09:00:00.000Z' } })
    assert.deepEqual(stopped(HOST), { tty: HOST, audited: 'Orch: belt', stopped: '2026-12-01T09:00:00.000Z' })
    const none = spawnAuditor('home', successor, [orchestrator(CALLER, 'Audit: tm')])
    assert.deepEqual(none(HOST), { tty: HOST })
  })
})
