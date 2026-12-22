// The supervision panel on the web: its tabs, their entries, their words and their order, plus « Rapports ».
// An entry shows what the panel's card shows, cut to a few lines; a tap opens the rest under it.
import { h, nodesOf } from './lib/dom.js'
import { age, dayAt, hourOrDay, joined, minute, plain, provedAt, shortAnswer, shortRef, sinceText, statusText, stillText, when } from './lib/format.js'
import { markdown } from './lib/markdown.js'
import { reportPath, TABS } from './lib/routes.js'

const ICONS = {
  sessions: 'M3 4h18v13H3zM8 21h8M12 17v4',
  questions: 'M12 3a9 9 0 1 1-4.500 16.800L3 21l1.200-4.500A9 9 0 0 1 12 3zM9.500 9.500a2.500 2.500 0 1 1 3.500 2.300c-.700.300-1 .700-1 1.500M12 16.500v.010',
  answers: 'M4 4h16v12H10l-5 4v-4H4zM8 8.500h8M8 12h5',
  decisions: 'M4 4h16v16H4zM8 12.200l3 3 5.500-6.200',
  requests: 'M9 6h11M9 12h11M9 18h11M4.500 6v.010M4.500 12v.010M4.500 18v.010',
  reports: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
}
const icon = name => h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true' }, h('path', { d: ICONS[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))

const prose = text => h('div', { class: 'md' }, nodesOf(markdown(text)))
const out = (href, text) => h('a', { href, target: '_blank', rel: 'noreferrer' }, text)
const pull = ref => out(`https://github.com/${ref.replace('#', '/pull/')}`, shortRef(ref))
const dots = parts => parts.filter(Boolean).flatMap((part, k) => (k === 0 ? [part] : ['\u00a0· ', part]))
const head = (text, tone) => h('h2', { class: tone && `is-${tone}` }, text)
const note = text => h('p', { class: 'note' }, text)

/** An entry: what is read first, and what a tap opens. One with nothing more to show is not a control. */
function entry({ key, tone, first, more = [] }) {
  const rest = more.flat(Infinity).filter(Boolean)
  const attributes = { class: `entry is-${tone}`, 'data-entry': key }
  return rest.length === 0 ? h('article', attributes, h('div', { class: 'first' }, first))
    : h('details', { ...attributes, 'data-key': key }, h('summary', { class: 'first' }, first), h('div', { class: 'more' }, rest))
}
const labelled = (label, text) => h('p', { class: 'labelled' }, h('span', {}, label), h('span', {}, text))

// --- Sessions ----------------------------------------------------------------------------------

const workerLine = worker => h('li', { class: `worker is-${worker.tone}` },
  h('p', {}, h('i', { class: 'dot' }), h('span', {}, h('b', {}, worker.name), ' · ', h('span', { class: 'said' }, `${worker.said}${worker.since === null ? '' : ` ${age(worker.since)}`}`))),
  worker.detail !== null && h('p', { class: 'dim' }, worker.detail))

function sessionEntry(session) {
  const { context, wait, workers } = session
  const waiting = workers.filter(worker => worker.tone === 'waiting').length
  const unsent = session.machine === null ? 0 : session.agents - workers.length
  return entry({
    key: session.key,
    tone: wait === null ? 'live' : wait.kind === 'operator' ? 'waiting' : 'done',
    first: [
      h('p', { class: 'title' }, h('i', { class: 'dot' }), h('b', {}, session.name)),
      h('p', { class: 'dim' }, dots([session.role, session.fast && 'voie rapide', session.machine !== null && `remote ${session.machine}`, session.account,
        session.agents > 0 && `${session.agents} worker${session.agents > 1 ? 's' : ''}`,
        context !== null && h('span', { class: context.past && 'past' }, `${context.percent}%${context.past ? ' past the gate' : ''}`), context !== null && age(context.at)])),
      wait !== null && h('p', { class: 'said' }, `Status: ${statusText(wait)}`),
      wait?.kind === 'operator' && h('p', { class: 'cut' }, `Blocks: ${wait.blocks ?? 'unsaid'}`),
      waiting > 0 && h('p', { class: 'said is-waiting' }, `workers · ${waiting} waiting for you`),
    ],
    more: [
      session.still !== null && h('div', { class: 'part' }, h('p', { class: 'is-waiting said' }, 'Nobody works — waiting on:'), session.still.map(line => h('p', {}, stillText(line)))),
      session.unattended.map(line => h('div', { class: line.anomaly && 'is-waiting said' }, labelled(line.label, dots([line.text, line.on, line.since !== null && minute(line.since)])))),
      (workers.length > 0 || unsent > 0) && h('div', { class: 'part' }, h('p', { class: 'dim' }, 'workers'), h('ul', { class: 'workers' }, workers.map(workerLine)),
        unsent > 0 && h('p', { class: 'dim' }, `${unsent} more on ${session.machine}, not detailed`)),
    ],
  })
}

