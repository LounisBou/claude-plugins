// hooks/loaded.ts
// A session keeps the plugins it loaded while the continuous deploy installs newer ones. The status
// line's script always runs the installed copy, so it cannot tell what this session loaded: the
// deploy directory this module runs from is recorded per session, for the script to compare with
// the installed one. A plugin that runs from no deploy directory records nothing.
import { deployedAt } from '../core/deploy-state.ts'
import type { On } from '../core/host.ts'
import type { StatusbarHost } from './config-sync.ts'

async function record($: StatusbarHost): Promise<void> {
  const deployed = deployedAt($.plugin.root)
  if (deployed === null) return
  const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${await $.env.get('HOME')}/.claude`
  const deploys = deployed.state.slice(0, deployed.state.lastIndexOf('/'))
  await $.fs.write(`${dir}/statusbar/loaded/${await $.session.id()}`, `${deploys}/${deployed.commit}\n`)
}

export function register(on: On<StatusbarHost>): void {
  // At each load of the module, a reload's included. The empty matcher: the host takes one bare
  // hook an event, and the settings' sync holds it.
  on('session.start', {}, async ($, e, next) => {
    await record($)
    return next(e)
  }).catch(async ($, e, next) => next(e))

  // `/resume`, `/clear` and `/branch` bind another session id and start nothing. Recorded once the
  // swap has bound it, so the bar is right before any prompt. A failure never holds the swap back.
  on('session.load', async ($, e, next) => {
    const loaded = await next(e)
    await record($)
    return loaded
  }).catch(async ($, e, next) => next(e))
}
