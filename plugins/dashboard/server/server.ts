// The dashboard's HTTP server: the pages of web/ and what they read, GET and HEAD alone. It listens
// on this machine only; the address that reaches it from elsewhere (a tunnel, a router) holds the access.
//
//   GET /api/state                      the home: one card per orchestration
//   GET /api/rows                       every open row, under the orchestration that owns it
//   GET /api/questions                  the open questions of every session, with their words
//   GET /api/orchestrations/<id>        one orchestration's detail
//   GET /api/reports                    every report, the newest first
//   GET /api/reports/<project>/<file>   one report's markdown
//   GET /api/events                     server-sent events: `change` when anything shown changed
//   any other path                      a file of web/, else the page itself
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import type { Files } from './files.ts'
import type { Snapshot } from './model.ts'
import { readSnapshot } from './state.ts'

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
}
const SECURITY = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
}
/** How often the files are read again while a page listens, and how often a quiet stream says it is alive. */
export const POLL_MS = 2000
const ALIVE_MS = 25_000
/** Where the pages stand in index.html: the server serves them at the root. */
const BASE = '%BASE%'

export interface ServerInput {
  readonly root: string
  readonly web: string
  readonly files: Files
  readonly now: () => Date
  readonly pollMs?: number
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** The snapshot's own mark: it changes when anything a page shows does, never on the deck's clock alone. */
export function markOf(snapshot: Snapshot): string {
  return digest(JSON.stringify([{ ...snapshot.overview, readAt: null }, ...snapshot.details, snapshot.reports]))
}

/** Whether a Host header names this machine: another name reaching a local server is a rebound DNS name. */
export function isLocalHost(host: string | undefined): boolean {
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host ?? '')
}

export function dashboardServer({ root, web, files, now, pollMs = POLL_MS }: ServerInput): Server {
  const listeners = new Set<ServerResponse>()
  let mark = ''
  let timer: NodeJS.Timeout | undefined
  let aliveAt = 0

  const send = (request: IncomingMessage, response: ServerResponse, status: number, type: string, body: string | Buffer, more: Readonly<Record<string, string>> = {}): void => {
    response.writeHead(status, { ...SECURITY, 'content-type': type, 'content-length': String(Buffer.byteLength(body)), 'cache-control': 'no-cache', ...more })
    response.end(request.method === 'HEAD' ? undefined : body)
  }
  const json = (request: IncomingMessage, response: ServerResponse, value: unknown): void => {
    const body = JSON.stringify(value)
    const etag = `"${digest(body)}"`
    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304, { ...SECURITY, etag }).end()
      return
    }
    send(request, response, 200, 'application/json; charset=utf-8', body, { etag })
  }
  const missing = (request: IncomingMessage, response: ServerResponse): void => send(request, response, 404, 'application/json; charset=utf-8', '{"error":"not found"}')

  const poll = (): void => {
    const next = markOf(readSnapshot(files, root, now()))
    const at = now().getTime()
    const said = next !== mark ? 'event: change\ndata: {}\n\n' : at - aliveAt >= ALIVE_MS ? ': alive\n\n' : ''
    mark = next
    if (said === '') return
    aliveAt = at
    for (const listener of listeners) listener.write(said)
  }
  const listen = (request: IncomingMessage, response: ServerResponse): void => {
    response.writeHead(200, { ...SECURITY, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' })
    response.write('retry: 3000\n\n')
    if (listeners.size === 0) {
      mark = markOf(readSnapshot(files, root, now()))
      aliveAt = now().getTime()
      timer = setInterval(poll, pollMs)
    }
    listeners.add(response)
    request.on('close', () => {
      listeners.delete(response)
      if (listeners.size === 0) clearInterval(timer)
    })
  }

  const report = (request: IncomingMessage, response: ServerResponse, project: string, file: string): void => {
    // Only a report the snapshot lists is read: the path is the listing's, never the request's.
    const known = readSnapshot(files, root, now()).reports.find(one => one.project === project && one.file === file)
    const text = known === undefined ? undefined : files.parsed(join(root, 'briefs', known.project, known.file), raw => raw)
    if (known === undefined || text === undefined) missing(request, response)
    else json(request, response, { ...known, text })
  }

  const asset = (request: IncomingMessage, response: ServerResponse, path: string): void => {
    const file = resolve(web, `.${path}`)
    const type = TYPES[extname(file)]
    if (type !== undefined && type !== TYPES['.html'] && file.startsWith(web + sep)) {
      try {
        send(request, response, 200, type, readFileSync(file))
      } catch {
        missing(request, response)
      }
      return
    }
    // A page's address may end as a file does (`/rapports/<project>/report-x.md`): a browser opening one asks for HTML.
    if (extname(path) !== '' && request.headers.accept?.includes('text/html') !== true) missing(request, response)
    else send(request, response, 200, TYPES['.html'] ?? '', readFileSync(join(web, 'index.html'), 'utf8').replaceAll(BASE, '/'))
  }

  const server = createServer((request, response) => {
    if (!isLocalHost(request.headers.host)) {
      send(request, response, 403, 'text/plain; charset=utf-8', 'forbidden host')
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(request, response, 405, 'text/plain; charset=utf-8', 'read only', { allow: 'GET, HEAD' })
      return
    }
    let parts: string[]
    try {
      parts = decodeURI((request.url ?? '/').split(/[?#]/)[0] ?? '/').split('/').slice(1)
    } catch {
      missing(request, response)
      return
    }
    const [head, kind, first, second] = parts
    if (head !== 'api') asset(request, response, `/${parts.join('/')}`)
    else if (kind === 'state' && parts.length === 2) json(request, response, readSnapshot(files, root, now()).overview)
    else if (kind === 'events' && parts.length === 2) listen(request, response)
    else if (kind === 'orchestrations' && parts.length === 3) {
      const detail = readSnapshot(files, root, now()).details.get(first ?? '')
      if (detail === undefined) missing(request, response)
      else json(request, response, detail)
    } else if (kind === 'rows' && parts.length === 2) {
      json(request, response, [...readSnapshot(files, root, now()).details.values()].flatMap(detail => detail.rowList.map(row => ({ ...row, orchestration: detail.id }))))
    } else if (kind === 'questions' && parts.length === 2) {
      json(request, response, [...readSnapshot(files, root, now()).details.values()].flatMap(detail =>
        detail.questionList.filter(one => one.status === 'open').map(one => ({ ...one, orchestration: detail.id }))))
    } else if (kind === 'reports' && parts.length === 2) json(request, response, readSnapshot(files, root, now()).reports)
    else if (kind === 'reports' && parts.length === 4) report(request, response, first ?? '', second ?? '')
    else missing(request, response)
  })
  server.on('close', () => clearInterval(timer))
  return server
}
