// The supervision's files, read and never written: a file absent, or caught mid-write, reads as nothing.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'

const HEAD_BYTES = 1024

export interface Files {
  /** The parsed text of `path`, parsed again only when the file changed; undefined when it cannot be read. */
  readonly parsed: <T>(path: string, parse: (text: string) => T) => T | undefined
  /** The names of the files of a directory, none when it is not there. */
  readonly names: (dir: string) => string[]
  readonly directories: (dir: string) => string[]
  /** A file's size, date and first bytes, undefined when it is no file. */
  readonly head: (path: string) => { readonly size: number; readonly mtimeMs: number; readonly text: string } | undefined
}

interface Kept { readonly stamp: string; readonly parse: unknown; readonly value: unknown }

const listed = (dir: string, wanted: (entry: { isFile(): boolean; isDirectory(): boolean }) => boolean): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(wanted).map(entry => entry.name).sort()
  } catch {
    return []
  }
}

export function filesReader(): Files {
  const kept = new Map<string, Kept>()
  const cached = <T>(path: string, kind: unknown, read: (stat: { size: number; mtimeMs: number }) => T): T | undefined => {
    try {
      const stat = statSync(path)
      if (!stat.isFile()) return undefined
      const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`
      const before = kept.get(path)
      if (before?.stamp === stamp && before.parse === kind) return before.value as T
      const value = read(stat)
      kept.set(path, { stamp, parse: kind, value })
      return value
    } catch {
      return undefined
    }
  }
  return {
    parsed: (path, parse) => cached(path, parse, () => parse(readFileSync(path, 'utf8'))),
    names: dir => listed(dir, entry => entry.isFile()),
    directories: dir => listed(dir, entry => entry.isDirectory()),
    head: path => cached(path, 'head', ({ size, mtimeMs }) => {
      const buffer = Buffer.alloc(HEAD_BYTES)
      const file = openSync(path, 'r')
      try {
        return { size, mtimeMs, text: buffer.toString('utf8', 0, readSync(file, buffer, 0, HEAD_BYTES, 0)) }
      } finally {
        closeSync(file)
      }
    }),
  }
}
