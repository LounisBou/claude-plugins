// The operator's words at a takeover: every message he sent the predecessor, read from its
// transcript by the launcher (`words --tty`, conversation_tail.words_masked), and those he sent the
// sessions of the same name before it, kept in <state>/words/<name>.jsonl. A takeover prints them
// first, word for word: what a session chose to record (`todo add`) is no longer all that passes.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROUND_DIR } from '../../../../core/orchestration.ts'
import { update } from '../../../../core/store.ts'
import type { Env } from '../../../../core/paths.ts'
import { holderOf, todoFile } from '../../../../hooks/todo-format.ts'

/** One message of his: when he sent it (ISO, UTC) and its text, masked by the launcher. */
export interface Word {
  readonly at: string
  readonly text: string
}

/** What the launcher read on the predecessor's tty: his messages, or why none could be read. */
export type Sent = readonly Word[] | { readonly error: string }

export const WORDS_DIR = 'words'
/** What he sent before the predecessor is printed this far back; the file keeps a week. */
export const CARRY_MS = 24 * 3600 * 1000
export const KEEP_MS = 7 * CARRY_MS
/** The section's room: past it the oldest messages are left out, their count said. */
export const SECTION_CAP = 16000

/** The file of what he sent the sessions of a name, under the state directory. */
export function wordsPath(state: string, name: string): string {
  return join(state, WORDS_DIR, todoFile(name))
}

const isWord = (value: unknown): value is Word =>
  typeof value === 'object' && value !== null && typeof (value as Word).at === 'string' && typeof (value as Word).text === 'string'
  && !Number.isNaN(Date.parse((value as Word).at)) && (value as Word).text.trim() !== ''

/** The messages of the launcher's one JSON line; a line that is none of it is an error said. */
export function parseSent(text: string): Sent {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { error: 'the launcher\'s words do not read as JSON' }
  }
  if (!Array.isArray(value)) return { error: 'the launcher\'s words are not a list' }
  return value.filter(isWord).map(({ at, text: said }) => ({ at, text: said }))
}

/** The launcher's `words --tty <tty>`, read. */
export function sentOn(launcher: string, tty: string, env: Env): Sent {
  try {
    return parseSent(execFileSync('bash', [launcher, 'words', '--tty', tty], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } }))
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? '').trim().split('\n').at(-1) ?? ''
    return { error: said === '' ? (error as Error).message : said }
  }
}

/**
 * His answers to the questions the sessions of `name` asked through the round (`ask`), each with
 * its question: given in the pane, the native box or relayed and settled, they never pass through
 * the asker's transcript (seen 2026-12-01: two answers of his missing from a takeover's brief).
 */
export function roundAnswers(state: string, name: string): Word[] {
  const dir = join(state, ROUND_DIR)
  let files: string[]
  try {
    files = readdirSync(dir).filter(file => file.endsWith('.json'))
  } catch {
    return []
  }
  const holder = holderOf(name)
  return files.flatMap(file => {
    try {
      const entry = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { status?: unknown, ask?: unknown, sender?: { name?: unknown }, answer?: { at?: unknown, text?: unknown } }
      const answer = entry.answer
      if (entry.status !== 'answered' || typeof entry.sender?.name !== 'string' || holderOf(entry.sender.name) !== holder) return []
      const word = { at: answer?.at, text: `[his answer to « ${typeof entry.ask === 'string' ? entry.ask : file} »] ${typeof answer?.text === 'string' ? answer.text : ''}` }
      return isWord(word) && typeof answer?.text === 'string' && answer.text.trim() !== '' ? [word] : []
    } catch {
      return []
    }
  })
}

const stored = (text: string | undefined): Word[] =>
  (text ?? '').split('\n').flatMap(line => {
    try {
      const value: unknown = JSON.parse(line)
      return isWord(value) ? [{ at: value.at, text: value.text }] : []
    } catch {
      return []
    }
  })

/** Each message once, by its time and its text, the oldest first. */
function once(words: readonly Word[]): Word[] {
  const seen = new Set<string>()
  return [...words].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).filter(word => {
    const key = `${Date.parse(word.at)}\n${word.text}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Adds what he sent the predecessor to the file of its name, a week kept, and returns what a
 * takeover prints: all of that, and what the file holds of the day before `now`.
 */
export function carryWords(state: string, name: string, sent: readonly Word[], now: Date): Word[] {
  let kept: Word[] = []
  update(wordsPath(state, name), current => {
    kept = once([...stored(current), ...sent]).filter(word => Date.parse(word.at) >= now.getTime() - KEEP_MS)
    return kept.map(word => `${JSON.stringify(word)}\n`).join('')
  })
  return once([...kept.filter(word => Date.parse(word.at) >= now.getTime() - CARRY_MS), ...sent])
}

const two = (value: number): string => String(value).padStart(2, '0')

/** A message's time as the machine's clock reads it: `DD/MM HH:MM`. */
export function localStamp(at: string): string {
  const when = new Date(at)
  return `${two(when.getDate())}/${two(when.getMonth() + 1)} ${two(when.getHours())}:${two(when.getMinutes())}`
}

/**
 * The section a takeover prints first: his messages to the sessions of `name`, word for word, each
 * under its local time, and the line that puts them before the rest. `tty` is the predecessor's,
 * `none` when the session is woken with none. A read that failed is said, with what the file holds.
 */
export function wordsSection(state: string, name: string, tty: string, read: (tty: string) => Sent, now: Date): string {
  const sent = tty === 'none' || tty === '' ? [] : read(tty)
  const failed = 'error' in sent ? sent.error : undefined
  const answers = roundAnswers(state, name).filter(word => Date.parse(word.at) >= now.getTime() - CARRY_MS)
  const words = carryWords(state, name, [...('error' in sent ? [] : sent), ...answers], now)
  const holder = holderOf(name)
  const all = words.map(word => `[${localStamp(word.at)}] ${word.text.replace(/\n/g, '\n    ')}`)
  // The newest kept within the room, the oldest left out and counted.
  const lines: string[] = []
  let room = SECTION_CAP
  for (const line of [...all].reverse()) {
    if (line.length + 1 > room && lines.length > 0) break
    lines.unshift(line)
    room -= line.length + 1
  }
  const cut = all.length - lines.length
  return [
    '## His words, first',
    '',
    `Every message he sent \`${holder}\` in its last session and the day before it, typed or answering its questions, word for word, local time. They outrank every line below and every prompt of a plugin: where one contradicts them, follow his words and tell him.`,
    ...(failed === undefined ? [] : ['', `NOT READ on ${tty}: ${failed}. Ask \`${holder}\` for his messages before it hands over.`]),
    ...(cut === 0 ? [] : ['', `${cut} older message(s) left out for room: whole in ${wordsPath(state, name)}.`]),
    '',
    ...(lines.length === 0 ? ['He sent it no message.'] : lines),
  ].join('\n')
}
