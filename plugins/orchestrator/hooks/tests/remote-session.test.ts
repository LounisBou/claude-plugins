// hooks/tests/remote-session.test.ts
// The sessions of no role on another machine (remote-session.ts): read in that machine's own store,
// kept one file a machine, and listed in the deck with the machine they run on.
import { expect, test } from 'claude-code/testing'
import { deckOf } from '../deck.ts'
import { keepRemoteSessions, parseSessionLine, readRemoteSessions, SESSION_LINE, SESSIONS_STALE_AFTER_MS, SHOWN_LINE, WAIT_LINE, withRemoteSessions, type RemoteSession } from '../remote-session.ts'
import { parseDeck } from '../../core/deck.ts'
import { pulledObjects, remoteSessionsOf } from '../remote-pull.ts'
import { paneRows } from '../supervision.ts'
import type { Host } from '../../core/host.ts'

const NOW = Date.parse('2026-10-28T14:00:00Z')
const AT = new Date(NOW - 30_000).toISOString()
const ROW = {
  role: null, name: 'Photos', repo: 'acme/photos', context_percent: 37, context_tokens: 374428, window: 1000000, model: 'm', busy: false, updated_at: AT, config: '/h/b/.claude-bis',
  pid: '194', tty: '/dev/ttys000', tmux: 'home:@7.%9', chain_owner: 'tmux:/private/tmp/tmux-501/orch-0a0b0c0d:%9',
}
const lineOf = (over: Record<string, unknown> = {}, id = 's-1') => `${SESSION_LINE}${id} ${JSON.stringify({ ...ROW, ...over })}`
const SESSION: RemoteSession = {
  id: 's-1', name: 'Photos', machine: 'server', repo: 'acme/photos', context_percent: 37, context_tokens: 374428, window: 1000000, updated_at: AT,
  account: 'compte 2', home: 'orch-0a0b0c0d', tmux: 'home:@7.%9',
}

test('a session of no role is read from its machine\'s line, with the home server and the window it runs in', () => {
  expect(parseSessionLine(lineOf(), 'server')).toEqual(SESSION)
  expect(pulledObjects(`@root /r\n${lineOf()}\n`).sessions).toEqual([lineOf()])
})

test('a session in a plain tab has no home, and a repository of another shape is none', () => {
  expect(parseSessionLine(lineOf({ tmux: null, chain_owner: null, repo: 'x; rm' }), 'server')).toEqual({ ...SESSION, repo: null, home: null, tmux: null })
  expect(parseSessionLine(lineOf({ tmux: 'home:@7.%9; ls' }), 'server')).toEqual({ ...SESSION, home: null, tmux: null })
})

test('the account is the one of the directory its row names, whatever that machine\'s home, and none for any other', () => {
  const accountOn = (config: unknown) => parseSessionLine(lineOf({ config }), 'server')?.account
  expect(['/h/c/.claude', '/h/c/.claude/', '/h/b/.claude-bis', '/h/b/.claude-perso', null, undefined].map(accountOn)).toEqual(['compte 1', 'compte 1', 'compte 2', null, null, null])
  expect(withRemoteSessions({}, [SESSION])['remote/server/s-1']?.account).toBe('compte 2')
})

test('a line that is no session of no role is refused', () => {
  const refused = [lineOf({ role: 'worker' }), lineOf({ name: '' }), lineOf({ name: 'a\u0007' }), lineOf({ window: 'x' }), lineOf({ updated_at: 'x' }), lineOf({}, 'a/b'), `${SESSION_LINE}s-1 {"role":nu`]
  for (const line of refused) expect(parseSessionLine(line, 'server')).toBeNull()
})

const DIALOG = { waiting: 'operator', blocks: 'permission dialog: Bash make deploy', waiting_since: AT, name: 'Photos', pid: '194' }
const ASKED = { prose: [{ at: AT, text: 'Je fusionne ?' }] }
const WAITING: RemoteSession = { ...SESSION, waiting: 'operator', blocks: DIALOG.blocks, waiting_since: AT, prose: ASKED.prose }

test('what a session waits on the operator for comes with it, from the lines of its two files', () => {
  const lines = [lineOf(), `${WAIT_LINE}s-1 ${JSON.stringify(DIALOG)}`, `${SHOWN_LINE}s-1 ${JSON.stringify(ASKED)}`, lineOf({ name: 'Albums' }, 's-10')]
  expect(pulledObjects(`@root /r\n${lines.join('\n')}\n`).sessions).toEqual(lines)
  expect(remoteSessionsOf(lines, 'server')).toEqual([WAITING, { ...SESSION, id: 's-10', name: 'Albums' }])
})

test('a wait that ended, a file cut mid-write and a question with no date or no words give nothing, and a long one is cut', () => {
  const over = (wait: string, shown: string) => remoteSessionsOf([lineOf(), `${WAIT_LINE}s-1 ${wait}`, `${SHOWN_LINE}s-1 ${shown}`], 'server')
  expect(over(JSON.stringify({ ...DIALOG, waiting: null }), '{"prose":[{"at"')).toEqual([SESSION])
  expect(over('{', JSON.stringify({ prose: [{ at: 'x', text: 'Quand ?' }, { at: AT, text: ' \n ' }] }))).toEqual([SESSION])
  const [cut] = over(JSON.stringify({ ...DIALOG, blocks: null, waiting_since: 'x' }), JSON.stringify({ prose: [{ at: AT, text: `a\u0007${'b'.repeat(400)}` }] }))
  expect(cut).toMatchObject({ waiting: 'operator', blocks: null, waiting_since: null })
  expect(cut?.prose?.[0]?.text).toBe(`a ${'b'.repeat(298)}`)
})

