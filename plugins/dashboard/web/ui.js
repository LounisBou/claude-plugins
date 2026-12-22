// Variant B, « Cartes »: one card per orchestration, everything reached with the thumb. A bar at the foot of the
// phone holds the pages, then, inside an orchestration, its sections, shown one at a time.
import { h } from './lib/dom.js'
import { bareName, holdText, plural, PRESENCE, STATE_ORDER, STATES, when } from './lib/format.js'
import { askedItem, countLine, empty, failure, finder, findText, goalItem, labelNodes, linkMark, prose, prSections, questionBody, questionTitle, reportItem, rowItem, stateBar, stateTag, todoItem } from './lib/parts.js'
import { orchestrationPath, SECTIONS } from './lib/routes.js'

const isQuiet = card => card.presence === 'none' || card.presence === 'asleep'
const hasNothing = card => card.rows.open + card.prs + card.questions + card.todos === 0
// Another machine's record is not read here: its rows are unknown, never none.
const linesUnread = card => card.presence === 'remote' && card.projects.length === 0

const ICONS = {
  home: 'M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  questions: 'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
  reports: 'M6 2h8l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm2 10v2h8v-2zm0 4v2h6v-2z',
  lignes: 'M3 5h3v3H3zm5 0h13v3H8zM3 10.500h3v3H3zm5 0h13v3H8zM3 16h3v3H3zm5 0h13v3H8z',
  pr: 'M6 3a3 3 0 0 1 1 5.800v6.400a3 3 0 1 1-2 0V8.800A3 3 0 0 1 6 3zm7 2V2l5 4-5 4V7h-2V5zm4 5h2v5.200a3 3 0 1 1-2 0z',
  objectifs: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 4a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  todo: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm6.500 13.500 7-7-1.800-1.800-5.200 5.200-2.700-2.700L6 12z',
  back: 'M15 4 7 12l8 8 2-2-6-6 6-6z',
}
ICONS.rapports = ICONS.reports
const icon = name => h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true' }, h('path', { d: ICONS[name], fill: 'currentColor', 'fill-rule': 'evenodd' }))

const tab = ({ href, name, text, count, current, hot }) => h('a', { href, class: 'tab', 'aria-current': current && 'page' },
  h('span', { class: 'tab-icon' }, icon(name), count > 0 && h('b', { class: hot ? 'badge hot' : 'badge' }, count > 99 ? '99+' : count)), h('span', {}, text))

const pagesBar = (route, state) => h('nav', { class: 'tabs', 'aria-label': 'Pages' },
  tab({ href: '/', name: 'home', text: 'Accueil', count: 0, current: route.page === 'home' }),
  tab({ href: '/questions', name: 'questions', text: 'Questions', count: state.totals.questions, hot: true, current: route.page === 'questions' }),
  tab({ href: '/rapports', name: 'reports', text: 'Rapports', count: 0, current: route.page === 'reports' || route.page === 'report' }))

const top = (title, linked, back) => h('header', { class: 'top' },
  back !== undefined && h('a', { class: 'back', href: back.href, 'aria-label': back.text }, icon('back')), h('h1', {}, title), linkMark(linked))

const presence = card => h('span', { class: `presence is-${card.presence}` }, `${card.machine}, ${PRESENCE[card.presence]}`)
const pill = (count, one, many, hot) => count > 0 && h('span', { class: hot ? 'pill hot' : 'pill' }, h('b', {}, count), ` ${count > 1 ? many : one}`)

const cardOf = card => h('a', { class: `card is-${card.presence}`, href: orchestrationPath(card.id), 'data-card': card.id },
  h('div', { class: 'card-head' }, h('h3', {}, bareName(card.name)), presence(card)),
  h('p', { class: 'big' }, h('b', {}, linesUnread(card) ? '?' : card.rows.open), linesUnread(card) ? ' lignes, non lues ici' : card.rows.open > 1 ? ' lignes ouvertes' : ' ligne ouverte'),
  stateBar(card.rows),
  h('p', { class: 'pills' }, STATE_ORDER.slice(0, 2).map(state => card.rows[state] > 0 && h('span', { class: `pill s-${state}` }, stateTag(state), ' ', h('b', {}, card.rows[state]))),
    pill(card.questions, 'question', 'questions', true), h('span', { class: 'pill' }, h('b', {}, card.prs), ' PR'), card.questions === 0 && h('span', { class: 'pill' }, h('b', {}, 0), ' question'), pill(card.todos, 'à faire', 'à faire'),
    card.goals.total > 0 && h('span', { class: 'pill' }, h('b', {}, `${card.goals.met}/${card.goals.total}`), ' objectifs')))

