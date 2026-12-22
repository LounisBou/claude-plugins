// The static build, whose files a router may let a browser keep for a year.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, it } from 'node:test'

const PLUGIN = join(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'dashboard-build-'))
after(() => rmSync(root, { recursive: true, force: true }))

function filesOf(plugin: string, out: string): string[] {
  execFileSync(join(plugin, 'build.sh'), [out, '/_poc/x'])
  const files = [...readFileSync(join(out, 'index.html'), 'utf8').matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1] ?? '')
  for (const file of files) assert.ok(file.startsWith('/_poc/x/') && existsSync(join(out, file.slice('/_poc/x/'.length))), file)
  return files
}

it('gives a build’s files addresses no other build has, and the same ones to the same files', () => {
  const copy = join(root, 'plugin')
  cpSync(join(PLUGIN, 'web'), join(copy, 'web'), { recursive: true })
  cpSync(join(PLUGIN, 'build.sh'), join(copy, 'build.sh'))
  const first = filesOf(copy, join(root, 'first'))
  assert.deepEqual(filesOf(copy, join(root, 'again')), first)
  appendFileSync(join(copy, 'web/lib/format.js'), '\n')
  const second = filesOf(copy, join(root, 'second'))
  assert.equal(first.some(file => second.includes(file)), false)
})
