// Generated from packages/core/src by `npm run core`: edit the source, never this copy.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * The directory a test run works in, shared with every test file through TMPDIR (each file is a
 * process of its own, and they all read `tmpdir()` from it). A test that makes a directory under
 * `tmpdir()` and does not remove it leaves it here, and the run removes the lot when it ends:
 * nothing is left in the machine's temporary area.
 * `npm test` loads it with `--import`, for the whole run; a test file that makes directories
 * imports it too, so that a run of that file alone removes them.
 * The runner's processes load this module too, `--import` being handed down to them: the variable
 * RUN names the directory, and a process that finds it set is inside a run already.
 */
const RUN = 'PLUGINS_TEST_TMP'

if (!process.env[RUN]) {
  const run = mkdtempSync(join(tmpdir(), 'tests-'))
  process.env[RUN] = run
  process.env['TMPDIR'] = run
  // `exit` does not follow a signal's default end: the run's interruption still takes its directory.
  process.once('exit', () => rmSync(run, { recursive: true, force: true }))
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) process.once(signal, () => process.exit(code))
}
