// A data root as the orchestrator writes one, of invented sessions and work: what the tests read and
// what the pull requests' screenshots show. `node tests/fixture.ts <directory>` writes it there.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const lines = (list: readonly unknown[]): string => list.map(one => `${JSON.stringify(one)}\n`).join('')

/** The open rows of each project the fixture's records hold. */
export const OPEN_ROWS = { atelier: 9, vitrine: 4, tri: 1 } as const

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
  const row = (id: number, label: string, more: object = {}): object => ({ id, opened: second(-3 * DAY), class: 'fix', tier: 'light', label, state: 'open', verdict: '', blocker: 'none', deferred: '', note: '', ...more })
  const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  const period = { from: at(-DAY), tokens, cost_usd: 0 }
  const usage = { day: period, week: period, at: at(-HOUR) }
  const session = (name: string, percent: number): object => ({
    key: `sessions/${name}`, name, tty: null, tmux: null, repo: 'atelier/boutique', context: { percent, tokens: percent * 10_000, window: 1_000_000, past_gate: false }, waiting: null, updated_at: at(-60_000), usage: null,
  })
  put('deck.json', JSON.stringify({
    version: 3, generated_at: at(-60_000), machine: 'atelier-1', coordinator: session('Coord: général', 12),
    orchestrators: [
      { ...session('Orch: boutique', 34), machine: null, prs: ['atelier/boutique#418', 'atelier/boutique#421'], agents: [session('Work: panier vide', 8)] },
      { ...session('Orch: application mobile', 51), machine: 'atelier-2', prs: ['atelier/mobile#77'], agents: [] },
    ],
    unattached_agents: [], sleeping: [{ name: 'Orch: site vitrine', since: at(-2 * DAY), dir: null, prs: [] }, { name: 'Orch: archives', since: at(-9 * DAY), dir: null, prs: [] }, { name: 'Orch: étude#12', since: at(-9 * DAY), dir: null, prs: [] }],
    round: { open: 2, urgent: 1, oldest_since: at(-5 * HOUR) }, usage_totals: usage, usage_basis: { currency: 'USD', prices: 'api-list-equivalent', timezone: 'Europe/Paris' },
  }))

  put('briefs/atelier/dispatch-record.jsonl', lines([
    row(1, 'SOCLE: la mise en page commune', { state: 'closed', verdict: 'fait' }),
    row(12, 'PANIER: le panier se vide quand la session expire', { agent: 'Work: panier vide', note: 'Reproduit deux fois. Le panier est lié au **jeton de session** ; il doit suivre le compte.\n\n- lire `cart.ts`\n- écrire le test qui échoue' }),
    row(11, 'PAIEMENT: afficher le refus de la banque dans la langue du client', { prs: [{ pr: 'atelier/boutique#418', lines: 96, lane: 'light' }], blocker: 'PR atelier/boutique#418 merged' }),
    row(10, 'RELANCE', { blocker: `until ${second(-5 * HOUR)}`, class: 'measure', why: 'une semaine de relances lue avant de conclure', note: 'Mesurer le taux de retour des relances envoyées depuis la nouvelle page.' }),
    row(9, 'IMAGES: servir les photos au bon format sur téléphone', { note: 'Gain attendu : 60 % du poids de la page produit.' }),
    row(8, 'RECHERCHE: accepter les fautes de frappe'),
    row(7, 'FACTURE: joindre la facture au message de confirmation', { blocker: 'row 11 closed' }),
    row(6, 'STOCK: recompter après un retour', { blocker: 'release installed' }),
    row(5, 'AVIS: le tri des avis par date', { blocker: `until ${second(2 * DAY)}`, class: 'proof', why: 'fusionnée, preuve en usage réel à la prochaine livraison' }),
    row(4, 'THEME: proposer un thème sombre', { deferred: '« plus tard, après les soldes »' }),
    { v: 1, ledger: 'pr', repo: 'atelier/boutique', pr: 418, status: 'waiting', on: 'la relecture', since: second(-4 * HOUR), updated: second(-HOUR) },
  ]))
  put('briefs/atelier/dispatch-record.jsonl.owner', 'Orch : boutique\n')
  put('briefs/atelier/goals.md', ['# Goals', '', 'spec: spec.md', 'repo: atelier/boutique', 'aim: Vendre sans friction, du premier clic à la **facture**.', '',
    '| id | status | goal (verbatim from the spec) | plan | evidence or ruling |', '|---|---|---|---|---|',
    '| G1 | met | Un achat se fait en trois écrans | lignes 1 à 3 | parcours filmé sur téléphone |', '| G2 | open | Aucun panier perdu | ligne 12 | |', '| G3 | deferred | Un thème sombre | ligne 4 | « plus tard » |', ''].join('\n'))
  put('briefs/atelier/report-panier.md', ['# Panier vidé à l’expiration de la session', '', 'Le panier était rangé sous le jeton. Il suit maintenant le compte.', '', '## Ce qui change', '',
    '- le panier est lu par `accountId`', '- un panier anonyme est repris à la connexion', '', '| Cas | Avant | Après |', '|---|---|---|', '| session expirée | vide | gardé |', '| autre appareil | vide | gardé |', '',
    '```ts', 'const cart = await carts.of(account.id)', '```', '', '<img src=x onerror="document.title=\'cassé\'">', ''].join('\n'), -2 * HOUR)
  put('briefs/atelier/report-images.md', '# Poids des images\n\nMesure avant toute correction.\n', -DAY)
  put('briefs/atelier/brief-panier.md', '# Un brief n’est pas un rapport\n')

  put('briefs/vitrine/dispatch-record.jsonl', lines([
    row(3, 'La carte de contact déborde à 390 px', { blocker: `until ${second(-DAY)}` }), row(4, 'Le pied de page répète le menu'),
    row(5, 'Traduire la page des métiers', { blocker: 'PR atelier/vitrine#30 merged' }), row(6, 'Remplacer la police', { deferred: '« pas avant janvier »' }),
  ]))
  put('briefs/vitrine/dispatch-record.jsonl.owner', 'Orch: site vitrine\n')
  put('briefs/vitrine/report-contact.md', '# Carte de contact\n\nRelevé des débordements.\n', -3 * DAY)
  put('briefs/tri/dispatch-record.jsonl', lines([row(1, 'Classer les anciens dossiers')]))

  const pr = (repo: string, number: number, state: string, head: string, more: object = {}): object => ({ repo, pr: number, state, draft: false, head, sha: '0123456789abcdef0123456789abcdef01234567', author: 'atelier', createdAt: at(-2 * DAY), labels: [], mergeable: 'MERGEABLE', fork: null, ...more })
  put('prs.json', JSON.stringify({ v: 1, at: at(-60_000), tried: at(-60_000), viewer: 'atelier', repos: ['atelier/boutique', 'atelier/mobile', 'atelier/vitrine'], unread: [], prs: [
    pr('atelier/boutique', 418, 'OPEN', 'fix/refus-banque', { labels: ['Ready'] }), pr('atelier/boutique', 421, 'OPEN', 'fix/panier-compte', { draft: true, mergeable: 'CONFLICTING' }),
    pr('atelier/mobile', 77, 'OPEN', 'feat/notifications'), pr('atelier/vitrine', 30, 'MERGED', 'feat/metiers'),
  ] }))

  const ask = (id: string, name: string, machine: string, more: object = {}): string => JSON.stringify({
    v: 2, id, sender: { session: `s-${id}`, name, role: 'orchestrator', machine }, subject: 'Panier d’un client déconnecté', context: 'Un client déconnecté peut garder son panier trente jours, ou le perdre.',
    ask: 'Combien de temps garder le panier ?', choices: [{ letter: 'A', text: 'Trente jours. Gain : le client retrouve ses choix.' }, { letter: 'B', text: 'Une journée. Gain : rien à purger.' }],
    recommended: 'A', why: 'trois clients sur dix reviennent dans la semaine', blocks: 'ligne 12', urgent: true, status: 'open', at: at(-5 * HOUR), answer: null, seq: 1, ...more,
  })
  put('round/q-1.json', ask('q-1', 'Orch: boutique', 'atelier-1'))
  put('round/q-2.json', ask('q-2', 'Orch: application mobile', 'atelier-2', { subject: 'Heure des notifications', ask: 'À quelle heure envoyer les rappels ?', context: 'Les rappels partent aujourd’hui à minuit.', urgent: false, blocks: 'rien', at: at(-3 * HOUR) }))
  put('round/q-3.json', ask('q-3', 'Orch: boutique', 'atelier-1', { subject: 'Nom de la page d’avis', urgent: false, status: 'answered', at: at(-2 * DAY), answer: { text: 'A', by: 'pane', at: at(-2 * DAY + HOUR) } }))
  put('round/half.json', '{"v": 2, "id": "q-4", "sen')

  const month = at(0).slice(0, 7)
  put(`op-questions/${month}.jsonl`, lines([{ v: 1, id: 'opq-1', at: at(-HOUR), words: 'Où en est la recherche ?', excerpt: null, session: 's-1', name: 'Orch: boutique', role: 'orchestrator', orchestration: 'Orch: boutique', machine: 'atelier-1', opened_at: at(-HOUR), status: 'answered', answer: { text: 'Prête à lancer, **ligne 8**.', at: at(-HOUR + 60_000), from: 'message' }, withdrawn: null }]))
  const todo = (id: number, label: string, more: object = {}): object => ({ v: 1, id, opened: second(-DAY), label, state: 'open', verdict: '', words: label, said_at: second(-DAY), from: 'Orch: boutique', ...more })
  put('todo/Orch: boutique.jsonl', lines([
    todo(1, 'Changer le logo', { state: 'closed', verdict: 'fait', closed: second(-HOUR) }), todo(2, 'Montrer les délais de livraison', { rows: [9] }),
    todo(3, 'Prévenir le comptable', { waits: { on: 'le bilan', why: 'il le relit', until: second(DAY), deadline: second(3 * DAY) } }), todo(4, 'Refaire les photos', { agent: 'Work: photos', deferred: '« en février »' }),
  ]))
  put('todo/Orch: étude_12.jsonl', lines([todo(1, 'Relire l’étude', { rows: [1] })]))
}

if (process.argv[1] === import.meta.filename) {
  const directory = process.argv[2]
  if (directory === undefined) throw new Error('usage: fixture.ts <directory>')
  writeFixture(directory, new Date())
}
