// hooks/gauge-core.ts
// The measurement rules, pure, with no host API in reach so the boundaries stay testable. The
// measure file's shape and path and the gate are core's (orchestration.ts), read here.
import { deployedAt, installedOver, parseDeployState } from '../core/deploy-state.ts'
import { launcherOf, parseMeasure, type MeasureStart } from '../core/orchestration.ts'

export { hasFigures, measureFilePath, parseMeasure, tripGate, type MeasureReading, type MeasureStart } from '../core/orchestration.ts'

// The start a measure carries: the one the session already holds, else this measure's own.
export function startOf(
  kept: MeasureStart | null | undefined,
  reading: { context_tokens: number; updated_at: string },
  brief: { path: string; bytes: number | null } | null,
): MeasureStart {
  return kept ?? { tokens: reading.context_tokens, at: reading.updated_at, brief: brief?.path ?? null, brief_bytes: brief?.bytes ?? null }
}

// The file of a session's brief, beside its measure file: a compaction removes the measure, its start with it, and a
// resumed launch exports no brief.
export const keptBriefPath = (measure: string): string => measure.replace(/\.json$/, '.brief')

// The brief a session started on, from the texts of those two files: its own file, else the measure's start.
export function keptBrief(own: string | null, measure: string | null): string | undefined {
  return own?.trim() || (parseMeasure(measure ?? '')?.start?.brief ?? undefined)
}

// A commit installed over the one this session runs, not yet told to it, with the directories both
// commits were extracted into.
export interface Newer {
  readonly own: string
  readonly installed: string
  readonly ownDir: string
  readonly installedDir: string
}

/*
 * No two automatic reloads of a session are asked within this: while main keeps merging, the deploy
 * installs a commit every few minutes.
 */
export const RELOAD_SPACING_MS = 2 * 3_600_000

// The session's last asked reload, as its record's line says it: `<commit asked> <time> <commit left>`,
// then `failed` once found not loaded. A line with the commit alone has no time, and holds nothing back.
export function parseReload(text: string): { asked: string; at: number; left: string } | null {
  const [asked, at, left] = text.trim().split(/\s+/)
  return asked ? { asked, at: Date.parse(at ?? ''), left: left ?? '' } : null
}

// The commit the continuous deploy installed since this session loaded its plugin, once per
// commit: `told` is the last one decided. Null when the plugin does not run from a deploy directory,
// when the installed commit is the session's own or was already decided, and when the state file
// cannot be read or is not valid — an install that cannot be decided is not acted on.
export async function newerInstalled(
  root: string, read: (path: string) => Promise<string>, told: string | null,
): Promise<Newer | null> {
  try {
    const deployed = deployedAt(root)
    if (deployed === null) return null
    const installed = installedOver(deployed.commit, parseDeployState(await read(deployed.state)))
    if (installed === null || installed === told) return null
    const base = deployed.state.slice(0, deployed.state.lastIndexOf('/'))
    return { own: deployed.commit, installed, ownDir: `${base}/${deployed.commit}`, installedDir: `${base}/${installed}` }
  } catch {
    return null
  }
}

/*
 * The installed commit's own launcher, asked to have every live home server read that commit's tmux
 * conf: the session's older launcher would read its own conf again.
 */
export function homeReloadArgv(newer: Newer): string[] {
  return [launcherOf(`${newer.installedDir}/plugins/orchestrator`), 'home-reload']
}

// The directories of a plugin that run in a session; a path under `tests`, `docs`, `ci` or `evals`
// never does, wherever it lies.
export const RUNTIME_DIRS: ReadonlySet<string> = new Set(['hooks', 'skills', 'scripts', 'templates', 'engine', 'commands', 'agents', 'core'])
const NOT_RUNTIME: readonly string[] = ['tests', 'docs', 'ci', 'evals']

// The comparison of the two commits' plugin trees, the parts that never run left out.
export function runtimeDiffArgv(newer: Newer): string[] {
  return ['diff', '-rq', ...NOT_RUNTIME.flatMap(name => ['-x', name]), '-x', '.claude-plugin', `${newer.ownDir}/plugins`, `${newer.installedDir}/plugins`]
}

/*
 * The runtime files the installed commit changes in a plugin the session loaded, from `diff -rq`'s
 * lines over both commits' `plugins` directories: `<plugin>/<dir>/...`. A plugin only the installed
 * commit has was not loaded; `loaded` null takes every plugin of the session's own commit.
 */
export function runtimeChanges(out: string, newer: Newer, loaded: ReadonlySet<string> | null): string[] {
  const prefixes = [`${newer.ownDir}/plugins/`, `${newer.installedDir}/plugins/`]
  const changed: string[] = []
  for (const line of out.split('\n')) {
    const only = /^Only in (.+?): (.+)$/.exec(line)
    let path: string
    if (only !== null) {
      const dir = `${only[1]!.replace(/\/+$/, '')}/`
      const prefix = prefixes.find(p => dir.startsWith(p))
      if (prefix === undefined) continue
      path = `${dir.slice(prefix.length)}${only[2]}`
    } else {
      const at = line.indexOf(prefixes[0]!)
      if (at < 0) continue
      const rest = line.slice(at + prefixes[0]!.length)
      path = rest.slice(0, rest.search(/ |$/))
    }
    const [plugin, dir, ...more] = path.split('/')
    if (plugin === undefined || dir === undefined) continue      // a whole plugin added or removed: none loaded
    if (loaded !== null && !loaded.has(plugin)) continue
    if (!RUNTIME_DIRS.has(dir) || [dir, ...more].some(part => NOT_RUNTIME.includes(part))) continue
    changed.push(path)
  }
  return changed
}

/*
 * An orchestrator's generation has the home servers read a newer install's conf only once it has
 * lived: run this long, or held this much context, and it is told nothing either way. A younger one
 * keeps its code; a defect fix it needs reaches it by an explicit message.
 */
export const GENERATION_LIVED_MS = 2 * 3_600_000
export const GENERATION_LIVED_TOKENS = 150_000

export function generationLived(reading: { context_tokens: number; start?: MeasureStart } | null, now: number): boolean {
  if (reading === null) return false
  if (reading.context_tokens >= GENERATION_LIVED_TOKENS) return true
  const started = Date.parse(reading.start?.at ?? '')
  return Number.isFinite(started) && now - started >= GENERATION_LIVED_MS
}
