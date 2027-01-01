// hooks/compaction.ts
// The agent is compacted by the host where it runs, like every other session: same tab, same process, same
// wait. It then reads, in the compacted conversation itself, where its instructions and its project's facts
// are read again. No turn is opened for it.
//
// The agent is the session whose `wait` the project's state records: no name to compare, and a session the
// host resumed keeps its id.
import { PROJECT_FILE, parentsOf, projectFacts } from './core.ts'
import { fieldsOf, type Host, type On } from '../core/host.ts'

type Reads = Host<'plugin' | 'env' | 'fs' | 'session'>

/** The line the agent reads once compacted. */
export const compactedLine = (root: string, prompt: string): string =>
  `[bugs-bot module] Your context was compacted. Read ${root.replace(/\/+$/, '')}/agent/AGENT.md again, then your project's facts in ${prompt}, and do its section « After a compaction ».`

async function lineOf($: Reads): Promise<string | null> {
  for (const dir of parentsOf(await $.session.cwd())) {
    const file = `${dir === '/' ? '' : dir}/${PROJECT_FILE}`
    if (!(await $.fs.exists(file))) continue
    const facts = projectFacts(String(await $.fs.read(file)))
    if (facts === null) return null
    const home = (await $.env.get('BUGS_BOT_HOME')) || `${await $.env.get('HOME')}/.bugs-bot`
    const agent = fieldsOf(fieldsOf(JSON.parse(String(await $.fs.read(`${home}/${facts.project}/state.json`))))?.['agent'])
    if (agent?.['session'] !== (await $.session.id()) || typeof agent['prompt_file'] !== 'string') return null
    return compactedLine($.plugin.root, agent['prompt_file'])
  }
  return null
}

export function register(on: On<Reads>): void {
  on('session.compact', {}, async ($, e, next) => {
    const { trigger } = e as { trigger?: string }
    const result = await next(e) as { messages?: readonly unknown[] } | undefined
    // A summary prepared ahead (`precompute`) is handed here again when it is put in place: the line is added once, then.
    if (e.agentId !== undefined || trigger === 'precompute' || !Array.isArray(result?.messages)) return result
    try {
      const text = await lineOf($)
      return text === null ? result : { ...result, messages: [...result.messages, { role: 'user', text, toolUses: [] }] }
    } catch {
      return result
    }
  }).catch(async (_$, e, next) => next(e))
}
