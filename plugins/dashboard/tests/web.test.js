// The pages' own rules, those no browser is needed for.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { blockerText, excerpt, holdText, splitLabel, when } from '../web/lib/format.js'
import { markdown } from '../web/lib/markdown.js'
import { needs, reportPath, routeOf, rowPath } from '../web/lib/routes.js'

const NOW = new Date('2026-03-10T10:00:00Z')

describe('markdown', () => {
  it('reads the blocks a report is made of', () => {
    const tree = markdown('# Titre\n\nun texte\nsuivi\n\n- a\n- b\n  - c\n\n1. x\n\n| h | i |\n|---|---|\n| 1 | `a\\|b` |\n\n```js\n# non\n```\n> cité\n\n---')
    assert.deepEqual(tree.map(node => node[0]), ['h1', 'p', 'ul', 'ol', 'table', 'pre', 'blockquote', 'hr'])
    assert.deepEqual(tree[1][2], ['un texte suivi'])
    assert.deepEqual(tree[2][2][1], ['li', {}, ['b', ['ul', {}, [['li', {}, ['c']]]]]])
    assert.deepEqual(tree[4][2][1][2][0][2][1], ['td', {}, [['code', {}, ['a|b']]]])
    assert.deepEqual(tree[5][2], [['code', {}, ['# non']]])
  })
  it('reads the marks inside a line', () => {
    assert.deepEqual(markdown('un **gras**, *penché*, `code`, 2 * 3 * 4')[0][2], ['un ', ['strong', {}, ['gras']], ', ', ['em', {}, ['penché']], ', ', ['code', {}, ['code']], ', 2 * 3 * 4'])
  })
  it('keeps markup as text, and links to the web alone', () => {
    assert.deepEqual(markdown('<img src=x onerror=alert(1)>'), [['p', {}, ['<img src=x onerror=alert(1)>']]])
    assert.deepEqual(markdown('[x](javascript:alert)')[0][2], [['span', {}, ['x']]])
    assert.equal(markdown('[x](https://a.example)')[0][2][0][1].href, 'https://a.example')
  })
  it('ends on any text', () => {
    for (const text of ['', '|', '- ', '```', '> ', '| a |\n|---', '-\n-', '  - a\n- b\n c', '1. a\n\n\n2. b', '****', '[](']) assert.ok(Array.isArray(markdown(text)), text)
  })
})

describe('the words', () => {
  it('says a date in Paris time', () => {
    assert.equal(when('2026-03-10T08:05:00Z', NOW), '09:05')
    assert.equal(when('2026-03-09T23:30:00Z', NOW), '00:30')
    assert.equal(when('2026-03-08T08:05:00Z', NOW), '8 mars 09:05')
    assert.equal(when('', NOW), '—')
  })
  it('says what blocks a row', () => {
    assert.equal(blockerText('row 7 closed'), 'attend la ligne 7')
    assert.equal(blockerText('PR atelier/boutique#4 merged'), 'attend la fusion de boutique#4')
    assert.equal(blockerText('until 2026-03-12T08:00:00Z', NOW), 'jusqu’au 12 mars 09:00')
    assert.equal(blockerText('until 2026-03-10T08:00:00Z', NOW), 'échue depuis le 10 mars 09:00')
    assert.equal(blockerText('measure le délai'), 'mesure : le délai')
    assert.equal(blockerText(null), 'rien ne la bloque')
  })
  it('says who holds a row taken', () => assert.equal(holdText({ state: 'working', agent: null, prs: ['a/b#1'], blocker: null }), 'b#1'))
  it('parts a label from its code word', () => {
    assert.deepEqual(splitLabel('PANIER: il se vide'), { code: 'PANIER', text: 'il se vide' })
    assert.deepEqual(splitLabel('RELANCE'), { code: 'RELANCE', text: '' })
    assert.deepEqual(splitLabel('PR ouverte : la suite'), { code: null, text: 'PR ouverte : la suite' })
  })
  it('keeps a pull request’s name in an excerpt', () => assert.equal(excerpt('# Vu\n**oui** sur `a#12`'), 'Vu oui sur a#12'))
})

describe('the addresses', () => {
  it('names each page', () => {
    assert.deepEqual(routeOf('/'), { page: 'home' })
    assert.deepEqual(routeOf('/o/x/pr'), { page: 'orchestration', id: 'x', section: 'pr' })
    assert.deepEqual(routeOf('/etat/due'), { page: 'state', state: 'due' })
    assert.deepEqual(routeOf('/etat/autre'), { page: 'missing' })
    assert.deepEqual(routeOf(rowPath({ project: 'a b', id: 7 })), { page: 'row', project: 'a b', row: '7' })
    assert.deepEqual(routeOf('/o/x/autre'), { page: 'missing' })
    assert.deepEqual(routeOf('/%E0%A4%A'), { page: 'missing' })
    assert.deepEqual(routeOf(reportPath({ project: 'a b', file: 'report-x.md' })), { page: 'report', project: 'a b', file: 'report-x.md' })
  })
  it('asks the server for what the page shows', () => assert.deepEqual(Object.keys(needs(routeOf('/o/x'))), ['state', 'detail', 'reports']))
})
