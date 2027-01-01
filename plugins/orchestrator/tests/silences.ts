// tests/silences.ts
// hooks/background-watch.ts's reader run as the module's process.run runs it, on the files given: `long` past an hour
// without a write, `short` under, `null` for a command that ended. `end <file>` ends the wait that writes to it.
import { execFileSync } from 'node:child_process'
import { endWait, silences } from '../hooks/background-watch.ts'

const run = async ([cmd = '', ...args]: readonly string[]) => ({ exitCode: 0, stdout: execFileSync(cmd, args, { encoding: 'utf8' }), stderr: '' })
const end = process.argv[2] === 'end'
const runs = process.argv.slice(end ? 3 : 2).map(path => ({ id: path, path, command: '', about: '', agent: '', wait: 0, at: 0, told: 0 as const }))
const $ = { process: { run }, env: { get: async () => '/nonexistent' }, plugin: { root: '/' } } as never
if (end) {
  if (runs[0]) await endWait($, runs[0])
  process.exit(0)
}
const read = await silences($, runs)
process.stdout.write(read.map(seconds => (seconds === null ? 'null' : seconds > 3600 ? 'long' : 'short')).join(' '))
