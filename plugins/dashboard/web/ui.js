// Variant C, « Salle de contrôle »: dark, read by state before it is read by orchestration. A strip of five
// states stands on every page; the home is a wall where each open row is one lamp, and a lamp opens beside the wall.
import { h, stateIcon } from './lib/dom.js'
import { bareName, holdText, plural, PRESENCE, splitLabel, STATE_ORDER, STATES, when } from './lib/format.js'
import { askedItem, countLine, empty, failure, finder, findText, goalItem, labelNodes, linkMark, prose, prSections, questionBody, questionTitle, reportItem, rowFacts, rowItem, stateTag, todoItem } from './lib/parts.js'
import { orchestrationPath, rowPath } from './lib/routes.js'

const hasNothing = card => card.rows.open + card.prs + card.questions + card.todos === 0
// Another machine's record is not read here: its rows are unknown, never none.
const linesUnread = card => card.presence === 'remote' && card.projects.length === 0

function top(route, state, linked) {
  const link = (href, text, count, current) => h('a', { href, 'aria-current': current && 'page' }, text, count > 0 && h('b', {}, count))
  const total = name => state.cards.reduce((sum, card) => sum + card.rows[name], 0)
  return h('header', { class: 'top' },
    h('nav', { class: 'pages', 'aria-label': 'Pages' },
      link('/', 'Mur', 0, route.page === 'home' || route.page === 'row'), link('/questions', 'Questions', state.totals.questions, route.page === 'questions'),
      link('/rapports', 'Rapports', 0, route.page === 'reports' || route.page === 'report'), linkMark(linked)),
    h('nav', { class: 'strip', 'aria-label': 'États' }, STATE_ORDER.map(name => h('a', { href: `/etat/${name}`, class: `lit-${name}${total(name) === 0 ? ' none' : ''}`, 'aria-current': route.state === name && 'page', title: STATES[name].hint },
      h('b', {}, total(name)), h('span', {}, stateIcon(name), total(name) > 1 ? STATES[name].plural : STATES[name].label)))))
}

const lamp = (row, chosen) => h('a', { class: `lamp lit-${row.state}`, href: rowPath(row), 'aria-current': chosen === row && 'true', title: `${row.id} ${splitLabel(row.label).code ?? row.label}`, 'aria-label': `Ligne ${row.id}, ${STATES[row.state].label}` }, stateIcon(row.state))

const figures = card => h('span', { class: 'figures' },
  h('span', {}, h('b', {}, linesUnread(card) ? '?' : card.rows.open), card.rows.open > 1 || linesUnread(card) ? ' lignes' : ' ligne'), h('span', {}, h('b', {}, card.prs), ' PR'),
  h('span', { class: card.questions > 0 && 'alarm' }, h('b', {}, card.questions), card.questions > 1 ? ' questions' : ' question'),
  card.todos > 0 && h('span', {}, h('b', {}, card.todos), ' à faire'))

const unit = (card, rows, chosen) => h('section', { class: `unit is-${card.presence}` },
  h('a', { class: 'unit-head', href: orchestrationPath(card.id), 'data-card': card.id }, h('h2', {}, h('i', { class: `led is-${card.presence}` }), bareName(card.name)), h('small', {}, `${card.machine}, ${PRESENCE[card.presence]}`), figures(card)),
  rows.length > 0 && h('div', { class: 'lamps' }, rows.map(row => lamp(row, chosen))))

function wall({ state, rows }, chosen = null) {
  const groups = [state.cards.filter(card => card.rows.open > 0), state.cards.filter(card => card.rows.open === 0 && !hasNothing(card)), state.cards.filter(hasNothing)]
  const draw = cards => cards.map(card => unit(card, rows.filter(row => row.orchestration === card.id), chosen))
  return h('div', { class: 'wall' },
    h('p', { class: 'status' }, `${plural(state.totals.rows, 'ligne ouverte', 'lignes ouvertes')}, ${plural(state.totals.prs, 'PR ouverte', 'PR ouvertes')}. ${state.readAt === null ? 'Aucun relevé.' : `Relevé de ${when(state.readAt)}.`}`),
    h('div', { class: 'units' }, draw(groups[0])),
    groups[1].length > 0 && h('div', { class: 'units small' }, draw(groups[1])),
    groups[2].length > 0 && [h('h2', { class: 'rest' }, 'Éteintes'), h('div', { class: 'units small off' }, draw(groups[2]))])
}

