// The part of the host's API the module's files take (core/host.ts), over this process: a script
// outside a session runs the module's own code with it, never a second copy of that code.
import { execFile } from 'node:child_process'
import { access, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import type { FsEntry, Host, ProcessRunInit, ProcessRunResult } from '../../../core/host.ts'

type Kinds = { isFile(): boolean; isDirectory(): boolean }

const kindOf = (entry: Kinds): FsEntry['kind'] => entry.isFile() ? 'file' : entry.isDirectory() ? 'dir' : 'other'

/** Runs a command with no input; one that cannot start, or that runs past its bound, rejects as the host's does. */
function run(argv: readonly string[], init: ProcessRunInit = {}): Promise<ProcessRunResult> {
  const [command = '', ...args] = argv
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: init.timeoutMs ?? 0,
      ...(init.cwd === undefined ? {} : { cwd: init.cwd }), env: { ...process.env, ...init.env },
    }, (error, stdout, stderr) => {
      if (error === null) resolve({ exitCode: 0, stdout, stderr })
      else if (typeof error.code === 'number') resolve({ exitCode: error.code, stdout, stderr })
      else reject(error)
    })
    // A command may end before it reads its input: the broken pipe is no failure, its exit tells how it went.
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(init.stdin ?? '')
  })
}

/** The host over this process, `root` the plugin's directory. */
export function nodeHost(root: string, env: Readonly<Record<string, string | undefined>> = process.env): Host<'clock' | 'env' | 'fs' | 'plugin' | 'process'> {
  return {
    plugin: { root },
    env: { get: name => Promise.resolve(env[name]) },
    process: { run },
    fs: {
      read: ((path: string) => readFile(path, 'utf8')),
      write: (path, text) => writeFile(path, text),
      exists: path => access(path).then(() => true, () => false),
      list: async path => Promise.all((await readdir(path)).map(async name => {
        const read = await stat(`${path}/${name}`)
        return { name, kind: kindOf(read), size: read.size, isLink: false, mtimeMs: read.mtimeMs }
      })),
      stat: async path => {
        const read = await stat(path)
        return { kind: kindOf(read), size: read.size, mtimeMs: read.mtimeMs }
      },
    },
    clock: {
      sleep: ms => new Promise(resolve => { setTimeout(resolve, ms) }),
      now: () => Promise.resolve(Date.now()),
      after: (ms, work) => {
        const timer = setTimeout(work, ms)
        return { cancel: () => { clearTimeout(timer) } }
      },
      every: (ms, work) => {
        const timer = setInterval(work, ms)
        return { cancel: () => { clearInterval(timer) } }
      },
    },
  }
}
