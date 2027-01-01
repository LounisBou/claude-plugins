// hooks/register.ts
// Entry point of the bugs-bot hooks module. The guard is mounted first: a chain
// answers in registration order, so a call to the `bugs` tool meets the guard
// before the hook that serves it.
//
// Nothing here is needed for bugs-bot to work: where modules do not load (a -p
// run, an older host) the markdown commands and the shell form do what they did
// before.
import { register as registerGuard } from './guard.ts'
import { register as registerTool } from './tool.ts'
import { register as registerStart } from './start.ts'
import { register as registerCompaction } from './compaction.ts'
import type { Host, On } from '../core/host.ts'

export function register(on: On<Host<'plugin' | 'env' | 'fs' | 'process' | 'session' | 'tool' | 'ui' | 'clock'>>): void {
  registerGuard(on)
  registerTool(on)
  registerStart(on)
  registerCompaction(on)
}
