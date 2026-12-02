// hooks/tests/loaded.test.ts
// What the status line's script compares with the installed commit: the deploy directory this
// session's plugins were loaded from.
import { expect, test } from 'claude-code/testing'
import { register } from '../loaded.ts'

const COMMIT = 'a'.repeat(40)

test('a session records the deploy directory it loaded, at its start and as a swap binds a new id', async () => {
  const handlers = new Map<string, ($: unknown, e: unknown, next: (e: unknown) => unknown) => unknown>()
  register(((event: string, ...rest: never[]) => {
    handlers.set(event, rest.at(-1)!)
    return { catch: () => undefined }
  }) as never)
  const written: [string, string][] = []
  let session = 's-one'
  const dollar = {
    plugin: { root: `/cfg/deploys/lounisbou/${COMMIT}/plugins/statusbar` },
    env: { get: async (name: string) => ({ HOME: '/home/u' } as Record<string, string>)[name] },
    session: { id: async () => session },
    fs: { write: async (path: string, text: string) => { written.push([path, text]) } },
  }
  await handlers.get('session.start')!(dollar, { cwd: '/work' }, e => e)
  // `/resume`, `/clear` and `/branch` bind another id in the same process and start nothing: the
  // record follows once the swap has bound it, before any prompt.
  const swapped = await handlers.get('session.load')!(dollar, {}, () => {
    session = 's-two'
    return { id: session }
  })
  expect(swapped).toEqual({ id: 's-two' })
  expect(written).toEqual([
    ['/home/u/.claude/statusbar/loaded/s-one', `/cfg/deploys/lounisbou/${COMMIT}\n`],
    ['/home/u/.claude/statusbar/loaded/s-two', `/cfg/deploys/lounisbou/${COMMIT}\n`],
  ])
})