const rowSummary = row => [h('span', { class: `mark lit-${row.state}` }, stateIcon(row.state), h('b', {}, row.id)), h('span', { class: 'label' }, labelNodes(row)), h('span', { class: 'hold' }, holdText(row))]

function rowPage(data, route) {
  const row = data.rows.find(one => one.project === route.project && String(one.id) === route.row)
  const card = row === undefined ? undefined : data.state.cards.find(one => one.id === row.orchestration)
  const near = data.rows.filter(one => one.orchestration === row?.orchestration)
  const at = near.indexOf(row)
  const step = (other, text) => other !== undefined && h('a', { href: rowPath(other) }, text)
  return {
    title: `Ligne ${route.row}`,
    body: h('div', { class: 'split' }, wall(data, row ?? null), h('aside', { class: 'focus', 'data-scroll': `ligne-${route.project}-${route.row}` },
      h('nav', { class: 'steps', 'aria-label': 'Lignes voisines' }, h('a', { href: '/' }, 'Fermer'), step(near[at - 1], 'Précédente'), step(near[at + 1], 'Suivante')),
      row === undefined ? empty('Cette ligne n’est plus ouverte.') : [h('p', {}, stateTag(row.state), ' ', h('a', { href: orchestrationPath(row.orchestration) }, bareName(card?.name ?? row.project))),
        h('h1', {}, h('span', { class: 'num' }, row.id), ' ', labelNodes(row)), rowFacts(row)])),
    enter: () => {
      if (matchMedia('(max-width: 899px)').matches) window.scrollTo(0, 0)
      else document.querySelector('.lamp[aria-current]')?.scrollIntoView({ block: 'nearest' })
    },
  }
}

function statePage({ state, rows }, { state: name }) {
  const list = rows.filter(row => row.state === name)
  const items = list.map(row => ({ node: rowItem(row, rowSummary), text: findText(row), state: row.state, orchestration: row.orchestration }))
  const find = finder({ name: `etat-${name}`, placeholder: 'Chercher dans ces lignes', items })
  return { title: STATES[name].plural, body: [
    h('div', { class: 'head' }, h('h1', {}, `${list.length} `, STATES[name].plural.toLowerCase()), h('p', { class: 'dim' }, `${STATES[name].hint[0].toUpperCase()}${STATES[name].hint.slice(1)}.`), items.length > 0 && find.input),
    items.length === 0 && empty('Aucune ligne dans cet état.'),
    state.cards.filter(card => items.some(one => one.orchestration === card.id)).map(card => h('section', { class: 'group' }, h('h2', {}, h('a', { href: orchestrationPath(card.id) }, bareName(card.name))), items.filter(one => one.orchestration === card.id).map(one => one.node))), find.none] }
}

const questionPanel = (question, open, link = null) => h('details', { class: `question${question.urgent ? ' urgent' : ''}`, 'data-key': question.id, open },
  h('summary', {}, h('span', { class: 'label' }, question.urgent && h('b', { class: 'alarm' }, 'Urgent '), questionTitle(question)), h('time', {}, when(question.at))), link, questionBody(question))

