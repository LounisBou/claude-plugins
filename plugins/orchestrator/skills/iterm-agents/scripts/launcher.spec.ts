import '../../../core/test-tmp.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseLauncherArgs } from '../../../core/launcher.ts'
import { DATA_ROOT_FILE, DATA_ROOT_VERSION } from '../../../core/orchestration.ts'
import type { RowDeps } from './agent-row.ts'
import { spawnRefusal } from '../../../hooks/mem-watch.ts'
import { adapterDir, adapterNode, main, prepDeps, requestOf, rowDeps, runAdapter } from './launcher.ts'

const io = (): { out: string[]; err: string[]; io: { out: (t: string) => void; err: (t: string) => void } } => {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: t => out.push(t), err: t => err.push(t) } }
}

describe('the launcher entry', () => {
  it('reads a line into the request core\'s set makes', () => {
    assert.deepEqual(requestOf(['close', '--tty', '/dev/ttys1']), { request: parseLauncherArgs('close', ['--tty', '/dev/ttys1']) })
  })

  it('says a refusal with ERROR and 1, a malformed line as the parser does and 2', () => {
    assert.deepEqual(requestOf(['spawn', '--odd']), { said: 'ERROR: spawn: unknown option --odd', code: 1 })
    assert.deepEqual(requestOf(['spawn', '--title']), { said: 'spawn: error: argument --title: expected one argument', code: 2 })
    assert.deepEqual(requestOf([]), { said: `ERROR: ${'usage: iterm-agent.sh {list|spawn|verify|screen|resolve-tier|pair|close|move|rotate|trust|tools|home|home-release|takeover|bench-open} [options] (see header)'}`, code: 1 })
  })

  it('refuses a rotation whose spawn words are malformed in the rotation\'s words', () => {
    assert.deepEqual(requestOf(['rotate', '--old-tty', '/dev/ttys1', '--tier']), {
      said: "ERROR: rotate: refused: the spawn's options cannot be read (argument --tier: expected one argument): nothing was spawned", code: 1,
    })
  })

  it('prints the request when asked, and says a refusal without running anything', async () => {
    const shown = io()
    assert.equal(await main(['pair'], { ORCHESTRATOR_PRINT_REQUEST: '1' }, shown.io), 0)
    assert.deepEqual(JSON.parse(shown.out[0] ?? ''), { version: 1, command: 'pair', options: {}, words: [] })
    const refused = io()
    assert.equal(await main(['pair', 'x'], {}, refused.io), 1)
    assert.match(refused.err[0] ?? '', /^ERROR: pair: takes no argument/)
  })

  it('reads the files a spawn names from this process, and refuses a spawn before running anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launcher-'))
    writeFileSync(join(dir, 'f'), '')
    const shown = io()
    const deps = prepDeps({}, shown.io)
    assert.deepEqual([deps.isDir(dir), deps.isFile(dir), deps.isFile(join(dir, 'f')), deps.isDir(join(dir, 'none'))], [true, false, true, false])
    deps.warn('w')
    assert.deepEqual(shown.err, ['w\n'])
    const refused = io()
    assert.equal(await main(['spawn', '--dir', dir], {}, refused.io), 1)
    assert.deepEqual(refused.err, ["ERROR: spawn: refused: no startup prompt: the host writes no transcript before a first prompt, so the session's mode cannot be read; give the brief with --prompt or --prompt-file\n"])
  })

  it('hands the adapter the request and answers its exit code, or a signal\'s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launcher-'))
    const adapter = join(dir, 'adapter.sh')
    writeFileSync(adapter, 'printf "%s|%s" "$1" "$2" > "$(dirname "$0")/got"\n[ "$2" = kill ] && kill -TERM $$\nexit 3\n')
    const request = parseLauncherArgs('list', [])
    assert.equal(await runAdapter('/bin/sh', request, adapter), 3)
    assert.equal(readFileSync(join(dir, 'got'), 'utf8'), `--request|${JSON.stringify(request)}`)
    writeFileSync(adapter, 'kill -TERM $$\n')
    assert.equal(await runAdapter('/bin/sh', request, adapter), 128 + 15)
    assert.equal(await runAdapter(join(dir, 'no-such-python'), request, adapter), 1)
  })

  // Seen 2026-12-02: a session born before `brew upgrade node` kept a Cellar path the upgrade removed, and every spawn failed.
  it('hands the adapter the inherited node while it exists, else this process\'s', () => {
    const here = new Set(['/opt/node/26.14/bin/node'])
    const exists = (path: string): boolean => here.has(path)
    assert.equal(adapterNode('/opt/node/26.14/bin/node', '/self/node', exists), '/opt/node/26.14/bin/node')
    assert.equal(adapterNode('/opt/node/26.8/bin/node', '/self/node', exists), '/self/node')
    assert.equal(adapterNode(undefined, '/self/node', exists), '/self/node')
    assert.equal(adapterNode('', '/self/node', exists), '/self/node')
  })

  // Seen 2026-12-14: a session carrying the deployed copy's ORCHESTRATOR_ADAPTER_DIR ran the specs on the deployed scripts.
  it('takes the adapter directory the caller names only when it is this very directory', () => {
    const real = (path: string): string => (path === '/link/scripts' ? '/repo/scripts' : path)
    assert.equal(adapterDir('/link/scripts', '/repo/scripts', real), '/link/scripts')
    assert.equal(adapterDir('/deployed/scripts', '/repo/scripts', real), '/repo/scripts')
    assert.equal(adapterDir(undefined, '/repo/scripts', real), '/repo/scripts')
    assert.equal(adapterDir('', '/repo/scripts', real), '/repo/scripts')
  })

  it('puts the agent a spawn launched on its row once the adapter succeeded, and only then', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launcher-'))
    const brief = join(dir, 'brief.md')
    writeFileSync(brief, 'Row: 355 X: y\n')
    writeFileSync(join(dir, 'record.jsonl'), '{"id":355,"state":"open"}\n')
    const state = join(dir, 'state')
    mkdirSync(join(state, 'records'), { recursive: true })
    writeFileSync(join(state, 'records', 'sess'), `${join(dir, 'record.jsonl')}\n`)
    const env = { CLAUDE_CODE_SESSION_ID: 'sess', ORCHESTRATOR_STATE_DIR: state }
    const line = ['spawn', '--dir', dir, '--model', 'm', '--effort', 'low', '--title', 'Agent: a', '--brief', brief, '--orchestrator', 'Orch: o']
    const said: string[][] = []
    const row = { ...rowDeps(env, io().io), run: async (argv: readonly string[]) => (said.push([...argv]), { status: 0, stdout: '', stderr: '' }) } as RowDeps
    const ok = async (): Promise<number> => 0
    assert.equal(await main(line, env, io().io, prepDeps(env, io().io), ok, row), 0)
    assert.deepEqual(said.map(argv => argv.slice(2)), [['agent', join(dir, 'record.jsonl'), '355', 'Agent: a', '--setting', 'model=m', '--setting', 'effort=low', '--setting', 'permission_mode=auto', '--setting', 'compact_window=300000']])
    said.length = 0
    assert.equal(await main(line, env, io().io, prepDeps(env, io().io), async () => 3, row), 3)
    assert.equal(await main(line, { ...env, ORCHESTRATOR_DRY_RUN: '1' }, io().io, prepDeps(env, io().io), ok, row), 0)
    assert.deepEqual(said, [])
  })

  it('writes the launcher\'s ledger lines in the hooks module\'s own log, in the data root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launcher-'))
    const config = join(dir, 'config')
    mkdirSync(join(config, 'claude-orchestrator'), { recursive: true })
    writeFileSync(join(config, 'claude-orchestrator', DATA_ROOT_FILE), JSON.stringify({ version: DATA_ROOT_VERSION, dir: join(dir, 'data') }))
    await rowDeps({ CLAUDE_CONFIG_DIR: config }, io().io).log('acme/app#86 attached to Agent: a')
    await rowDeps({ CLAUDE_CONFIG_DIR: config, ORCHESTRATOR_MODULE_DIR: join(dir, 'module') }, io().io).log('elsewhere')
    assert.match(readFileSync(join(dir, 'data', 'hooks-module.log'), 'utf8'), /^\S+Z \| ledger \| acme\/app#86 attached to Agent: a\n$/)
    assert.match(readFileSync(join(dir, 'module', 'hooks-module.log'), 'utf8'), / \| ledger \| elsewhere\n$/)
  })

  it('refuses a resumed spawn at critical memory pressure before the adapter, naming the figures and each process by its executable, its session or its directory', async () => {
    const probe = {
      config: '/config', machine: 'box',
      run: async (argv: readonly string[]) => ({
        code: 0,
        stdout: argv[0] === 'sysctl' ? '4\ntotal = 2048,00M  used = 1536,00M  free = 512,00M  (encrypted)\n25769803776\n'
          : argv[0] === 'ps' ? '  90     1    1744 10:00 node\n  80    70 1048576 10:00 node\n  70     1  204800 10:00 hostcli\n'
            : argv[0] === 'top' ? 'Processes: 3 total\n\nPID    MEM\n90     9216M+\n' : 'p90\nn/work/checkout-a\n',
      }),
      read: async (path: string) => (path === '/config/sessions/70.json' ? JSON.stringify({ name: 'Orch: Acme' }) : null),
    }
    let adapted = false
    const shown = io()
    const code = await main(['spawn', '--resume', 'abc'], {}, shown.io, prepDeps({}, shown.io), async () => { adapted = true; return 0 }, undefined,
      command => spawnRefusal(command, {}, probe))
    assert.equal(code, 1)
    assert.equal(adapted, false)
    assert.equal(shown.err.join(''), 'ERROR: spawn: refused: memory on box: pressure level 4 (alert at 4, refused at 4), swap used 1.5 GiB (alert at 8.0 GiB, refused at 12.0 GiB, provisional) of 24.0 GiB memory.'
      + ' biggest: 90 node 9.0 GiB, no session, in /work/checkout-a; 80 node 1.0 GiB, session « Orch: Acme »; 70 hostcli 0.2 GiB, session « Orch: Acme ».'
      + ' Nothing was spawned: end or wait for the processes named, then run the same command again; the operator is pushed.\n')
  })
})

