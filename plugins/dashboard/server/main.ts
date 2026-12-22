// Starts the dashboard: `node --experimental-strip-types server/main.ts [--port <n>] [--root <data root>]`.
// The data root is the orchestrator's (core's roots.ts) unless --root names another, a fixture's.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { orchestratorRoots } from '../core/roots.ts'
import { filesReader } from './files.ts'
import { dashboardServer } from './server.ts'

const DEFAULT_PORT = 8795
const { values } = parseArgs({ options: { port: { type: 'string' }, root: { type: 'string' } } })
const port = values.port === undefined ? DEFAULT_PORT : Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write(`dashboard: not a port: ${values.port}\n`)
  process.exit(2)
}
const root = values.root === undefined ? orchestratorRoots(process.env, homedir()).dataRoot : resolve(values.root)
const server = dashboardServer({ root, web: resolve(join(import.meta.dirname, '..', 'web')), files: filesReader(), now: () => new Date(), home: homedir() })
server.on('error', error => {
  process.stderr.write(`dashboard: ${error.message}\n`)
  process.exit(1)
})
server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  process.stdout.write(`dashboard: http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : port} reads ${root}\n`)
})
