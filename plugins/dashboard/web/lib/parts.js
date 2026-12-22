// What every look shares: the content of a row, a question, a goal, a to-do, a pull request and a report,
// marked up once and dressed by style.css.
import { h, nodesOf, stateIcon } from './dom.js'
import { blockerText, excerpt, GOAL_STATE, PR_STATE, prRef, prUrl, shortRef, splitLabel, STATE_ORDER, STATES, when } from './format.js'
import { markdown } from './markdown.js'
import { reportPath } from './routes.js'

export const prose = text => h('div', { class: 'md' }, nodesOf(markdown(text)))
/** A text on one line, its emphasis kept: a title, a cell. */
export const phrase = text => nodesOf(markdown(text.replace(/\s+/g, ' ')))
  .flatMap(node => (node instanceof Element && node.tagName === 'P' ? [...node.childNodes] : [node instanceof Element ? node.textContent : node]))

const fact = (name, value) => (value === null || value === '' || value === false ? null : [h('dt', {}, name), h('dd', {}, value)])
const externalPr = ref => h('a', { href: `https://github.com/${ref.replace('#', '/pull/')}`, target: '_blank', rel: 'noreferrer' }, shortRef(ref))

export const stateTag = state => h('span', { class: `state s-${state}` }, stateIcon(state), STATES[state].label)

/** A row's label, its code word apart; its note's first words when the code word is all it says. */
export const labelNodes = row => {
  const { code, text } = splitLabel(row.label)
  return [code === null ? null : h('b', { class: 'code' }, code), code === null ? null : ' ', text === '' ? h('span', { class: 'dim' }, excerpt(row.note)) : text]
}

/** Everything the record says of a row, under its line. */
export const rowFacts = row => h('dl', { class: 'facts' },
  fact('État', `${STATES[row.state].label} : ${STATES[row.state].hint}`),
  fact('Blocage', blockerText(row.blocker)),
  fact('Pourquoi', row.why),
  fact('Report', row.deferred),
  fact('Agent', row.agent),
  fact('PR', row.prs.length > 0 && row.prs.flatMap((ref, k) => [k > 0 ? ', ' : null, externalPr(ref)])),
  fact('Note', row.note === null ? null : prose(row.note)),
  fact('Ouverte', row.opened === null ? null : when(row.opened)),
  fact('Projet', row.project))

/** A row that opens on its facts. `data-row` is what counts the rows a page shows. */
export const rowItem = (row, summary) => h('details', { class: `row is-${row.state}`, 'data-key': `${row.project}-${row.id}`, 'data-row': `${row.project}/${row.id}`, 'data-state': row.state },
  h('summary', {}, summary(row)), rowFacts(row))

/** The shares of the open rows by state; the counts beside it say the same in figures. */
export const stateBar = rows => (rows.open === 0 ? null : h('div', { class: 'bar', role: 'img', 'aria-label': STATE_ORDER.filter(state => rows[state] > 0).map(state => `${STATES[state].label} ${rows[state]}`).join(', ') },
  STATE_ORDER.filter(state => rows[state] > 0).map(state => h('span', { class: `s-${state}`, flex: rows[state], title: `${STATES[state].label} : ${rows[state]}` }))))

/** A question's text; `ask` marks the question itself, which a closing proposal, all one text, has none of. */
export const questionBody = question => [
  question.context === null ? null : prose(question.context),
  h('div', { class: question.context !== null && 'ask' }, prose(question.ask)),
  question.choices.length === 0 ? null : h('ol', { class: 'choices' }, question.choices.map(choice => h('li', { class: choice.letter === question.recommended && 'recommended' },
    h('b', {}, choice.letter), h('span', {}, phrase(choice.text), choice.letter === question.recommended && h('em', {}, ' conseillé'))))),
  question.why === null ? null : h('p', { class: 'why' }, h('b', {}, 'Pourquoi : '), phrase(question.why)),
  question.answer === null ? null : h('div', { class: 'answer' }, h('b', {}, 'Réponse'), prose(question.answer)),
]
export const questionTitle = question => question.subject ?? (question.status === 'open' ? 'Proposition de fin' : 'Question')

export const askedItem = one => h('details', { class: 'asked', 'data-key': one.id },
  h('summary', {}, h('span', { class: 'words' }, one.words), h('time', {}, when(one.at))),
  one.answer === null ? h('p', { class: 'dim' }, 'Pas encore de réponse.') : prose(one.answer))

export const todoFacts = todo => h('dl', { class: 'facts' },
  fact('Ses mots', todo.words === todo.label ? null : prose(todo.words)),
  fact('Dit le', when(todo.saidAt)),
  fact('Prise par', todo.agent),
  fact('Lignes', todo.rows.length > 0 && todo.rows.join(', ')),
  todo.waits === null ? null : [fact('Attend', todo.waits.on), fact('Parce que', todo.waits.why), fact('Jusqu’au', when(todo.waits.until)), fact('Échéance', when(todo.waits.deadline))],
  fact('Reportée', todo.deferred))
