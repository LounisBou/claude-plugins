import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import '../../../core/test-tmp.ts'
import { remoteKey } from '../../../hooks/remote-row.ts'
import { nodeHost } from './node-host.ts'
import { main } from './view-show.ts'

const NAME = 'Orch: far'
const SOCKET = 'orch-0a0b0c0d'

// A state directory holding the remote row `over` changes, its machine mapped, and a process table that shows `table`.
async function show(args: readonly string[], options: { over?: Record<string, unknown>; table?: string; session?: Record<string, unknown>; ran?: string[] } = {}): Promise<{ code: number; out: string[]; err: string[] }> {
  const root = mkdtempSync(join(tmpdir(), 'view-show-'))
  const row = {
    name: NAME, role: 'orchestrator', context_tokens: 1, context_percent: 1, window: 100, waiting: null, blocks: null, waiting_since: null,
    updated_at: new Date().toISOString(), machine: 'mini', repo: null, prs: [], held: null, account: null, agents: null, home: SOCKET, ...options.over,
  }
  mkdirSync(join(root, 'store', 'remote-rows'), { recursive: true })
  writeFileSync(join(root, 'store', remoteKey(NAME)), JSON.stringify(row))
  if (options.session) {
    mkdirSync(join(root, 'store', 'remote-sessions'), { recursive: true })
    writeFileSync(join(root, 'store', 'remote-sessions', 'mini.json'), JSON.stringify({ at: new Date().toISOString(), sessions: [options.session] }))
  }
  writeFileSync(join(root, 'remote-machines.json'), JSON.stringify({ version: 1, machines: { mini: 'me@mini' } }))
  const host = nodeHost(root, { HOME: root, ORCHESTRATOR_STATE_DIR: root, ORCHESTRATOR_MODULE_DIR: root })
  const table = (options.table ?? '').replaceAll('<root>', root)
  const $ = {
    ...host,
    clock: { ...host.clock, sleep: () => Promise.resolve() },
    process: { run: (argv: readonly string[]) => (argv[0]?.endsWith('ssh') && options.ran?.push(argv.join(' ')), Promise.resolve(argv[0] === 'ps' && table !== '' ? { exitCode: 0, stdout: table, stderr: '' } : { exitCode: 1, stdout: '', stderr: 'none' })) },
  }
  const out: string[] = []
  const err: string[] = []
  const code = await main($, args, line => { out.push(line) }, line => { err.push(line) })
  rmSync(root, { recursive: true, force: true })
  return { code, out, err }
}

describe('view-show', () => {
  it("prints the terminal of the tab that shows the orchestrator's view", async () => {
    assert.deepEqual(await show([NAME], { table: `600 ttys018 1 /bin/sh <root>/views/mini-${SOCKET}.sh\n` }), { code: 0, out: ['/dev/ttys018'], err: [] })
  })

  it('says why a view cannot be shown', async () => {
    assert.deepEqual(await show([NAME]), { code: 1, out: [], err: ['view-show: the process table could not be read: no view is opened'] })
  })

  it('refuses a name no remote row carries, and an orchestrator in no home server', async () => {
    assert.deepEqual((await show(['Orch: other'])).err, ['view-show: no remote session is named Orch: other'])
    const homeless = await show([NAME], { over: { home: undefined } })
    assert.deepEqual([homeless.code, homeless.err], [1, [`view-show: ${NAME} runs in no home server of mini: it has no view`]])
  })

  it('shows a session of no role by its name, its window selected on its server first', async () => {
    const ran: string[] = []
    const table = `600 ttys018 1 /bin/sh <root>/views/mini-${SOCKET}.sh\n`
    const session = { id: 's-1', name: 'Photos', machine: 'mini', repo: null, context_percent: 1, context_tokens: 1, window: 100, updated_at: new Date().toISOString(), home: SOCKET, tmux: 'home:@7.%9' }
    assert.deepEqual(await show(['Photos'], { table, session, ran }), { code: 0, out: ['/dev/ttys018'], err: [] })
    assert.match(ran[0] ?? '', new RegExp(`me@mini zsh -lc "tmux -L ${SOCKET} select-window -t home:@7"$`))
    assert.deepEqual((await show(['Photos'], { table, session: { ...session, home: null, tmux: null } })).err, ['view-show: Photos runs in no home server of mini: it has no view'])
  })

  it('tells by its key where the very session types, whatever others are named, and shows nothing', async () => {
    const session = { id: 's-1', name: NAME, machine: 'mini', repo: null, context_percent: 1, context_tokens: 1, window: 100, updated_at: new Date().toISOString(), home: SOCKET, tmux: 'home:@7.%9' }
    for (const [key, pane] of [[`remote/${NAME}`, 'home:0'], ['remote/mini/s-1', '%9']] as const) {
      const ran: string[] = []
      const { code, out } = await show(['--pane', key], { session, ran })
      const told = JSON.parse(out[0] ?? '') as { argv: string[]; pane: string }
      assert.deepEqual([code, told.pane, told.argv[0], told.argv.at(-2), told.argv.at(-1), ran], [0, pane, '/usr/bin/ssh', 'me@mini', `zsh -lc "tmux -L ${SOCKET} {}"`, []])
    }
  })

  it('tells nothing by a key that no session has, or whose pane is not known', async () => {
    const session = { id: 's-1', name: 'Photos', machine: 'mini', repo: null, context_percent: 1, context_tokens: 1, window: 100, updated_at: new Date().toISOString(), home: SOCKET, tmux: null }
    assert.deepEqual((await show(['--pane', 'remote/mini/s-2'], { session })).err, ['view-show: no remote session is named mini/s-2'])
    assert.deepEqual((await show(['--pane', 'remote/mini/s-1'], { session })).err, ['view-show: where Photos types on mini is not known'])
    assert.equal((await show(['--pane', 'sessions/s-1'], { session })).code, 1)
  })

  it('refuses any other call than one name', async () => {
    for (const args of [[], [NAME, 'more'], ['--pane']]) assert.deepEqual((await show(args)).err, ["view-show: usage: view-show.sh <remote session's name> | --pane <its key in deck.json>"])
  })
})
