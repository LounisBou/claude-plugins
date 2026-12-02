// hooks/tests/loaded.test.ts
// What the status line's script compares with the installed commit: the deploy directory this
// session's plugins were loaded from.
import { expect, test } from 'claude-code/testing'
import { register } from '../loaded.ts'

const COMMIT = 'a'.repeat(40)

test('a session records the deploy directory it loaded, at its load and under each new id', async () => {
  const handlers = new Map<string, ($: unknown, e: unknown, next: (e: unknown) => unknown) => unknown>()
  register(((event: string, ...rest: never[]) => {
    handlers.set(event, rest.at(-1)!)
    return { catch: () => undefined }
  }) as never)
  const written: [string, string][] = []
  const dollar = {
    plugin: { root: `/cfg/deploys/lounisbou/${COMMIT}/plugins/statusbar` },
    env: { get: async (name: string) => ({ HOME: '/home/u' } as Record<string, string>)[name] },
    session: { id: async () => 's-one' },
    fs: { write: async (path: string, text: string) => { written.push([path, text]) } },
  }
  await handlers.get('session.start')!(dollar, { cwd: '/work' }, e => e)
  // `/resume`, `/clear` and `/branch` bind another id in the same process and load nothing: the
  // classic start says it, with the new id, before any prompt.
  await handlers.get('classic.SessionStart')!(dollar, { source: 'clear', session_id: 's-two' }, e => e)
  expect(written).toEqual([
    ['/home/u/.claude/statusbar/loaded/s-one', `/cfg/deploys/lounisbou/${COMMIT}\n`],
    ['/home/u/.claude/statusbar/loaded/s-two', `/cfg/deploys/lounisbou/${COMMIT}\n`],
  ])
})
