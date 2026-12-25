// hooks/tests/remote-session.test.ts
// The sessions of no role on another machine (remote-session.ts): read in that machine's own store,
// kept one file a machine, and listed in the deck with the machine they run on.
import { expect, test } from 'claude-code/testing'
import { deckOf } from '../deck.ts'
import { keepRemoteSessions, parseSessionLine, readRemoteSessions, SESSION_LINE, SESSIONS_STALE_AFTER_MS, withRemoteSessions, type RemoteSession } from '../remote-session.ts'
import { parseDeck } from '../../core/deck.ts'
import { pulledObjects } from '../remote-pull.ts'
import { paneRows } from '../supervision.ts'
import type { Host } from '../../core/host.ts'

const NOW = Date.parse('2026-10-28T14:00:00Z')
const AT = new Date(NOW - 30_000).toISOString()
const ROW = {
  role: null, name: 'Photos', repo: 'acme/photos', context_percent: 37, context_tokens: 374428, window: 1000000, model: 'm', busy: false, updated_at: AT,
  pid: '194', tty: '/dev/ttys000', tmux: 'home:@7.%9', chain_owner: 'tmux:/private/tmp/tmux-501/orch-0a0b0c0d:%9',
}
const lineOf = (over: Record<string, unknown> = {}, id = 's-1') => `${SESSION_LINE}${id} ${JSON.stringify({ ...ROW, ...over })}`
const SESSION: RemoteSession = {
  id: 's-1', name: 'Photos', machine: 'server', repo: 'acme/photos', context_percent: 37, context_tokens: 374428, window: 1000000, updated_at: AT,
  home: 'orch-0a0b0c0d', tmux: 'home:@7.%9',
}

test('a session of no role is read from its machine\'s line, with the home server and the window it runs in', () => {
  expect(parseSessionLine(lineOf(), 'server')).toEqual(SESSION)
  expect(pulledObjects(`@root /r\n${lineOf()}\n`).sessions).toEqual([lineOf()])
})

test('a session in a plain tab has no home, and a repository of another shape is none', () => {
  expect(parseSessionLine(lineOf({ tmux: null, chain_owner: null, repo: 'x; rm' }), 'server')).toEqual({ ...SESSION, repo: null, home: null, tmux: null })
  expect(parseSessionLine(lineOf({ tmux: 'home:@7.%9; ls' }), 'server')).toEqual({ ...SESSION, home: null, tmux: null })
})

test('a line that is no session of no role is refused', () => {
  const refused = [lineOf({ role: 'worker' }), lineOf({ name: '' }), lineOf({ name: 'a\u0007' }), lineOf({ window: 'x' }), lineOf({ updated_at: 'x' }), lineOf({}, 'a/b'), `${SESSION_LINE}s-1 {"role":nu`]
  for (const line of refused) expect(parseSessionLine(line, 'server')).toBeNull()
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

test('the pane draws it from the same rows as the deck, with its machine', () => {
  const rows = withRemoteSessions({}, [SESSION])
  expect(paneRows(rows).map(row => [row.key, row.name, row.head])).toEqual([['remote/server/s-1', 'Photos', 'no role · remote server']])
})
