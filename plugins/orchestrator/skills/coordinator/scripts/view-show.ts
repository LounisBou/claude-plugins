// view-show: the terminal of the tab that shows a remote session, an orchestrator or one of no role, on this Mac, its view opened
// first where none is live. A program outside the sessions (the Stream Deck) then brings that tab
// forward. The opening is the module's own « open here » (hooks/remote-view.ts, showView).
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { moduleDir } from '../../../hooks/module-io.ts'
import { ROW_MARKER, parseRemoteRow, remoteKey } from '../../../hooks/remote-row.ts'
import { readRemoteSessions } from '../../../hooks/remote-session.ts'
import { showView, showWindow } from '../../../hooks/remote-view.ts'
import { nodeHost } from './node-host.ts'

type ViewHost = Parameters<typeof showView>[0]

const KEYED = 'remote/'   // the deck's keys of the sessions on another machine (hooks/deck.ts)

/**
 * view-show.sh <session's name>, or --key <its key in deck.json>: prints « /dev/ttysNNN »; a view that cannot be shown is its
 * reason on the error stream, exit 1. By its key, for a caller that types there: that very session, whatever others are
 * named, and its own window on the screen, an orchestrator's being window 0 of its home, or no view at all.
 */
export async function main($: ViewHost, args: readonly string[], out: (line: string) => void, err: (line: string) => void): Promise<number> {
  const keyed = args[0] === '--key'
  const [asked = '', ...rest] = keyed ? args.slice(1) : args
  const name = keyed ? (asked.startsWith(KEYED) ? asked.slice(KEYED.length) : '') : asked
  const refuse = (why: string): number => {
    err(`view-show: ${why}`)
    return 1
  }
  if (name === '' || rest.length > 0) return refuse("usage: view-show.sh <remote session's name> | --key <its key in deck.json>")
  const text = await $.fs.read(`${await moduleDir($)}/store/${remoteKey(name)}`).catch(() => '')
  const row = parseRemoteRow(`${ROW_MARKER}${text}`)
  const alone = row?.name === name ? undefined : (await readRemoteSessions($, Date.now())).find(one => (keyed ? `${one.machine}/${one.id}` : one.name) === name)
  const found = row?.name === name ? row : alone && { name: alone.name, machine: alone.machine, ...(alone.home === null ? {} : { home: alone.home }) }
  if (!found) return refuse(`no remote session is named ${name}`)
  if (found.home === undefined) return refuse(`${found.name} runs in no home server of ${found.machine}: it has no view`)
  // Its server may show another window: the session's own comes first there, before its tab does here.
  const window = alone ? alone.tmux : keyed ? '0' : null
  const selected = window ? await showWindow($, found, window) : false
  if (keyed && !selected) return refuse(`the window of ${found.name} could not be shown on ${found.machine}`)
  const shown = await showView($, found).catch((error: unknown) => ({ said: error instanceof Error ? error.message : String(error) }))
  if ('said' in shown) return refuse(shown.said)
  out(shown.tty)
  return 0
}

/* node:coverage disable */
const script = process.argv[1]
if (script !== undefined && realpathSync(script) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = join(dirname(realpathSync(script)), '..', '..', '..')
  process.exitCode = await main(nodeHost(root), process.argv.slice(2), line => process.stdout.write(`${line}\n`), line => process.stderr.write(`${line}\n`))
}
/* node:coverage enable */
