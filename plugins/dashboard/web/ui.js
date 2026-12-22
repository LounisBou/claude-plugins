// Variant A, « Registre »: a ledger. One rail names every session, a page is one long sheet read by scrolling,
// an index of its sections kept in sight.
import { h } from './lib/dom.js'
import { bareName, holdText, plural, PRESENCE, STATE_ORDER, STATES, when } from './lib/format.js'
import { askedItem, countLine, empty, failure, finder, findText, goalItem, labelNodes, linkMark, prose, prSections, questionBody, questionTitle, reportItem, rowItem, stateBar, stateTag, todoItem } from './lib/parts.js'
import { orchestrationPath, SECTIONS } from './lib/routes.js'

const REPORTS_SHOWN = 8
const isQuiet = card => card.presence === 'none' || card.presence === 'asleep'
const hasNothing = card => card.rows.open + card.prs + card.questions + card.todos === 0
const GROUPS = [
  ['Orchestrations', card => card.role === 'orchestrator' && !(isQuiet(card) && hasNothing(card))],
  ['Coordination et audits', card => card.role !== 'orchestrator'],
  ['Au repos', card => card.role === 'orchestrator' && isQuiet(card) && hasNothing(card)],
]

const presence = card => h('span', { class: `presence is-${card.presence}`, title: PRESENCE[card.presence] })

function rail(route, state, linked) {
  const entry = (href, text, count, current) => h('a', { href, 'aria-current': current && 'page' }, h('span', {}, text), count > 0 && h('b', {}, count))
  const { totals } = state
  return h('nav', { class: 'rail', 'data-scroll': 'rail', 'aria-label': 'Navigation' },
    h('div', { class: 'rail-head' }, h('a', { class: 'brand', href: '/' }, 'supervision'), linkMark(linked),
      h('button', { type: 'button', class: 'menu', 'aria-expanded': 'false', onclick: event => {
        const open = document.body.classList.toggle('rail-open')
        event.currentTarget.setAttribute('aria-expanded', String(open))
      } }, 'Menu')),
    h('div', { class: 'rail-body' },
      entry('/', 'Registre', 0, route.page === 'home'),
      entry('/questions', 'Questions en attente', totals.questions, route.page === 'questions'),
      entry('/rapports', 'Rapports et artefacts', totals.reports, route.page === 'reports' || route.page === 'report'),
      GROUPS.map(([title, test]) => {
        const cards = state.cards.filter(test)
        return cards.length > 0 && [h('h2', {}, title), cards.map(card => h('a', { href: orchestrationPath(card.id), 'aria-current': route.id === card.id && 'page' }, presence(card), h('span', {}, bareName(card.name)), card.rows.open > 0 && h('b', {}, card.rows.open)))]
      })))
}

// `spare`: left out of a phone's line when it is zero.
const figure = (label, value, tone, spare = tone !== undefined) => h('span', {
  class: `fig${value === 0 ? ' zero' : ''}${spare ? ' spare' : ''}${tone !== undefined && value > 0 ? ` s-${tone}` : ''}`, 'data-label': value === 1 ? label.replace(/s$/, '') : label,
}, value)

// Another machine's record is not read here: its rows are unknown, never none.
const linesUnread = card => card.presence === 'remote' && card.projects.length === 0

const line = card => h('a', { class: 'line', href: orchestrationPath(card.id), 'data-card': card.id },
  h('span', { class: 'who' }, presence(card), h('b', {}, bareName(card.name)), h('small', {}, `${card.machine}, ${PRESENCE[card.presence]}`)),
  linesUnread(card) ? h('span', { class: 'fig zero', 'data-label': 'lignes', title: 'Ses lignes sont sur l’autre machine, elles ne sont pas lues ici' }, '?') : figure('lignes', card.rows.open), h('span', { class: 'split' }, stateBar(card.rows)),
  figure('échues', card.rows.due, 'due'), figure('à lancer', card.rows.ready, 'ready'),
  figure('PR', card.prs), figure('questions', card.questions, 'due', false), figure('à faire', card.todos, undefined, true),
  h('span', { class: `fig${card.goals.total === 0 ? ' zero spare' : ''}`, 'data-label': 'objectifs' }, card.goals.total === 0 ? 0 : `${card.goals.met}/${card.goals.total}`))

