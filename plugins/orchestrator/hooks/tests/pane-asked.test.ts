// hooks/tests/pane-asked.test.ts
// The tab a program outside the sessions asks for (hooks/pane-asked.ts): the request it reads, the session it is for,
// how long it holds, and that it is obeyed once.
import { expect, test } from 'claude-code/testing'
import { parsePaneAsked } from '../pane-asked.ts'

test('a request names a session, a tab of the pane and its instant; any other text holds none', () => {
  expect(parsePaneAsked('{"session":"s-1","tab":"for-you","at":5}')).toEqual({ session: 's-1', tab: 'for-you', at: 5 })
  for (const text of ['', '{', 'null', '{"session":"s-1","tab":"elsewhere","at":5}', '{"session":"s-1","tab":"for-you"}', '{"session":1,"tab":"for-you","at":5}']) {
    expect(parsePaneAsked(text)).toBeNull()
  }
})
