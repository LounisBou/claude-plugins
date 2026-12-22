// A data root as the orchestrator writes one, of invented sessions and work: what the tests read and
// what the pull requests' screenshots show. `node tests/fixture.ts <directory>` writes it there; the
// home directory its sessions name is `<directory>/home`.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const lines = (list: readonly unknown[]): string => list.map(one => `${JSON.stringify(one)}\n`).join('')

export const homeIn = (root: string): string => join(root, 'home')

export function writeFixture(root: string, now: Date): void {
  const at = (offset: number): string => new Date(now.getTime() + offset).toISOString()
  const second = (offset: number): string => at(offset).replace(/\.\d{3}Z$/, 'Z')
  const put = (path: string, text: string, offset = 0): void => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    const date = new Date(now.getTime() + offset)
    utimesSync(file, date, date)
  }

  // --- the sessions: the deck, each one's row, wait and shown files, and its host's record.
  const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  const period = { from: at(-DAY), tokens, cost_usd: 0 }
  const usage = { day: period, week: period, at: at(-HOUR) }
  let pid = 4000
  const session = (id: string, name: string, percent: number, more: { role?: string; waiting?: object; row?: object; shown?: object; status?: string; since?: number; kept?: string } = {}): object => {
    const { role = 'worker', waiting = null, status = 'idle', since = -20 * MINUTE } = more
    pid += 1
    put(`store/sessions/${id}`, JSON.stringify({ role, name, repo: 'atelier/boutique', context_percent: percent, context_tokens: percent * 10_000, window: 1_000_000, busy: false, updated_at: at(-4 * MINUTE), pid: String(pid), config: join(homeIn(root), '.claude'), ...more.row }))
    if (more.kept !== undefined) put(`store/waits/${id}`, JSON.stringify({ name, waiting: more.kept }))
    if (more.shown !== undefined) put(`store/shown/${id}`, JSON.stringify(more.shown))
    put(`home/.claude/sessions/${pid}.json`, JSON.stringify({ pid, sessionId: id, name, status, statusUpdatedAt: now.getTime() + since }))
    return { key: `sessions/${id}`, name, tty: null, tmux: null, repo: 'atelier/boutique', context: { percent, tokens: percent * 10_000, window: 1_000_000, past_gate: percent >= 30 }, waiting, updated_at: at(-4 * MINUTE), usage: null }
  }
  const remote = (name: string, percent: number, machine: string, agents: number, more: { workers?: object[]; shown?: object } = {}): object => {
    const file = name.replace(/[^A-Za-z0-9._-]/g, '_')
    put(`store/remote-rows/${file}`, JSON.stringify({ name, role: 'orchestrator', account: 'plan 2', agents }))
    if (more.workers !== undefined) put(`store/remote-workers/${file}`, JSON.stringify({ workers: more.workers }))
    if (more.shown !== undefined) put(`store/remote-shown/${file}`, JSON.stringify(more.shown))
    return { key: `remote/${name}`, name, tty: null, tmux: null, repo: null, context: { percent, tokens: percent * 10_000, window: 1_000_000, past_gate: false }, waiting: null, updated_at: at(-11 * MINUTE), usage: null, machine, prs: [], agents: [] }
  }
  const operator = (blocks: string, since: number): object => ({ kind: 'operator', blocks, since: at(since), urgent: false })
  const waiting = [
    { repo: 'atelier/boutique', pr: 418, since: at(-4 * HOUR), waits: { why: 'ready' } },
    { repo: 'atelier/boutique', pr: 409, since: at(-26 * HOUR), waits: { why: 'record', on: 'ton essai sur le téléphone de la boutique' } },
    { repo: 'atelier/boutique', pr: 402, since: at(-DAY), waits: { why: 'ready' } },
    { repo: 'atelier/boutique', pr: 421, since: at(-2 * HOUR), conflict: true },
  ]
  put('deck.json', JSON.stringify({
    version: 3, generated_at: at(-MINUTE), machine: 'atelier-1',
    coordinator: session('c-1', 'Coord: général', 12, { role: 'coordinator' }),
    orchestrators: [
      { ...session('o-1', 'Orch: boutique', 34, { role: 'orchestrator', row: { unattended: { at: at(-HOUR), prs: waiting, unread: [] } } }), machine: null, prs: [], agents: [
        session('w-1', 'Work: panier vide', 8, { status: 'busy', since: -12 * MINUTE }), session('w-2', 'Work: refus bancaire', 21, { status: 'busy', since: -3 * MINUTE }),
        session('w-3', 'Work: poids des images', 5, { waiting: operator('permission dialog: Bash npm publish --dry-run', -6 * MINUTE) }), session('w-4', 'Work: avis clients', 17, { kept: 'delivered' }),
      ] },
      { ...session('o-2', 'Orch: site vitrine', 19, { role: 'orchestrator', waiting: operator('la mise en ligne de la page des métiers et la traduction de ses six fiches', -50 * MINUTE), shown: { fast: true, awaits: { since: at(-50 * MINUTE), on: null, until: null } } }), machine: null, prs: [], agents: [
        session('w-5', 'Work: carte de contact', 11, { shown: { awaits: { since: at(-40 * MINUTE), on: 'la fin des contrôles de vitrine#31', until: at(2 * HOUR) } } }),
      ] },
      { ...session('o-3', 'Orch: archives', 6, { role: 'orchestrator', waiting: { kind: 'done', blocks: null, since: at(-3 * HOUR), urgent: false } }), machine: null, prs: [], agents: [] },
      remote('Orch: application mobile', 27, 'atelier-2', 3, { workers: [{ name: 'Work: notifications', wait: { since: at(-15 * MINUTE), blocks: 'l’heure d’envoi des rappels' } }] }),
    ],
    unattached_agents: [], sleeping: [], round: { open: 2, urgent: 1, oldest_since: at(-5 * HOUR) }, usage_totals: usage, usage_basis: { currency: 'USD', prices: 'api-list-equivalent', timezone: 'Europe/Paris' },
  }))
  session('a-1', 'Audit: accessibilité', 9, { role: 'auditor' })

  // --- the questions of the round.
  const ask = (id: string, asker: string, name: string, more: object = {}): void => put(`round/${id}.json`, JSON.stringify({
    v: 2, id, sender: { session: asker, name, role: 'orchestrator', machine: 'atelier-1' }, subject: 'Panier d’un client déconnecté', context: 'Un client déconnecté peut garder son panier trente jours, ou le perdre à la fermeture de la page.',
    ask: 'Combien de temps garder le panier ?', choices: [{ letter: 'A', text: 'Trente jours. Gain : le client retrouve ses choix.' }, { letter: 'B', text: 'Une journée. Gain : rien à purger.' }],
    recommended: 'A', why: 'trois clients sur dix reviennent dans la semaine', blocks: 'le panier et la relance par message', urgent: true, status: 'open', at: at(-5 * HOUR), answer: null, seq: 1, ...more,
  }))
  ask('q-1', 'o-1', 'Orch: boutique')
  ask('q-2', 'far', 'Orch: application mobile', { origin: { machine: 'atelier-2', address: 'x' }, subject: 'Heure des notifications', ask: 'À quelle heure envoyer les rappels ?', context: 'Les rappels partent aujourd’hui à minuit.', urgent: false, blocks: 'les rappels', at: at(-3 * HOUR) })
  ask('q-3', 'o-1', 'Orch: boutique', { subject: 'Nom de la page d’avis', status: 'answered', answer: { text: 'A', by: 'pane', at: at(-DAY) } })
  ask('q-4', 'gone', 'Orch: partie', { subject: 'Une question dont la session n’est plus là' })
  put('round/half.json', '{"v": 2, "id": "q-5", "sen')

  // --- his own questions, on this machine and on another.
  const mine = (id: string, offset: number, words: string, answer: string | null, more: object = {}): object => ({ v: 1, id, at: at(offset), words, excerpt: null, session: 'o-1', name: 'Orch: boutique', role: 'orchestrator', orchestration: 'Orch: boutique', machine: 'atelier-1', opened_at: at(offset), status: answer === null ? 'open' : 'answered', answer: answer === null ? null : { text: answer, at: at(offset + MINUTE), from: 'message' }, withdrawn: null, ...more })
  put(`op-questions/${at(0).slice(0, 7)}.jsonl`, lines([
    mine('opq-1', -3 * HOUR, 'Où en est la recherche ?', 'La recherche accepte les fautes de frappe depuis ce matin.\n\n- **Délai** : 80 ms par mot\n- **Langues** : français et anglais\n- **Reste** : les synonymes, à la prochaine livraison\n\n| Mot tapé | Trouvé |\n|---|---|\n| `chausure` | chaussure |\n| `mantau` | manteau |'),
    mine('opq-2', -2 * HOUR, 'Le paiement en trois fois est-il en ligne ?', 'Oui, depuis hier 18:00, pour les paniers de plus de 100 €.'),
    mine('opq-3', -25 * MINUTE, 'Pourquoi la page produit est-elle lente sur téléphone ?', null, { nudged_at: at(-10 * MINUTE) }),
    mine('opq-4', -HOUR, 'Oublie', null, { status: 'withdrawn', withdrawn: { reason: 'reprise', at: at(-HOUR) } }),
  ]))
  put('op-questions/remote/atelier-2.json', JSON.stringify({ v: 1, machine: 'atelier-2', at: at(-MINUTE), cause: null, lines: [JSON.stringify(mine('opq-5', -90 * MINUTE, 'Combien de rappels partent chaque nuit ?', 'Environ 400.', { name: 'Orch: application mobile', machine: 'atelier-2' }))] }))

  // --- the records and the requests that name their rows.
  const row = (id: number, label: string, more: object = {}): object => ({ id, opened: second(-3 * DAY), class: 'fix', tier: 'light', label, state: 'open', verdict: '', blocker: 'none', deferred: '', note: '', ...more })
  const record = join(root, 'briefs/atelier/dispatch-record.jsonl')
  put('records/o-1', `${record}\n`)
  put('records/earlier', `${record}\n${join(root, 'briefs/sans-registre.jsonl')}\n`)
  put('briefs/atelier/dispatch-record.jsonl', lines([
    row(8, 'RECHERCHE: accepter les fautes de frappe', { state: 'closed', verdict: `proof atelier-1 ${second(-2 * HOUR)}: chausure trouve chaussure` }),
    row(9, 'IMAGES: servir les photos au bon format', { agent: 'Work: poids des images' }),
    row(11, 'PAIEMENT: afficher le refus de la banque', { agent: 'Work: refus bancaire', prs: [{ pr: 'atelier/boutique#400' }] }),
    row(12, 'PANIER: le panier se vide quand la session expire', { agent: 'Work: panier vide' }),
    row(13, 'DELAIS: montrer les délais de livraison', { prs: [{ pr: 'atelier/boutique#402' }] }),
  ]))
  put('briefs/atelier/dispatch-record.jsonl.owner', 'Orch : boutique\n')
  const todo = (id: number, label: string, said: number, more: object = {}): object => ({ v: 1, id, opened: second(said), label, state: 'open', verdict: '', words: label, said_at: second(said), from: 'Orch: boutique', ...more })
  const him = { on: 'essayer le paiement refusé sur ton téléphone', why: 'la mise en ligne du nouveau message', until: second(DAY), deadline: second(3 * DAY), him: second(-2 * HOUR) }
  put('todo/Orch: boutique.jsonl', lines([
    todo(1, 'Changer le logo', -DAY, { state: 'closed', verdict: 'fait, vu en ligne', closed: second(-HOUR) }),
    todo(2, 'Montrer les délais de livraison sur la page produit', -DAY - HOUR, { rows: [13] }),
    todo(3, 'Le message de refus de la banque dans la langue du client', -2 * DAY, { rows: [11], waits: him }),
    todo(4, 'La recherche doit accepter les fautes de frappe', -3 * HOUR, { rows: [8] }),
    todo(5, 'Alléger les photos', -2 * HOUR, { rows: [9], words: 'Les photos de la page produit sont trop lourdes sur téléphone.\nOn vise deux fois moins.' }),
    todo(6, 'Retrouver la facture depuis le compte', -30 * MINUTE),
    todo(7, 'Refaire les photos d’hiver', -4 * DAY, { rows: [77] }),
    todo(8, 'Couper la bannière', -5 * DAY, { fast: true }),
  ]))
  put('todo/Orch: site vitrine.jsonl', lines([todo(1, 'Retrouver la facture depuis le compte', -30 * MINUTE, { agent: 'Work: factures' }), todo(2, 'La page des métiers en anglais', -90 * MINUTE, { agent: 'Work: carte de contact' })]))
  const pr = (number: number, state: string): object => ({ repo: 'atelier/boutique', pr: number, state, draft: false, head: `fix/${number}`, sha: '0123456789abcdef0123456789abcdef01234567', author: 'atelier', createdAt: at(-2 * DAY), labels: [], mergeable: 'MERGEABLE', fork: null })
  put('prs.json', JSON.stringify({ v: 1, at: at(-MINUTE), tried: at(-MINUTE), viewer: 'atelier', repos: ['atelier/boutique'], unread: [], prs: [pr(418, 'OPEN'), pr(421, 'OPEN'), pr(409, 'OPEN'), pr(402, 'MERGED'), pr(400, 'MERGED')] }))

  // --- the reports.
  put('briefs/atelier/report-panier.md', ['# Panier vidé à l’expiration de la session', '', 'Le panier était rangé sous le jeton. Il suit maintenant le compte.', '', '## Ce qui change', '',
    '- le panier est lu par `accountId`', '- un panier anonyme est repris à la connexion', '', '| Cas | Avant | Après |', '|---|---|---|', '| session expirée | vide | gardé |', '| autre appareil | vide | gardé |', '',
    '```ts', 'const cart = await carts.of(account.id)', '```', '', '<img src=x onerror="document.title=\'cassé\'">', ''].join('\n'), -2 * HOUR)
  put('briefs/atelier/report-images.md', '# Poids des images sur la page produit\n\nMesure avant toute correction.\n', -DAY)
  put('briefs/atelier/report-recherche.md', '# Recherche : les fautes de frappe\n\nSeuils retenus.\n', -5 * HOUR)
  put('briefs/atelier/brief-panier.md', '# Un brief n’est pas un rapport\n')
  put('briefs/vitrine/report-contact.md', '# Carte de contact à 390 px\n\nRelevé des débordements.\n', -3 * DAY)
  put('briefs/vitrine/report-metiers.md', '# Page des métiers : relecture\n\nSix fiches relues.\n', -4 * DAY)
}

if (process.argv[1] === import.meta.filename) {
  const directory = process.argv[2]
  if (directory === undefined) throw new Error('usage: fixture.ts <directory>')
  writeFixture(directory, new Date())
}
