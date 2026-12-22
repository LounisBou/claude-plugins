// The dispatch records the machine's sessions registered in the data root, each with the orchestration that owns it.
import { join } from 'node:path'
import { ownerOf } from '../core/names.ts'
import { RECORDS_DIR } from '../core/orchestration.ts'
import { archiveOf, ledgerLines, rowsIn, type LedgerLine } from '../core/pr-ledger.ts'
import { todoFile } from '../core/todo-format.ts'
import type { Fields } from './fields.ts'
import type { Files } from './files.ts'

export interface OwnedRecord {
  /** Its owner, as the file name of that session's to-do list. */
  readonly owner: string
  readonly rows: readonly Fields[]
  readonly lines: readonly LedgerLine[]
}

const pathsIn = (text: string): string[] => text.split('\n').map(line => line.trim()).filter(line => line !== '')

/** Each registered record once, by where its path leads; one no owner is written for is left out. */
export function recordsOf(files: Files, root: string): OwnedRecord[] {
  const registry = join(root, RECORDS_DIR)
  const found = new Map<string, OwnedRecord>()
  for (const path of new Set(files.names(registry).flatMap(name => files.parsed(join(registry, name), pathsIn) ?? []))) {
    const owner = files.parsed(`${path}.owner`, ownerOf) ?? null
    const real = owner === null ? undefined : files.real(path)
    if (owner === null || real === undefined || found.has(real)) continue
    // The archive first: a pull request opened again has its newer line in the record.
    found.set(real, {
      owner: todoFile(owner), rows: files.parsed(real, rowsIn) ?? [],
      lines: [...files.parsed(archiveOf(real), ledgerLines) ?? [], ...files.parsed(real, ledgerLines) ?? []],
    })
  }
  return [...found.values()]
}