export const todoItem = todo => h('details', { class: 'todo', 'data-key': `todo-${todo.id}` },
  h('summary', {}, h('span', { class: 'num' }, todo.id), h('span', { class: 'label' }, todo.label || todo.words), todo.deferred !== null && h('span', { class: 'tag' }, 'reportée')), todoFacts(todo))

export const goalItem = goal => h('details', { class: `goal g-${goal.status}`, 'data-key': `goal-${goal.project}-${goal.id}` },
  h('summary', {}, h('span', { class: 'num' }, goal.id), h('span', { class: 'label' }, phrase(goal.goal)), h('span', { class: `tag g-${goal.status}` }, GOAL_STATE[goal.status] ?? goal.status)),
  h('dl', { class: 'facts' }, fact('Plan', goal.plan === '' ? null : prose(goal.plan)), fact('Preuve', goal.evidence === '' ? null : prose(goal.evidence)), fact('Projet', goal.project)))

export const prItem = pr => h('a', { class: `pr p-${pr.state}`, href: prUrl(pr), target: '_blank', rel: 'noreferrer' },
  h('b', { class: 'num' }, prRef(pr)),
  h('span', { class: 'label' }, pr.branch ?? 'branche non lue', pr.ledger !== null && h('small', {}, pr.ledger.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, iso => when(iso)))),
  h('span', { class: 'tags' }, h('span', { class: `tag p-${pr.state}` }, pr.draft && pr.state === 'OPEN' ? 'brouillon' : PR_STATE[pr.state]),
    pr.conflict && pr.state === 'OPEN' && h('span', { class: 'tag bad' }, 'conflit'),
    pr.state === 'OPEN' && pr.labels.map(label => h('span', { class: 'tag' }, label))))

/** The open pull requests, then the ended ones folded under their count. */
export function prSections(list) {
  const open = list.filter(pr => pr.state === 'OPEN' || pr.state === 'UNREAD')
  const ended = list.filter(pr => !open.includes(pr))
  return [open.length === 0 ? empty('Aucune PR ouverte.') : open.map(prItem),
    ended.length > 0 && h('details', { class: 'ended', 'data-key': 'ended' }, h('summary', {}, `Fusionnées ou fermées : ${ended.length}`), ended.map(prItem))]
}

export const reportItem = report => h('a', { class: 'report', href: reportPath(report), 'data-find': `${report.title} ${report.file} ${report.project}` },
  h('span', { class: 'label' }, report.title, h('small', {}, `${report.project} / ${report.file}`)), h('time', {}, when(report.at)))

export const empty = text => h('p', { class: 'empty' }, text)

/** « 151 lignes ouvertes, 151 au registre », or the gap: rows the record holds that no page shows. */
export function countLine(records) {
  const [counted, shown] = [records.reduce((sum, one) => sum + one.counted, 0), records.reduce((sum, one) => sum + one.shown, 0)]
  if (records.length === 0) return empty('Aucun registre lu sur cette machine.')
  return h('p', { class: counted === shown ? 'count' : 'count bad' }, `${shown} affichées, ${counted} ouvertes au registre`, counted !== shown && ` : ${counted - shown} illisibles`)
}

/**
 * A search field over `items` (an element and the text it is found by), and the state buttons when `states` is
 * given: what does not match is hidden, and `none` shows when nothing is left.
 */
export function finder({ name, placeholder, items, states = null }) {
  const none = h('p', { class: 'empty', hidden: true }, 'Rien ne correspond.')
  const input = h('input', { type: 'search', name, placeholder, 'aria-label': placeholder, autocomplete: 'off', oninput: () => apply() })
  const chosen = h('input', { type: 'hidden', name: `${name}-etat`, oninput: () => apply() })
  const buttons = states === null ? [] : STATE_ORDER.filter(state => states[state] > 0).map(state => h('button', {
    type: 'button', class: `chip s-${state}`, 'data-state': state, 'aria-pressed': 'false', title: STATES[state].hint,
    onclick: () => {
      chosen.value = chosen.value === state ? '' : state
      apply()
    },
  }, stateIcon(state), `${states[state] > 1 ? STATES[state].plural : STATES[state].label} `, h('b', {}, states[state])))
  const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const texts = items.map(({ text }) => plain(text))
  function apply() {
    const words = plain(input.value).split(/\s+/).filter(Boolean)
    let left = 0
    items.forEach(({ node, state }, k) => {
      const kept = words.every(word => texts[k].includes(word)) && (chosen.value === '' || chosen.value === state)
      node.hidden = !kept
      if (kept) left++
    })
    none.hidden = left > 0 || items.length === 0
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.state === chosen.value))
  }
  return { input, chips: h('div', { class: 'chips' }, buttons, chosen), none }
}

export const findText = row => [row.id, row.label, row.note, row.agent, row.blocker, row.project, ...row.prs].filter(Boolean).join(' ')

export const linkMark = linked => h('span', { class: 'link', 'data-link': linked, role: 'status' })

export const failure = error => (error === 'missing'
  ? { title: 'Introuvable', text: 'Cette page n’existe pas ou plus.' }
  : { title: 'Injoignable', text: 'Le serveur du tableau de bord ne répond pas. La page se rechargera à son retour.' })