function orchestration({ detail, reports }, route) {
  const items = detail.rowList.map(row => ({ node: rowItem(row, rowSummary), text: findText(row), state: row.state }))
  const find = finder({ name: 'lignes', placeholder: 'Chercher dans les lignes', items, states: detail.rows })
  const own = reports.filter(report => report.orchestration === detail.id)
  const reportItems = own.map(report => ({ node: reportItem(report), text: `${report.title} ${report.file}` }))
  const reportFind = finder({ name: 'rapports', placeholder: 'Chercher un rapport', items: reportItems })
  const panel = (name, title, count, open, ...children) => h('details', { id: name, class: `panel at-${name}`, 'data-key': `panneau-${name}`, open: open || route.section === name }, h('summary', {}, h('h2', {}, title), h('b', {}, count)), h('div', { class: 'panel-body' }, children))
  return {
    title: bareName(detail.name),
    enter: route.section === null ? undefined : () => document.getElementById(route.section)?.scrollIntoView(),
    body: [
      h('div', { class: 'head' }, h('h1', {}, h('i', { class: `led is-${detail.presence}` }), bareName(detail.name)),
        h('p', { class: 'dim' }, [`${detail.machine}, ${PRESENCE[detail.presence]}`, detail.context > 0 && `contexte ${detail.context} %`, detail.agents.length > 0 && `agents : ${detail.agents.map(name => name.replace(/^Work: /, '')).join(', ')}`].filter(Boolean).join(' · ')),
        detail.presence === 'remote' && h('p', { class: 'dim' }, 'Ses lignes sont sur l’autre machine : seules ses PR, questions et demandes sont lues ici.')),
      h('div', { class: 'desk' },
        panel('lignes', 'Lignes', detail.rows.open, true, items.length === 0 ? countLine(detail.records) : [find.input, find.chips, countLine(detail.records), items.map(one => one.node), find.none]),
        h('div', { class: 'side' },
          panel('questions', 'Questions', detail.questions, detail.questions > 0, detail.questionList.length + detail.askedList.length === 0 ? empty('Aucune question.') : [detail.questionList.map(question => questionPanel(question, question.status === 'open')), detail.askedList.length > 0 && [h('h3', {}, 'Posées par l’opérateur'), detail.askedList.map(askedItem)]]),
          panel('pr', 'PR', detail.prs, detail.prs > 0, detail.prList.length === 0 ? empty('Aucune PR.') : prSections(detail.prList)),
          panel('objectifs', 'Objectifs', `${detail.goals.met}/${detail.goals.total}`, detail.goals.total > 0, detail.goalList.length === 0 ? empty('Aucun objectif écrit.') : [detail.aims.map(aim => h('div', { class: 'aim' }, prose(aim))), detail.goalList.map(goalItem)]),
          panel('todo', 'À faire', detail.todoList.length, false, detail.todoList.length === 0 ? empty('Rien à faire.') : detail.todoList.map(todoItem)),
          panel('rapports', 'Rapports', own.length, false, own.length === 0 ? empty('Aucun rapport.') : [reportFind.input, reportItems.map(one => one.node), reportFind.none]))),
    ],
  }
}

function reportsPage({ reports }, { project }) {
  const items = reports.filter(report => project === null || report.project === project).map(report => ({ node: reportItem(report), text: `${report.title} ${report.file} ${report.project}` }))
  const find = finder({ name: 'rapports', placeholder: 'Chercher un rapport', items })
  return { title: 'Rapports et artefacts', body: [
    h('div', { class: 'head' }, h('h1', {}, 'Rapports et artefacts'), h('div', { class: 'chips' }, [null, ...new Set(reports.map(report => report.project))].map(name => h('a', { class: 'chip', href: name === null ? '/rapports' : `/rapports/${encodeURIComponent(name)}`, 'aria-current': name === project && 'page' }, name ?? 'Tous'))), find.input),
    h('div', { class: 'column' }, items.map(one => one.node)), find.none] }
}

const PAGES = {
  home: data => ({ title: 'Mur', body: wall(data) }),
  row: rowPage,
  state: statePage,
  orchestration,
  questions: ({ questions }) => ({ title: 'Questions', body: [h('div', { class: 'head' }, h('h1', {}, 'Questions en attente'), h('p', { class: 'dim' }, 'Lecture seule : la réponse se donne dans la session.')),
    questions.length === 0 ? empty('Aucune question en attente.') : h('div', { class: 'column' }, questions.map(question => questionPanel(question, true, h('p', {}, h('a', { href: orchestrationPath(question.orchestration) }, question.asker)))))] }),
  reports: reportsPage,
  report: ({ report }) => ({ title: report.title, body: h('article', { class: 'reader' }, h('p', { class: 'dim' }, h('a', { href: `/rapports/${encodeURIComponent(report.project)}` }, report.project), ` / ${report.file}, ${when(report.at)}`), prose(report.text)) }),
}

/** The page at `route` drawn from `data`: its title, its nodes, and where the reader enters it. */
export function draw({ route, data, linked }) {
  const page = PAGES[route.page]
  if (data.error !== undefined || page === undefined) {
    const { title, text } = failure(data.error ?? 'missing')
    return { title, nodes: [h('main', { class: 'alone' }, h('h1', {}, title), h('p', {}, text), h('a', { href: '/' }, 'Retour au mur'))] }
  }
  const { title, body, enter } = page(data, route)
  return { title, nodes: [top(route, data.state, linked), h('main', {}, body)], enter }
}
