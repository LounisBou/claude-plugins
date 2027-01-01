// hooks/anomaly.ts
// An anomaly the module measured, told to the coordinator, who brings it to the operator: a screen someone reads is no
// detection. Seen 2027-01-01: a row had said « since Wednesday 11:46 PM » on a screen the coordinator read a day before
// anyone spoke of it (the operator: « c'est le rôle du coordinateur de suivre ça [...] et de me remontés les
// anomalies »). Sent to the coordinator of this machine; on a machine that has none, left for the pull of the
// coordinator's (todo.ts). Nobody to read it: the operator is pushed.
import { messageOf, type Host } from './host.ts'
import { CHILD_CWD, logLine } from './module-io.ts'
import { coordinatorAddress } from './supervision.ts'
import { leaveForAnyCoordinator } from './todo.ts'

type Held = Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'clock' | 'tool'>

export const anomalyText = (machine: string, what: string): string =>
  `[module] Anomaly measured on ${machine}: ${what} Check it at its source, then tell the operator what it is and what is done about it.`

export async function tellAnomaly($: Held, what: string): Promise<void> {
  const host = await $.process.run(['hostname', '-s'], { timeoutMs: 5_000, cwd: CHILD_CWD }).catch(() => null)
  const text = anomalyText(String(host?.stdout ?? '').trim() || 'this machine', what)
  const here = await coordinatorAddress($)
  const sent = here === null ? null : await $.session.send({ to: here.to, text }).catch((err: unknown) => ({ isDelivered: false, reason: messageOf(err) }))
  if (sent?.isDelivered) return logLine($, 'anomaly', `told to ${here?.name}: ${what}`)
  const left = await leaveForAnyCoordinator($, text)
  if (left === null) return logLine($, 'anomaly', `left for the coordinator's pull: ${what}`)
  await $.tool.call({ tool: 'PushNotification', message: what.slice(0, 180), status: 'proactive' })
  await logLine($, 'anomaly', `pushed to the operator (${sent?.reason ?? left}): ${what}`)
}