const miniOf = card => h('a', { class: 'mini', href: orchestrationPath(card.id), 'data-card': card.id }, h('b', {}, bareName(card.name)), h('small', {}, [`${card.machine}, ${PRESENCE[card.presence]}`, card.todos > 0 && `${card.todos} à faire`].filter(Boolean).join(', ')),
  card.questions > 0 && h('span', { class: 'badge hot' }, card.questions))

function home({ state }) {
  const { totals } = state
  const main = state.cards.filter(card => card.role === 'orchestrator' && !(isQuiet(card) && card.rows.open + card.prs + card.questions === 0))
  const rest = state.cards.filter(card => card.role === 'orchestrator' && !main.includes(card))
  const others = state.cards.filter(card => card.role !== 'orchestrator')
  return [
    h('section', { class: 'hero' }, h('p', { class: 'big' }, h('b', {}, totals.rows), totals.rows > 1 ? ' lignes ouvertes' : ' ligne ouverte'),
      h('p', {}, `${plural(totals.prs, 'PR ouverte', 'PR ouvertes')}, ${plural(totals.todos, 'demande')}. ${state.readAt === null ? 'Aucun relevé.' : `Relevé de ${when(state.readAt)}.`}`),
      totals.questions > 0 && h('a', { class: 'call', href: '/questions' }, `${plural(totals.questions, 'question attend', 'questions attendent')} ta réponse`)),
    h('div', { class: 'grid' }, main.map(cardOf)),
    others.length > 0 && [h('h2', {}, 'Coordination et audits'), h('div', { class: 'minis' }, others.map(miniOf))],
    rest.length > 0 && [h('h2', {}, 'Au repos'), h('div', { class: 'minis' }, rest.map(miniOf))],
  ]
}

const NAMES = { lignes: 'Lignes', pr: 'PR', objectifs: 'Objectifs', questions: 'Questions', todo: 'À faire', rapports: 'Rapports' }
const rowSummary = row => [
  h('span', { class: 'row-top' }, stateTag(row.state), h('span', { class: 'num' }, row.id)),
  h('span', { class: 'label' }, labelNodes(row)), h('span', { class: 'hold' }, holdText(row)),
]

const questionCard = (question, open, link = null) => h('details', { class: `question${question.urgent ? ' urgent' : ''}`, 'data-key': question.id, open },
  h('summary', {}, h('span', { class: 'label' }, questionTitle(question)), h('span', { class: 'meta' }, question.urgent && h('b', { class: 'pill hot' }, 'urgent'), h('time', {}, when(question.at)))),
  link, questionBody(question))

const SECTION_BODY = {
  lignes: ({ detail }) => {
    if (detail.rowList.length === 0) return countLine(detail.records)
    const items = detail.rowList.map(row => ({ node: rowItem(row, rowSummary), text: findText(row), state: row.state }))
    const find = finder({ name: 'lignes', placeholder: 'Chercher dans les lignes', items, states: detail.rows })
    return [h('div', { class: 'tools' }, find.input, find.chips), countLine(detail.records),
      h('div', { class: 'board' }, STATE_ORDER.filter(state => detail.rows[state] > 0).map(state =>
        h('section', { class: `lane is-${state}` }, h('h2', {}, stateTag(state), h('small', {}, detail.rows[state])), items.filter(one => one.state === state).map(one => one.node)))), find.none]
  },
  pr: ({ detail }) => (detail.prList.length === 0 ? empty('Aucune PR.') : h('div', { class: 'stack' }, prSections(detail.prList))),
  objectifs: ({ detail }) => (detail.goalList.length === 0 ? empty('Aucun objectif écrit.') : [detail.aims.map(aim => h('div', { class: 'aim' }, prose(aim))), h('div', { class: 'stack' }, detail.goalList.map(goalItem))]),
  questions: ({ detail }) => (detail.questionList.length + detail.askedList.length === 0 ? empty('Aucune question.') : [
    h('div', { class: 'stack' }, detail.questionList.map(question => questionCard(question, question.status === 'open'))),
    detail.askedList.length > 0 && [h('h2', {}, 'Posées par l’opérateur'), h('div', { class: 'stack' }, detail.askedList.map(askedItem))]]),
  todo: ({ detail }) => (detail.todoList.length === 0 ? empty('Rien à faire.') : h('div', { class: 'stack' }, detail.todoList.map(todoItem))),
  rapports: ({ detail, reports }) => {
    const own = reports.filter(report => report.orchestration === detail.id)
    return own.length === 0 ? empty('Aucun rapport.') : reportList(own)
  },
}