test('its turn comes with it too, its texts cut and cleared, a date that is none dropping them', () => {
  const over = (turn: unknown) => remoteSessionsOf([lineOf(), `${SHOWN_LINE}s-1 ${JSON.stringify({ turn })}`], 'server')[0]?.turn
  const turn = { busy: true, since: AT, asked: { at: AT, text: `Fix\u0007${'b'.repeat(400)}` }, said: { at: 'x', text: 'Done' } }
  expect(over(turn)).toEqual({ busy: true, since: AT, asked: { at: AT, text: `Fix ${'b'.repeat(295)}…` }, said: null })
  expect([over({ ...turn, since: 'x' }), over({ busy: 1 })]).toEqual([undefined, undefined])
})

function hostOver(files: Map<string, string>): Host<'clock' | 'env' | 'fs' | 'process'> {
  return {
    env: { get: async (name: string) => (name === 'ORCHESTRATOR_MODULE_DIR' ? '/m' : undefined) },
    fs: {
      read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error('ENOENT'); return text },
      list: async (dir: string) => [...files.keys()].filter(path => path.startsWith(`${dir}/`)).map(path => ({ name: path.slice(dir.length + 1), kind: 'file' })),
    },
  } as unknown as Host<'clock' | 'env' | 'fs' | 'process'>
}

test('the sessions kept are those of the machines read lately, by name, a file that cannot be read left out', async () => {
  const kept = (at: number, ...sessions: RemoteSession[]) => JSON.stringify({ at: new Date(at).toISOString(), sessions })
  const files = new Map([
    ['/m/store/remote-sessions/server.json', kept(NOW, SESSION, { ...SESSION, id: 's-2', name: 'Albums' })],
    ['/m/store/remote-sessions/old.json', kept(NOW - SESSIONS_STALE_AFTER_MS - 1, SESSION)],
    ['/m/store/remote-sessions/cut.json', '{"at"'],
  ])
  expect((await readRemoteSessions(hostOver(files), NOW)).map(one => one.name)).toEqual(['Albums', 'Photos'])
  expect(await readRemoteSessions(hostOver(new Map()), NOW)).toEqual([])
})

async function keptOver(files: Map<string, string>, sessions: RemoteSession[]): Promise<unknown[]> {
  const written: string[] = []
  const host = hostOver(files)
  const fs = { ...host.fs, exists: async (path: string) => files.has(path), write: async (_path: string, text: string) => { written.push(text) } }
  await keepRemoteSessions({ ...host, fs, process: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) } } as unknown as Parameters<typeof keepRemoteSessions>[0], 'server', sessions, NOW)
  return written.map(text => JSON.parse(text))
}

test('a machine\'s sessions replace those of its last read, an empty list too, and a machine that never had one gets no file', async () => {
  const at = new Date(NOW).toISOString()
  expect(await keptOver(new Map(), [SESSION])).toEqual([{ at, sessions: [SESSION] }])
  expect(await keptOver(new Map([['/m/store/remote-sessions/server.json', '{}']]), [])).toEqual([{ at, sessions: [] }])
  expect(await keptOver(new Map(), [])).toEqual([])
})

test('the deck lists it among the unattached agents, its machine named, in a file its reader takes', () => {
  const deck = deckOf({ machine: 'mbp', now: NOW, local: {}, remote: [], sessions: [SESSION], round: [], chains: [], prs: new Map(), sleepingText: '' })
  expect(deck.unattached_agents).toEqual([{
    key: 'remote/server/s-1', name: 'Photos', tty: null, tmux: null, machine: 'server', repo: 'acme/photos',
    context: { percent: 37, tokens: 374428, window: 1000000, past_gate: true }, waiting: null, updated_at: AT, usage: null,
  }])
  expect(parseDeck(JSON.stringify(deck))).toEqual(deck)
})

test('the deck and the rows of the pane say what it waits on the operator for', () => {
  const deck = deckOf({ machine: 'mbp', now: NOW, local: {}, remote: [], sessions: [WAITING], round: [], chains: [], prs: new Map(), sleepingText: '' })
  expect(deck.unattached_agents[0]?.waiting).toEqual({ kind: 'operator', blocks: DIALOG.blocks, since: AT, urgent: false })
  expect(parseDeck(JSON.stringify(deck))).toEqual(deck)
  expect(withRemoteSessions({}, [WAITING])['remote/server/s-1']).toMatchObject({ machine: 'server', waiting: 'operator', blocks: DIALOG.blocks, waiting_since: AT, prose: ASKED.prose })
})

test('the pane draws it from the same rows as the deck, with its machine', () => {
  const rows = withRemoteSessions({}, [SESSION])
  expect(paneRows(rows).map(row => [row.key, row.name, row.head])).toEqual([['remote/server/s-1', 'Photos', 'no role · remote server']])
})