const HEADINGS = ['Session', 'Lignes', 'Répartition', 'Échues', 'À lancer', 'PR', 'Questions', 'À faire', 'Objectifs']

function home({ state }) {
  const { totals } = state
  return [
    h('header', { class: 'head' }, h('h1', {}, 'Registre'),
      h('p', { class: 'sum' }, [plural(totals.rows, 'ligne ouverte', 'lignes ouvertes'), plural(totals.prs, 'PR ouverte', 'PR ouvertes'), plural(totals.questions, 'question en attente', 'questions en attente'), plural(totals.todos, 'demande')].join(' · ')),
      h('p', { class: 'dim' }, state.readAt === null ? 'Aucun relevé de la machine.' : `Relevé de ${state.machine} : ${when(state.readAt)}`)),
    h('p', { class: 'legend' }, STATE_ORDER.map(stateTag)),
    GROUPS.map(([title, test]) => {
      const cards = state.cards.filter(test)
      return cards.length > 0 && h('section', { class: 'table' }, h('h2', {}, title), h('div', { class: 'line heads', 'aria-hidden': 'true' }, HEADINGS.map(text => h('span', {}, text))), cards.map(line))
    }),
  ]
}

const rowSummary = row => [
  h('span', { class: 'num' }, row.id), h('span', { class: 'cell-state' }, stateTag(row.state)),
  h('span', { class: 'label' }, labelNodes(row)), h('span', { class: 'blocker' }, holdText(row)),
]

const NAMES = { lignes: 'Lignes', pr: 'PR', objectifs: 'Objectifs', questions: 'Questions', todo: 'À faire', rapports: 'Rapports' }

function orchestration({ detail, reports }, section) {
  const items = detail.rowList.map(row => ({ node: rowItem(row, rowSummary), text: findText(row), state: row.state }))
  const find = finder({ name: 'lignes', placeholder: 'Chercher dans les lignes', items, states: detail.rows })
  const own = reports.filter(report => report.orchestration === detail.id)
  const counts = { lignes: detail.rows.open, pr: detail.prs, objectifs: detail.goalList.length, questions: detail.questions, todo: detail.todoList.length, rapports: own.length }
  const part = (name, ...children) => h('section', { id: name, class: 'part' }, h('h2', {}, NAMES[name], ' ', h('small', {}, counts[name])), children)
  const to = name => event => {
    event.preventDefault()
    history.replaceState(null, '', orchestrationPath(detail.id, name))
    document.getElementById(name)?.scrollIntoView()
  }
  return [
    h('header', { class: 'head' }, h('h1', {}, bareName(detail.name)),
      h('p', { class: 'sum' }, [detail.machine, PRESENCE[detail.presence], detail.context !== null && detail.context > 0 && `contexte ${detail.context} %`, detail.projects.length > 0 && `projet ${detail.projects.join(', ')}`].filter(Boolean).join(' · ')),
      detail.presence === 'remote' && h('p', { class: 'dim' }, 'Ses lignes sont sur l’autre machine : seules ses PR, questions et demandes sont lues ici.'),
      detail.aims.length > 0 && h('details', { class: 'aim', 'data-key': 'aim' }, h('summary', {}, 'But'), detail.aims.map(prose)),
      detail.agents.length > 0 && h('p', { class: 'dim' }, `Agents : ${detail.agents.join(', ')}`)),
    h('nav', { class: 'index', 'aria-label': 'Sections' }, SECTIONS.map(name => h('a', { href: orchestrationPath(detail.id, name), class: counts[name] === 0 && 'zero', onclick: to(name) }, NAMES[name], ' ', h('b', {}, counts[name])))),
    part('lignes', items.length === 0 ? [countLine(detail.records)] : [h('div', { class: 'tools' }, find.input, find.chips), countLine(detail.records), h('div', { class: 'rows' }, items.map(one => one.node)), find.none]),
    part('pr', prSections(detail.prList)),
    part('objectifs', detail.goalList.length === 0 ? empty('Aucun objectif écrit.') : detail.goalList.map(goalItem)),
    part('questions', detail.questionList.length + detail.askedList.length === 0 ? empty('Aucune question.') : [
      detail.questionList.map(question => questionBox(question, question.status === 'open')),
      detail.askedList.length > 0 && [h('h3', {}, 'Posées par l’opérateur'), detail.askedList.map(askedItem)]]),
    part('todo', detail.todoList.length === 0 ? empty('Rien à faire.') : detail.todoList.map(todoItem)),
    part('rapports', own.length === 0 ? empty('Aucun rapport.') : [own.slice(0, REPORTS_SHOWN).map(reportItem),
      own.length > REPORTS_SHOWN && detail.projects.map(project => h('a', { class: 'more', href: `/rapports/${encodeURIComponent(project)}` }, `Tous les rapports de ${project}`))]),
  ]
}