/** What a separate page of quick figures would say, in one line at the head of the tab: each figure leads to its entries. */
function figures({ state: { counts }, sessions: list, decisions: { entries } }) {
  const figure = (count, one, many, tone, href) => h(href === null ? 'p' : 'a', { class: `figure is-${count === 0 ? 'idle' : tone}`, href },
    h('b', {}, count), h('span', {}, count > 1 ? many : one))
  // Another machine sends only its workers waiting on him: its busy ones are not known here.
  const busy = list.flatMap(session => session.workers).filter(worker => worker.tone === 'busy').length
  return h('div', { class: 'figures', 'data-figures': true }, figure(counts.questions, 'question', 'questions', 'waiting', '/questions'),
    figure(counts.decisions, 'décision', 'décisions', 'error', '/decisions'), figure(entries.filter(one => one.kind === 'merge').length, 'dont PR à fusionner', 'dont PR à fusionner', 'done', '/decisions'),
    figure(busy, 'worker occupé ici', 'workers occupés ici', 'live', null))
}

const sessions = ({ sessions: list, ...data }) => [figures({ sessions: list, ...data }), head('Sessions'), list.length === 0 ? note('no live session') : list.map(sessionEntry)]

// --- Questions and Décisions -------------------------------------------------------------------

const KINDS = [
  { kind: 'dialog', head: 'Autorisations', tone: 'error' },
  { kind: 'question', head: 'Questions à trancher', tone: 'waiting' },
  { kind: 'merge', head: 'Fusions à valider', tone: 'done' },
  { kind: 'trial', head: 'Essais demandés', tone: 'live' },
]
/** Past this many letters a text may be cut in its card: the card then opens on it whole. */
const CUT = 70

const askedParts = ({ context, question, choices, recommended, why }) => [
  context !== null && prose(context),
  h('div', { class: 'ask' }, prose(question)),
  choices.length > 0 && h('ul', { class: 'choices' }, choices.map(({ letter, text }) => h('li', { class: letter === recommended && 'is-done said' },
    h('b', {}, `[${letter}]`), h('span', {}, text, letter === recommended && '  ★')))),
  why !== null && prose(`★ Recommendation: ${recommended === null ? '' : `${recommended} — `}${why}`),
]

const waitingEntry = tone => one => {
  const isCut = one.what.length > CUT || (one.detail ?? '').length > CUT || (one.blocks ?? '').length > CUT
  return entry({
    key: one.id, tone,
    first: [
      h('p', { class: 'title cut' }, h('b', {}, one.asked?.urgent && 'Urgent — ', one.link !== null && [out(one.link.href, one.link.text), ' · '], joined(one.what))),
      one.detail !== null && h('p', { class: 'cut' }, one.detail),
      one.blocks !== null && h('p', { class: 'cut' }, `bloque : ${one.blocks}`),
      h('p', { class: 'dim' }, dots([sinceText(one.since), `onglet ${one.tab}`, one.machine])),
    ],
    // With nothing but its own cut lines to show, the tap alone uncuts them.
    more: one.asked !== null ? askedParts(one.asked) : isCut ? [h('span', { class: 'whole' })] : [],
  })
}

