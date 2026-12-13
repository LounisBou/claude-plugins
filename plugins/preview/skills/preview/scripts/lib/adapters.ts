// The real processes, files and network behind preview.ts's Deps: thin, each one a call the tests fake.
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, openSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { locatePlugin } from '../../../../core/locate.ts'
import { readText, writeAtomic } from '../../../../core/store.ts'
import type { Deps } from '../preview.ts'
import type { ApiAnswer, CloudflareDeps } from './cloudflare.ts'
import { PreviewError, type Config } from './config.ts'
import type { Home } from './catalog.ts'

const API = 'https://api.cloudflare.com/client/v4'

/** `name` from the environment, else from ~/.env; never printed. */
function secret(name: string): string {
  const fromEnv = process.env[name]
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  for (const line of (readText(join(homedir(), '.env')) ?? '').split('\n')) {
    const [key, ...rest] = line.trim().replace(/^export /, '').split('=')
    if (key === name) return rest.join('=').trim().replace(/^["']|["']$/g, '')
  }
  throw new PreviewError(`${name} is not set in the environment nor in ~/.env`)
}

function child(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>, log: string, detached: boolean): ReturnType<typeof spawn> {
  const [command = '', ...args] = argv
  const fd = openSync(log, 'a')
  try {
    return spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd], detached })
  } finally {
    closeSync(fd)
  }
}

const STOPS = ['SIGTERM', 'SIGINT'] as const

async function run(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>, log: string, seconds?: number): Promise<number> {
  return await new Promise(resolve => {
    // A group of its own under a deadline: what the command started is cut with it
    const started = child(argv, cwd, env, log, seconds !== undefined)
    let cut = false
    const stop = (): void => {
      try {
        if (started.pid !== undefined) process.kill(-started.pid, 'SIGKILL')
      } catch {
        // Already gone
      }
    }
    const timer = seconds === undefined ? undefined : setTimeout(() => ((cut = true), stop()), seconds * 1000)
    // That group no longer hears what stops this process (launchctl bootout, Ctrl-C): passed on
    const stopped = (signal: NodeJS.Signals): void => {
      stop()
      process.kill(process.pid, signal)
    }
    if (seconds !== undefined) for (const signal of STOPS) process.once(signal, stopped)
    const end = (code: number): void => {
      clearTimeout(timer)
      for (const signal of STOPS) process.off(signal, stopped)
      resolve(code)
    }
    started.on('error', () => end(127))
    started.on('close', code => end(cut ? 124 : (code ?? 1)))
  })
}

function cloudflare(config: Config, home: Home): CloudflareDeps {
  const account = (config.access.account ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const token = (): string => secret(`${account}_CLOUDFLARE_API_TOKEN`)
  const readState = (): Record<string, string> => {
    const parsed: unknown = JSON.parse(readText(home.cloudflare) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null) throw new PreviewError(`${home.cloudflare} is not an object`)
    return Object.fromEntries(Object.entries(parsed).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
  }
  return {
    accountId: config.access.account === undefined ? '' : secret(`${account}_CLOUDFLARE_ACCOUNT_ID`),
    call: async (method, path, body): Promise<ApiAnswer> => {
      const response = await fetch(API + path, {
        method,
        headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      })
      const payload = (await response.json()) as { success?: boolean; result?: unknown; errors?: { code?: number; message?: string }[] }
      const message = (payload.errors ?? []).map(error => `${error.code ?? ''}: ${error.message ?? ''}`).join('; ')
      return { success: payload.success === true, result: payload.result, status: response.status, message }
    },
    engine: async (request, write) => {
      const root = locatePlugin('cloudflare', ['lounisbou'], process.env, { override: 'PREVIEW_CLOUDFLARE_ROOT' })
      const script = join(root, 'engine', write ? 'cf-write.py' : 'cf.py')
      return await new Promise(resolve => {
        const run = spawn('python3', [script, '--stdin-json'], { stdio: ['pipe', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        run.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
        run.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
        run.on('close', code => resolve({ code: code ?? 1, stdout, stderr }))
        run.stdin.end(JSON.stringify(request))
      })
    },
    state: readState,
    save: values => writeAtomic(home.cloudflare, JSON.stringify({ ...readState(), ...values }, null, 2)),
    saveToken: value => writeAtomic(home.token, value),
    dropToken: () => rmSync(home.token, { force: true }),
    out: line => process.stdout.write(`${line}\n`),
  }
}

export function processDeps(): Deps {
  return {
    env: process.env,
    web: join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web'),
    out: line => process.stdout.write(`${line}\n`),
    err: line => process.stderr.write(`${line}\n`),
    run,
    // A deadline: a follower stuck on the network would never look again
    git: (checkout, args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', timeout: 600_000 }).trim(),
    start: async (argv, log, env = {}, cwd = process.cwd()) => {
      const run = child(argv, cwd, env, log, true)
      run.unref()
      let failed = false
      run.on('error', () => (failed = true))
      await new Promise(resolve => setTimeout(resolve, 1000))
      if (failed || run.exitCode !== null || run.pid === undefined) throw new PreviewError(`${argv[0] ?? ''} did not start, see ${log}`)
      return run.pid
    },
    commandOf: pid => {
      try {
        return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
      } catch {
        return ''
      }
    },
    kill: pid => process.kill(pid, 'SIGTERM'),
    listening: async port =>
      await new Promise(resolve => {
        const socket = connect({ host: '127.0.0.1', port })
        socket.once('connect', () => (socket.destroy(), resolve(true)))
        socket.once('error', () => resolve(false))
      }),
    sleep: async ms => await new Promise(resolve => setTimeout(resolve, ms)),
    now: () => new Date(),
    cloudflare,
  }
}