function reportList(list) {
  const items = list.map(report => ({ node: reportItem(report), text: `${report.title} ${report.file} ${report.project}` }))
  const find = finder({ name: 'rapports', placeholder: 'Chercher un rapport', items })
  return [h('div', { class: 'tools' }, find.input), h('div', { class: 'stack' }, items.map(one => one.node)), find.none]
}

function orchestration(data, route) {
  const { detail, reports } = data
  const section = route.section ?? 'lignes'
  const counts = { lignes: detail.rows.open, pr: detail.prs, objectifs: detail.goalList.length, questions: detail.questions, todo: detail.todoList.length, rapports: reports.filter(report => report.orchestration === detail.id).length }
  return {
    title: bareName(detail.name), back: { href: '/', text: 'Accueil' },
    bar: h('nav', { class: 'tabs sections', 'aria-label': 'Sections' }, SECTIONS.map(name => tab({ href: orchestrationPath(detail.id, name), name, text: NAMES[name], count: counts[name], hot: name === 'questions', current: name === section }))),
    body: [
      h('p', { class: 'under' }, presence(detail), detail.context > 0 && h('span', {}, `contexte ${detail.context} %`), detail.agents.length > 0 && h('span', {}, `${plural(detail.agents.length, 'agent')} : ${detail.agents.map(name => name.replace(/^Work: /, '')).join(', ')}`)),
      detail.presence === 'remote' && section === 'lignes' && h('p', { class: 'empty' }, 'Ses lignes sont sur l’autre machine : seules ses PR, questions et demandes sont lues ici.'),
      h('div', { class: `section at-${section}` }, SECTION_BODY[section](data)),
    ],
  }
}

const PAGES = {
  home: data => ({ title: 'Supervision', body: home(data) }),
  orchestration,
  questions: ({ questions }) => ({ title: 'Questions', body: [h('p', { class: 'under' }, 'Lecture seule : la réponse se donne dans la session.'),
    questions.length === 0 ? empty('Aucune question en attente.') : h('div', { class: 'stack' }, questions.map(question => questionCard(question, true, h('p', { class: 'from' }, h('a', { href: orchestrationPath(question.orchestration) }, question.asker)))))] }),
  reports: ({ reports }, { project }) => ({ title: 'Rapports et artefacts', body: [
    h('div', { class: 'projects' }, [null, ...new Set(reports.map(report => report.project))].map(name => h('a', { class: 'chip', href: name === null ? '/rapports' : `/rapports/${encodeURIComponent(name)}`, 'aria-current': name === project && 'page' }, name ?? 'Tous'))),
    reportList(project === null ? reports : reports.filter(report => report.project === project))] }),
  report: ({ report }) => ({ title: report.project, back: { href: `/rapports/${encodeURIComponent(report.project)}`, text: 'Rapports' }, body: h('article', { class: 'reader' }, h('p', { class: 'under' }, `${report.file}, ${when(report.at)}`), prose(report.text)) }),
}

/** The page at `route` drawn from `data`: its title and its nodes, the bar last, under the thumb. */
export function draw({ route, data, linked }) {
  const page = PAGES[route.page]
  if (data.error !== undefined || page === undefined) {
    const { title, text } = failure(data.error ?? 'missing')
    return { title, nodes: [h('main', { class: 'alone' }, h('h1', {}, title), h('p', {}, text), h('a', { class: 'call', href: '/' }, 'Retour à l’accueil'))] }
  }
  const { title, body, back, bar } = page(data, route)
  return { title, nodes: [top(title, linked, back), bar ?? pagesBar(route, data.state), h('main', {}, body)] }
}