const waiting = (list, none) => (list.length === 0 ? note(none) : KINDS.map(({ kind, head: words, tone }) => {
  const own = list.filter(one => one.kind === kind)
  return own.length > 0 && [head(`${words} (${own.length})`, tone), own.map(waitingEntry(tone))]
}))
const questions = ({ questions: list }) => waiting(list, 'Aucune question pour vous.')
const decisions = ({ decisions: { entries, machines } }) => [waiting(entries, 'Aucune décision à prendre.'),
  machines.length > 0 && note(`Fusions et essais non portés jusqu’ici : ${machines.join(', ')}.`)]

// --- Réponses ----------------------------------------------------------------------------------

function answerEntry(one) {
  const short = one.answer === null ? null : shortAnswer(one.answer)
  return entry({
    key: one.id, tone: one.open ? 'waiting' : 'answer',
    first: [
      h('p', { class: 'dim' }, dots([when(one.at), h('span', { class: 'who' }, one.name), one.machine, one.open && h('span', { class: 'said' }, `unanswered${one.nudgedAt === null ? '' : `, nudged ${when(one.nudgedAt)}`}`)])),
      h('p', { class: 'title words' }, h('b', {}, `❯ ${joined(one.words)}`)),
      short !== null && (short.cut ? h('div', { class: 'short' }, short.lines.map(line => h('p', {}, line))) : prose(one.answer)),
      short?.cut && h('p', { class: 'fold' }, h('span', { class: 'closed' }, `▸ Déplier … ${short.left > 0 ? `(+${short.left} ligne${short.left > 1 ? 's' : ''})` : ''}`), h('span', { class: 'open' }, '▾ Replier')),
    ],
    more: [short?.cut && prose(one.answer)],
  })
}

function answers({ answers: list }) {
  const open = list.filter(one => one.open)
  return [list.length === 0 ? note('No question of yours in the store.') : list.map(answerEntry),
    open.length === 0 ? note('Nothing unanswered.') : [head(`Unanswered (${open.length})`, 'waiting'), open.map(one => h('p', { class: 'cut is-waiting said' }, `• ${when(one.at)} · ${one.name} · ${one.machine}: ${one.words}`))]]
}

// --- Demandes ----------------------------------------------------------------------------------

const REQUEST_TONES = { 'reçue': 'waiting', 'en cours': 'live', 'à confirmer': 'waiting', 'preuve attendue': 'live', 'à clore': 'done', illisible: 'error', 'prouvée': 'done', 'terminée': 'idle', 'abandonnée': 'idle' }
const PR_WORDS = { MERGED: 'fusionnée', OPEN: 'ouverte', CLOSED: 'fermée sans fusion' }

const requestEntry = one => entry({
  key: `${one.closed}|${one.key}`, tone: REQUEST_TONES[one.state],
  first: [
    h('p', { class: 'dim' }, h('span', { class: 'said' }, one.state), ' ', hourOrDay(one.saidAt), one.cause !== null && ` — ${one.cause}`),
    h('p', { class: 'title line' }, joined(one.label)),
  ],
  more: [
    one.waits !== null && h('p', { class: one.waits.him && 'said is-waiting' }, `Attend : ${one.waits.him ? 'vous — ' : ''}${one.waits.on}`),
    h('p', { class: 'words' }, h('b', {}, joined(one.words))),
    h('p', { class: 'dim' }, `dite le ${dayAt(one.saidAt)} · ${one.holder}`),
    one.rows.map(row => h('p', { class: 'dim' }, dots([`ligne ${row.id} (${row.closed ? 'close' : 'ouverte'})`, ...row.prs.map(pr => [pull(pr.ref), ` ${pr.state === null ? 'état non lu' : PR_WORDS[pr.state]}`])]))),
    one.rows.flatMap(row => row.proofs.map(proof => h('p', { class: 'dim' }, `ligne ${row.id} : preuve ${proof.machine} ${provedAt(proof.at)}`))),
    one.closed && one.outcome !== '' && h('p', { class: 'dim' }, `${one.state === 'abandonnée' ? 'Raison' : 'Résultat'} : ${one.outcome}`),
  ],
})

