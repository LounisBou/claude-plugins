// hooks/tests/compaction.test.ts
// The host's compaction of the agent: the line it reads after the summary, and nobody else does.
import { expect, test } from 'claude-code/testing'
import { compactedLine, register } from '../compaction.ts'
import { capture, hookOf, hostOf } from '../../core/capture.ts'
import type { Events, Host, Next, Noun, On } from '../../core/host.ts'

type World = Host<Noun>
type Compacted = { messages?: { role: string; text: string }[]; skip?: string }

const PROMPT = '/home/op/.bugs-bot/demo/agent/startup-prompt.txt'
const PROJECT = JSON.stringify({ project: 'demo', agent_title: 'Agent: Demo Bugs' })
const SUMMARY = { role: 'user', text: 'the summary', toolUses: [] }

function world(options: { session?: string; state?: string | null; project?: string | null; home?: string } = {}): World {
  const files = new Map<string, string>()
  if (options.project !== null) files.set('/repo/.bugs-bot.json', options.project ?? PROJECT)
  const state = options.state === undefined ? JSON.stringify({ agent: { launcher: 'x [1]', prompt_file: PROMPT, session: 's-agent' } }) : options.state
  if (state !== null) files.set(`${options.home ?? '/home/op/.bugs-bot'}/demo/state.json`, state)
  const env: Record<string, string | undefined> = { HOME: '/home/op', BUGS_BOT_HOME: options.home }
  return hostOf({
    plugin: { root: '/plugins/bugs-bot/' },
    env: { get: async (key: string) => env[key] },
    session: { id: async () => options.session ?? 's-agent', cwd: async () => '/repo/sub' },
    fs: {
      exists: async (p: string) => files.has(p),
      read: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)! },
    },
  }) as unknown as World
}

const compacted = async (dollar: World, e: Record<string, unknown> = { trigger: 'auto' }, result: Compacted = { messages: [SUMMARY] }): Promise<Compacted> =>
  await hookOf(capture(register as (on: On<World>) => void), 'session.compact', {})
    .handler(dollar, e, (async () => result) as unknown as Next<Events['session.compact']>) as Compacted

test('the agent compacted reads, after the summary, where its instructions and its facts are read again', async () => {
  for (const trigger of ['auto', 'manual']) {
    const texts = (await compacted(world(), { trigger })).messages?.map(m => m.text)
    expect(texts).toEqual(['the summary', compactedLine('/plugins/bugs-bot', PROMPT)])
    expect(texts?.[1]).toContain('/plugins/bugs-bot/agent/AGENT.md')
    expect(texts?.[1]).toContain(PROMPT)
  }
  expect((await compacted(world({ home: '/data/bugs' }))).messages?.length).toBe(2)
})

test('nothing is added for its launcher, outside a project, on an unreadable state, a subagent, a summary prepared ahead or a compaction refused', async () => {
  const kept = { messages: [SUMMARY] }
  for (const other of [{ session: 's-launcher' }, { project: null }, { project: '{' }, { state: null }, { state: 'null' }, { state: '{}' }]) {
    expect(await compacted(world(other))).toEqual(kept)
  }
  expect(await compacted(world(), { trigger: 'auto', agentId: 'a1' })).toEqual(kept)
  expect(await compacted(world(), { trigger: 'precompute' })).toEqual(kept)
  expect(await compacted(world(), { trigger: 'auto' }, { skip: 'blocked' })).toEqual({ skip: 'blocked' })
})