const questionBox = (question, open, link = null) => h('details', { class: `question${question.urgent ? ' urgent' : ''}`, 'data-key': question.id, open },
  h('summary', {}, h('span', { class: 'label' }, question.urgent && h('b', { class: 'tag bad' }, 'urgent '), questionTitle(question)), h('time', {}, when(question.at))),
  link, questionBody(question))

const questions = ({ questions: list }) => [
  h('header', { class: 'head' }, h('h1', {}, 'Questions en attente'), h('p', { class: 'dim' }, 'Lecture seule : la réponse se donne dans la session.')),
  list.length === 0 ? empty('Aucune question en attente.') : list.map(question => questionBox(question, true, h('p', { class: 'from' }, h('a', { href: orchestrationPath(question.orchestration) }, question.asker)))),
]

function reportsPage({ reports }, project) {
  const list = project === null ? reports : reports.filter(report => report.project === project)
  const projects = [...new Set(reports.map(report => report.project))].sort()
  const items = list.map(report => ({ node: reportItem(report), text: `${report.title} ${report.file} ${report.project}` }))
  const find = finder({ name: 'rapports', placeholder: 'Chercher un rapport', items })
  return [
    h('header', { class: 'head' }, h('h1', {}, 'Rapports et artefacts'), h('p', { class: 'sum' }, plural(list.length, 'rapport'))),
    h('div', { class: 'tools' }, find.input, h('div', { class: 'chips' },
      [null, ...projects].map(name => h('a', { class: 'chip', href: name === null ? '/rapports' : `/rapports/${encodeURIComponent(name)}`, 'aria-current': name === project && 'page' }, name ?? 'Tous')))),
    h('div', { class: 'reports' }, items.map(one => one.node)), find.none,
  ]
}

const reportPage = ({ report }) => [
  h('header', { class: 'head' }, h('p', { class: 'dim' }, h('a', { href: `/rapports/${encodeURIComponent(report.project)}` }, `Rapports de ${report.project}`)), h('p', { class: 'sum' }, `${report.file} · ${when(report.at)}`)),
  h('article', { class: 'reader' }, prose(report.text)),
]

const PAGES = {
  home: data => ({ title: 'Registre', body: home(data) }),
  orchestration: (data, route) => ({ title: bareName(data.detail.name), body: orchestration(data, route.section) }),
  questions: data => ({ title: 'Questions', body: questions(data) }),
  reports: (data, route) => ({ title: 'Rapports', body: reportsPage(data, route.project) }),
  report: data => ({ title: data.report.title, body: reportPage(data) }),
}

/** The page at `route` drawn from `data`: its title, its nodes, and where the reader enters it. */
export function draw({ route, data, linked }) {
  document.body.classList.remove('rail-open')
  const page = PAGES[route.page]
  if (data.error !== undefined || page === undefined) {
    const { title, text } = failure(data.error ?? 'missing')
    return { title, nodes: [h('main', { class: 'alone' }, h('h1', {}, title), h('p', {}, text), h('a', { href: '/' }, 'Retour au registre'))] }
  }
  const { title, body } = page(data, route)
  return {
    title,
    nodes: [rail(route, data.state, linked), h('main', {}, body)],
    enter: route.section === null || route.section === undefined ? undefined : () => document.getElementById(route.section)?.scrollIntoView(),
  }
}
