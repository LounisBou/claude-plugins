// A project's preview configuration, `<checkout>/.claude/preview.json` or `--config <path>`: the one
// place where a project names its address, its Access team, its build and its API. Nothing of a
// project is written in the plugin; the README holds an example.
import { readFileSync } from 'node:fs'

export class PreviewError extends Error {
  /** 1: the work failed; 2: the call itself is wrong. */
  readonly code: 1 | 2

  constructor(message: string, code: 1 | 2 = 1) {
    super(message)
    this.name = 'PreviewError'
    this.code = code
  }
}

export interface Config {
  /** The public address the operator opens, `https://preview.example.com`, no trailing slash. */
  readonly baseUrl: string
  /** Its host name, the tunnel's and the DNS record's. */
  readonly host: string
  /** Where the router listens on this machine, `127.0.0.1:<port>`; its admin port is the next one. */
  readonly local: { readonly address: string; readonly port: number }
  readonly access: { readonly team: string; readonly emails: readonly string[]; readonly account?: string }
  /** The build, run in the checkout without a shell; `{id}`, `{out}`, `{base}`, `{base_url}` are replaced in each word and value. */
  readonly build: { readonly command: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly install?: readonly string[] }
  /** Where requests that are no file of the build go: the variable `from` of the checkout's env files, else `to`. */
  readonly apiRelay?: { readonly from?: string; readonly to?: string }
  /** `ps` patterns of the servers and tunnels a session may leave behind. */
  readonly sweep: readonly string[]
}

const DEFAULT_LOCAL = '127.0.0.1:8790'

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new PreviewError(`${where} is not an object`)
  return value as Record<string, unknown>
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') throw new PreviewError(`${where} is not a non-empty string`)
  return value
}

function optionalText(value: unknown, where: string): string | undefined {
  return value === undefined ? undefined : text(value, where)
}

function texts(value: unknown, where: string, allowEmpty = true): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) throw new PreviewError(`${where} is not a${allowEmpty ? '' : ' non-empty'} list of strings`)
  return value.map((item, index) => text(item, `${where}[${index}]`))
}

function local(value: unknown): Config['local'] {
  const address = value === undefined ? DEFAULT_LOCAL : text(value, 'local')
  const match = /^(127\.0\.0\.1|localhost):(\d{2,5})$/.exec(address)
  const port = Number(match?.[2])
  if (match === null || port < 1024 || port > 65534) throw new PreviewError(`local must be 127.0.0.1:<port> or localhost:<port>, a port from 1024 to 65534: ${address}`)
  return { address, port }
}

/** The configuration in `raw`, the text of a preview.json, or an error naming the first wrong key. */
/*
 * An API address the router may relay to: scheme, host and port only, trailing slashes aside. Caddy takes
 * nothing else as an upstream, and one address it refuses breaks every later reload of the shared router.
 */
export const HTTP_ADDRESS = /^https?:\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?\/*$/

export function parseConfig(raw: string, where: string): Config {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new PreviewError(`${where} is not JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const top = record(parsed, where)
  const baseUrl = text(top['base_url'], 'base_url').replace(/\/+$/, '')
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(baseUrl)) throw new PreviewError(`base_url must be https://<host>: ${baseUrl}`)
  const host = text(top['host'], 'host')
  if (new URL(baseUrl).host !== host) throw new PreviewError(`host ${host} is not the host of base_url ${baseUrl}`)
  const access = record(top['access'], 'access')
  const policy = record(access['policy'], 'access.policy')
  const account = optionalText(access['account'], 'access.account')
  const build = record(top['build'], 'build')
  const env = build['env'] === undefined ? {} : record(build['env'], 'build.env')
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string') throw new PreviewError(`build.env.${name} is not a string`)
  }
  const install = build['install'] === undefined ? undefined : texts(build['install'], 'build.install', false)
  let apiRelay: Config['apiRelay']
  if (top['api_relay'] !== undefined) {
    const relay = record(top['api_relay'], 'api_relay')
    const from = optionalText(relay['from'], 'api_relay.from')
    const to = optionalText(relay['to'], 'api_relay.to')
    if (from === undefined && to === undefined) throw new PreviewError('api_relay names neither from nor to')
    if (to !== undefined && !HTTP_ADDRESS.test(to)) throw new PreviewError(`api_relay.to is no http(s) address of scheme, host and port only: ${to}`)
    apiRelay = { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) }
  }
  return {
    baseUrl,
    host,
    local: local(top['local']),
    access: { team: text(access['team'], 'access.team'), emails: texts(policy['emails'], 'access.policy.emails', false), ...(account === undefined ? {} : { account }) },
    build: { command: texts(build['command'], 'build.command', false), env: env as Record<string, string>, ...(install === undefined ? {} : { install }) },
    ...(apiRelay === undefined ? {} : { apiRelay }),
    sweep: top['sweep'] === undefined ? [] : texts(top['sweep'], 'sweep'),
  }
}

export function readConfig(path: string): Config {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    throw new PreviewError(`no preview configuration at ${path}: write one (see the plugin's README) or pass --config`)
  }
  return parseConfig(raw, path)
}

/** `word` with the build's placeholders replaced. */
export function fill(word: string, values: Readonly<Record<string, string>>): string {
  return word.replace(/\{(id|out|base|base_url)\}/g, (_, name: string) => values[name] ?? '')
}
