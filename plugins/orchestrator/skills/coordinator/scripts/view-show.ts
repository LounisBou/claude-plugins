// view-show: the terminal of the tab that shows a remote orchestrator on this Mac, its view opened
// first where none is live. A program outside the sessions (the Stream Deck) then brings that tab
// forward. The opening is the module's own « open here » (hooks/remote-view.ts, showView).
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { moduleDir } from '../../../hooks/module-io.ts'
import { ROW_MARKER, parseRemoteRow, remoteKey } from '../../../hooks/remote-row.ts'
import { showView } from '../../../hooks/remote-view.ts'
import { nodeHost } from './node-host.ts'

type ViewHost = Parameters<typeof showView>[0]

/** view-show.sh <orchestrator's name>: prints « /dev/ttysNNN »; a view that cannot be shown is its reason on the error stream, exit 1. */
export async function main($: ViewHost, args: readonly string[], out: (line: string) => void, err: (line: string) => void): Promise<number> {
  const [name = '', ...rest] = args
  const refuse = (why: string): number => {
    err(`view-show: ${why}`)
    return 1
  }
  if (name === '' || rest.length > 0) return refuse("usage: view-show.sh <remote orchestrator's name>")
  const text = await $.fs.read(`${await moduleDir($)}/store/${remoteKey(name)}`).catch(() => '')
  const row = parseRemoteRow(`${ROW_MARKER}${text}`)
  if (row?.name !== name) return refuse(`no remote orchestrator is named ${name}`)
  if (row.home === undefined) return refuse(`${name} runs in no home server of ${row.machine}: it has no view`)
  const shown = await showView($, row).catch((error: unknown) => ({ said: error instanceof Error ? error.message : String(error) }))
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
