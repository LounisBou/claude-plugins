import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import '../../../core/test-tmp.ts'
import { nodeHost } from './node-host.ts'

describe('nodeHost', () => {
  const $ = nodeHost('/plugin', { SET: 'value' })

  it('answers the root, the environment and the clock', async () => {
    assert.equal($.plugin.root, '/plugin')
    assert.deepEqual([await $.env.get('SET'), await $.env.get('UNSET')], ['value', undefined])
    const before = await $.clock.now()
    await $.clock.sleep(2)
    assert.ok(await $.clock.now() >= before)
    await new Promise(resolve => { $.clock.after(1, () => { resolve(undefined) }) })
    await new Promise<void>(resolve => {
      const timer = $.clock.every(1, () => {
        timer.cancel()
        resolve()
      })
    })
    const never = $.clock.after(60000, () => assert.fail('cancelled')) as { cancel(): void }
    never.cancel()
  })

  it('reads, writes, lists and stats files, an absent one rejected as ENOENT', async () => {
    const root = mkdtempSync(join(tmpdir(), 'node-host-'))
    const file = join(root, 'a.txt')
    await $.fs.write(file, 'text')
    assert.equal(await $.fs.read(file), 'text')
    assert.deepEqual([await $.fs.exists(file), await $.fs.exists(join(root, 'b'))], [true, false])
    assert.deepEqual((await $.fs.list(root)).map(entry => [entry.name, entry.kind, entry.size]), [['a.txt', 'file', 4]])
    assert.deepEqual([(await $.fs.stat(root)).kind, (await $.fs.stat('/dev/null')).kind], ['dir', 'other'])
    await assert.rejects($.fs.read(join(root, 'b')), /ENOENT/)
    rmSync(root, { recursive: true, force: true })
  })

  it("answers a command's output and exit code, and rejects one that cannot start or runs past its bound", async () => {
    const ran = await $.process.run(['/bin/sh', '-c', 'cat; echo "$MORE"; pwd; echo no >&2; exit 3'], { cwd: '/', env: { MORE: 'more' }, stdin: 'in ' })
    assert.deepEqual(ran, { exitCode: 3, stdout: 'in more\n/\n', stderr: 'no\n' })
    assert.equal((await $.process.run(['true'])).exitCode, 0)
    await assert.rejects($.process.run(['/no/such/command']), /ENOENT/)
    await assert.rejects($.process.run(['sleep', '5'], { timeoutMs: 20 }))
  })

  it('answers the exit code of a command that ends without reading its input', async () => {
    const ran = await $.process.run(['/bin/sh', '-c', 'exit 4'], { stdin: 'x'.repeat(4 * 1024 * 1024) })
    assert.equal(ran.exitCode, 4)
  })
})