describe('resume-line', () => {
  /** A live session as the launcher spawned it: the host's record of it, its words and its environment. */
  function spawned(cwd?: string): { work: string; env: NodeJS.ProcessEnv } {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'resume-line-')))
    const config = join(work, 'config')
    mkdirSync(join(config, 'sessions'), { recursive: true })
    mkdirSync(join(work, 'tmux'))
    writeFileSync(join(config, 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId: 'sid-9', cwd: cwd ?? work, name: 'Orch: b' }))
    const words = ['/bin/hostcli', '--model', 'm', '--effort', 'low', '--disallowedTools', 'A', 'B', '--strict-mcp-config',
      '--mcp-config', '/m.json', '--permission-mode', 'auto', '--session-id', 'old-id', '--settings', '{"a":1}',
      'the first prompt', '--name', 'Orch: before', '--remote-control', 'Orch: b']
    return {
      work,
      env: {
        PATH: process.env['PATH'], HOME: work, ORCHESTRATOR_STATE_DIR: join(work, 'state'), ORCHESTRATOR_HOST_CLI: 'hostcli',
        TMUX_TMPDIR: join(work, 'tmux'), ORCHESTRATOR_TEST_TMUX_ROOT: work,
        ORCHESTRATOR_HOST_ARGV: JSON.stringify(words),
        ORCHESTRATOR_HOST_ENV: JSON.stringify([`CLAUDE_CONFIG_DIR=${config}`, 'ORCHESTRATOR_SPAWNED=1', 'SECRET=x']),
      },
    }
  }
  const resumeLine = (env: NodeJS.ProcessEnv) =>
    spawnSync('bash', [fileURLToPath(new URL('./iterm-agent.sh', import.meta.url)), 'resume-line', '--pid', '4242'], { env, encoding: 'utf8' })

  it("prints the line that resumes a spawned session with its directory, plan, marks, options and name", () => {
    const b = spawned()
    const done = resumeLine(b.env)
    assert.equal(done.status, 0, done.stderr)
    const line = done.stdout.trimEnd()
    assert.ok(line.startsWith(`cd ${b.work} && exec env CLAUDE_CONFIG_DIR=${b.work}/config ORCHESTRATOR_SPAWNED=1 hostcli '--model' m '--effort' low `), line)
    assert.ok(line.includes(` '--disallowedTools' A B '--strict-mcp-config' '--mcp-config' /m.json '--permission-mode' auto '--settings' '{"a":1}' '--remote-control' 'Orch: b' '--resume' sid-9 '`), line)
    assert.ok(line.endsWith(` '--name' 'Orch: b'`), line)
    assert.doesNotMatch(line, /SECRET|old-id|the first prompt|Orch: before|iTerm/)
  })

  it('refuses a session whose launch cannot be read, and says why', () => {
    const done = resumeLine(spawned('/no/such/directory').env)
    assert.equal(done.status, 1)
    assert.equal(done.stdout, '')
    assert.match(done.stderr, /^ERROR: resume-line: pid 4242: its launch, environment, session id or directory cannot be read/)
  })
})
