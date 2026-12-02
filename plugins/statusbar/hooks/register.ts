// hooks/register.ts
// Entry point of the hooks module: mounts the three domains. The status line
// itself stays a shell command the host runs from settings.json; this module
// only feeds it its settings and the plugins the session loaded, and answers the plugin's commands
// without a turn.
import type { On } from '../core/host.ts'
import { register as registerConfigSync, type StatusbarHost } from './config-sync.ts'
import { register as registerCommands } from './commands.ts'
import { register as registerLoaded } from './loaded.ts'

export function register(on: On<StatusbarHost>): void {
  registerConfigSync(on)
  registerCommands(on)
  registerLoaded(on)
}
