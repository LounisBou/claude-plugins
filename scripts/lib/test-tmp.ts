import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * The directory the whole test run works in, shared with every test file through TMPDIR (each file
 * is a process of its own, started after the setup, and they all read `tmpdir()` from it). A test
 * that makes a directory under `tmpdir()` and does not remove it leaves it here, and the run
 * removes the lot when it ends: nothing is left in the machine's temporary area.
 */
let run = ''

const remove = (): void => {
  if (run) rmSync(run, { recursive: true, force: true })
  run = ''
}

export function globalSetup(): void {
  run = mkdtempSync(join(tmpdir(), 'tests-'))
  process.env['TMPDIR'] = run
  // A run cut short past the teardown (an error of the runner itself) still takes its directory.
  process.once('exit', remove)
}

export function globalTeardown(): void {
  remove()
}
