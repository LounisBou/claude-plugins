// hooks/tabs.ts
// The tabs /supervision opens, in the one order the bar shows them, and how a title reads. The host
// draws the bar: a title's text is all the module chooses (the colour and the style are the host's),
// a tab opened goes after those already there, and below its width one opened unasked is not drawn.
//
// The set of the release before (« Sessions », « Questions », « À vous », his questions in
// « Sessions ») is left whole where the host would not draw a new tab: its titles tell it apart, and
// each tab draws what its title meant then. Elsewhere it takes the new titles at once. Transitional:
// once no session started before the four tabs still runs, OLD_TITLE and what reads it can go.
import { type Host, type UiPane } from './host.ts'

export const TAB_ORDER = ['supervision', 'questions', 'op-questions', 'for-you', 'requests'] as const

export const counted = (name: string, count = 0): string => `${name}${count > 0 ? ` (${count})` : ''}`

export const tabTitle = (name: string, count = 0): string => `╭ ${counted(name, count)} ╮`

// A tab opened and closed at once, only to hear whether the host draws one opened now.
const PROBE = 'tab-probe'

async function wouldDraw($: Host<'ui'>): Promise<boolean> {
  const probe = await $.ui.open({ id: PROBE, title: ' ' })
  await $.ui.close({ id: PROBE })
  return probe?.isPlaced !== false
}

const OLD_TITLE = /^(Sessions|Workers|Questions|À vous)(?: \(\d+\))?$/
const RENAMED: Record<string, string> = { Questions: 'Réponses', 'À vous': 'Décisions' }
const oldName = (pane: UiPane): string | undefined => ((TAB_ORDER as readonly string[]).includes(pane.id) ? OLD_TITLE.exec(pane.title ?? '')?.[1] : undefined)

/** Whether the tabs there are those of the release before. */
export const isOldSet = (panes: readonly UiPane[]): boolean => panes.some(pane => oldName(pane) !== undefined)

/** Whether the set of the release before stays as it is, the host drawing no new tab; where it would,
 * each of its tabs takes its new title at once, for the caller to put the set in order.
 */
export async function keptOld($: Host<'ui'>): Promise<boolean> {
  const panes = await $.ui.panes()
  if (!isOldSet(panes)) return false
  if (!(await wouldDraw($))) return true
  for (const pane of panes) {
    const name = oldName(pane)
    if (name !== undefined) await $.ui.open({ id: pane.id, title: tabTitle(RENAMED[name] ?? name) })
  }
  return false
}

/** Closes each tab standing out of its place, with those after it, for its opener to put back in order;
 * none where the host would not draw it again: moving it would take it off his screen.
 */
export async function closeMisplaced($: Host<'ui'>, wanted: readonly string[] = TAB_ORDER): Promise<void> {
  const there = (await $.ui.panes()).map(pane => pane.id).filter(id => wanted.includes(id))
  const misplaced = there.findIndex((id, at) => id !== wanted[at])
  if (misplaced < 0 || !(await wouldDraw($))) return
  for (const id of there.slice(misplaced)) await $.ui.close({ id })
}