function requests({ requests: { requests: list, machines } }) {
  const [open, closed] = [list.filter(one => !one.closed), list.filter(one => one.closed)]
  return [open.length === 0 ? note('Aucune demande ouverte.') : [head(`Ouvertes (${open.length})`), open.map(requestEntry)],
    closed.length > 0 && [head(`Closes depuis moins de 48 h (${closed.length})`), closed.map(requestEntry)],
    machines.length > 0 && note(`Demandes des autres machines non montrées : ${machines.join(', ')}.`)]
}

// --- Rapports ----------------------------------------------------------------------------------

/** How many reports are listed before a search, and how many a search shows. */
const REPORTS_SHOWN = 30

const reportLine = report => h('a', { class: 'entry report', href: reportPath(report), 'data-entry': `${report.project}/${report.file}` },
  h('p', { class: 'title cut' }, h('b', {}, joined(report.title))), h('p', { class: 'dim' }, dots([when(report.at), report.project])))

function reports({ reports: list }) {
  const texts = list.map(report => plain(`${report.title} ${report.project} ${report.file}`))
  const found = h('div', { class: 'found' })
  const field = h('input', { type: 'search', name: 'rapport', placeholder: 'Chercher un rapport', 'aria-label': 'Chercher un rapport', autocomplete: 'off', oninput: () => show() })
  function show() {
    const words = plain(field.value).split(/\s+/).filter(Boolean)
    const kept = list.filter((_, k) => words.every(word => texts[k].includes(word)))
    found.replaceChildren(...kept.slice(0, REPORTS_SHOWN).map(reportLine),
      ...(kept.length === 0 ? [note('Aucun rapport.')] : kept.length > REPORTS_SHOWN ? [note(`Les ${REPORTS_SHOWN} plus récents sur ${kept.length}.`)] : []))
  }
  show()
  return [field, found]
}

const report = ({ report: one }) => [h('a', { class: 'back', href: '/rapports' }, '‹ Rapports'), h('p', { class: 'dim' }, dots([when(one.at), one.project])), h('article', { class: 'md' }, nodesOf(markdown(one.text)))]

// --- the page ----------------------------------------------------------------------------------

const PAGES = { sessions, questions, answers, decisions, requests, reports, report }

const bar = (route, counts) => h('nav', { class: 'tabs', 'aria-label': 'Onglets' }, TABS.map(({ page, path, name }) => {
  const count = counts?.[page] ?? 0
  return h('a', { href: path, class: 'tab', 'aria-current': (route.page === page || (route.page === 'report' && page === 'reports')) && 'page' },
    icon(page), h('span', {}, name), count > 0 && h('b', { class: 'count' }, count))
}))

const FAILURES = {
  missing: { title: 'Introuvable', text: 'Cette page n’existe pas ou plus.' },
  unreachable: { title: 'Injoignable', text: 'Le serveur ne répond pas, ou ta connexion a expiré : recharge la page.' },
  unknown: { title: 'Illisible', text: 'Le serveur a répondu autre chose que ce que la page attend : recharge la page.' },
}

export function draw({ route, data, linked }) {
  const page = PAGES[route.page]
  const failed = data.error !== undefined || page === undefined ? FAILURES[data.error ?? 'missing'] : null
  const title = failed?.title ?? TABS.find(one => one.page === route.page)?.name ?? data.report.title
  return {
    title,
    nodes: [bar(route, data.state?.counts), h('p', { class: 'lost', 'data-link': linked, role: 'status' }),
      h('main', { class: `page-${route.page}` }, h('h1', { class: 'unseen' }, title), failed === null ? page(data) : [head(failed.title), h('p', {}, failed.text), data.detail && note(data.detail)])],
    // His own questions are read from the last one, as the panel opens them.
    ...(route.page === 'answers' && failed === null ? { enter: () => window.scrollTo(0, document.documentElement.scrollHeight) } : {}),
  }
}
