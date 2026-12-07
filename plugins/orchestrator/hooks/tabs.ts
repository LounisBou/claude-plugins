// hooks/tabs.ts
// The tabs /supervision opens, in the one order the bar shows them, and how a title reads. The host
// draws the bar: a title's text is all the module chooses (the colour and the style are the host's),
// and a tab opened goes after those already there.
import { type Host } from './host.ts'

export const TAB_ORDER = ['supervision', 'questions', 'op-questions', 'for-you'] as const

export const tabTitle = (name: string, count = 0): string => `╭${name}${count > 0 ? ` (${count})` : ''}╮`

/** Closes each tab standing out of its place, with those after it, for its opener to put back in order. */
export async function closeMisplaced($: Host<'ui'>, wanted: readonly string[] = TAB_ORDER): Promise<void> {
  const there = (await $.ui.panes()).map(pane => pane.id).filter(id => wanted.includes(id))
  const misplaced = there.findIndex((id, at) => id !== wanted[at])
  if (misplaced >= 0) for (const id of there.slice(misplaced)) await $.ui.close({ id })
}
