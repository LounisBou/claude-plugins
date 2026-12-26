// hooks/held-name.ts
// A session is itself by its id, and what it holds is kept under its name: its to-do list, and the records whose owner
// file names it. The name it holds them under is kept by its id (`held-names/<session>` in the store), so a session
// renamed takes both with it (seen 2026-12-26: a renamed session read its list as empty).
import { updateOver, withLockOver } from '../core/store-io.ts'
import type { Host } from './host.ts'
import { dataDir, logLine, stateDir, storeIo, writeAtomic } from './module-io.ts'
import { roleOf } from './session-name.ts'
import { orchestrationOf, ownerOf } from './stop-gate.ts'
import { storeOf } from './supervision.ts'
import { holderOf, openTodos, todoItems, todoPath } from './todo-format.ts'
import { rowHere } from './todo.ts'
import { readOr, registered } from './unattended.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'clock'>

// The list of `before` given to `after`: whole when that one has none, else its open items, numbered after the others.
async function carryList($: Held, before: string, after: string): Promise<number> {
  const root = await dataDir($)
  const from = todoPath(root, before)
  const io = storeIo($)
  return withLockOver(io, from, async () => {
    const text = await readOr($, from)
    const open = openTodos(todoItems(text))
    if (open.length === 0) return 0
    await updateOver(io, todoPath(root, after), current => {
      const kept = todoItems(current ?? '')
      if (kept.length === 0) return text
      const last = kept.reduce((highest, item) => Math.max(highest, item.id), 0)
      return `${current!.replace(/\n*$/, '\n')}${open.map((item, k) => `${JSON.stringify({ ...item, id: last + 1 + k })}\n`).join('')}`
    })
    await writeAtomic($, from, '')
    return open.length
  })
}

/**
 * The session's name as it is now: when it held another, its list and the ownership of the records it registered
 * follow. A name another session here carries stays that one's. Never throws: a failure is a log line, tried again at
 * the next measure.
 */
export async function followRename($: Held, sessionId: string, name: string): Promise<void> {
  const after = holderOf(name)
  if (after === '' || roleOf(name) === 'worker') return
  const path = `${await storeOf($)}/held-names/${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}`
  const before = (await readOr($, path)).trim()
  if (before === after) return
  try {
    if (before !== '' && !await rowHere($, before)) {
      const carried = await carryList($, before, after)
      const [was, is] = [orchestrationOf(before), orchestrationOf(after)]
      let records = 0
      if (was !== null && is !== null) {
        for (const record of await registered($, await stateDir($), sessionId)) {
          if (ownerOf(await readOr($, `${record}.owner`)) !== was) continue
          await writeAtomic($, `${record}.owner`, `${is}\n`)
          records += 1
        }
      }
      await logLine($, 'todo', `${before} is now ${after}: ${carried} open to-do and ${records} record(s) follow it`)
    }
    await writeAtomic($, path, `${after}\n`)
  } catch (err) {
    await logLine($, 'todo', `what ${before} holds not given to ${after}, its new name: ${(err as Error).message}`)
  }
}
