// The pages' own rules, those no browser is needed for.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { age, hourOrDay, shortAnswer, sinceText, statusText, stillText, when } from '../web/lib/format.js'
import { markdown } from '../web/lib/markdown.js'
import { needs, reportPath, routeOf } from '../web/lib/routes.js'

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
  it('says an instant in Paris time, its day when it is not today', () => {
    assert.equal(when('2026-03-10T08:05:00Z', NOW), '09:05')
    assert.equal(when('2026-03-09T23:30:00Z', NOW), '00:30')
    assert.equal(when('2026-03-08T08:05:00Z', NOW), '08/03 09:05')
    assert.equal(hourOrDay('2026-03-08T08:05:00Z', NOW), '08/03')
    assert.equal(when('', NOW), '?')
  })
  it('says how long ago', () => {
    assert.deepEqual(['2026-03-10T09:59:40Z', '2026-03-10T09:15:00Z', '2026-03-10T05:00:00Z'].map(at => age(at, NOW)), ['now', '45m', '5h'])
    assert.equal(sinceText('2026-03-10T07:55:00Z', NOW), 'depuis 08:55 (2 h 05)')
    assert.equal(sinceText('2026-03-07T08:00:00Z', NOW), 'depuis 07/03 09:00 (3 j)')
    assert.equal(sinceText(null, NOW), 'depuis ?')
  })
  it('says a wait in the panel’s words', () => {
    const since = '2026-03-10T08:05:00Z'
    assert.equal(statusText({ kind: 'done', since, blocks: null }), 'done since 09:05, proposes to be closed')
    assert.equal(stillText({ who: 'Orch: a', wait: { kind: 'operator', since, blocks: 'le prix' }, awaits: null }, NOW), 'Orch: a · waiting for the operator since 09:05 — blocks: le prix')
    assert.equal(stillText({ who: 'Work: b', wait: null, awaits: { since, on: 'les contrôles', until: '2026-03-10T09:00:00Z' } }, NOW), 'Work: b · les contrôles · was due at 10:00')
    assert.equal(stillText({ who: '', wait: null, awaits: { since, on: null, until: null } }, NOW), 'no session said what would wake it, since 09:05')
  })
  it('folds an answer to its first lines', () => {
    assert.deepEqual(shortAnswer('# Vu\n\n**oui**\nb\nc\nd'), { lines: ['Vu', 'oui', 'b'], left: 2, cut: true })
    assert.equal(shortAnswer('oui').cut, false)
    assert.equal(shortAnswer('x'.repeat(300)).cut, true)
  })
})

describe('the addresses', () => {
  it('names each tab and each report', () => {
    assert.deepEqual(['/', '/questions', '/reponses', '/decisions', '/demandes', '/rapports'].map(path => routeOf(path).page), ['sessions', 'questions', 'answers', 'decisions', 'requests', 'reports'])
    for (const path of ['/o/x', '/rapports/x', '/%E0%A4%A']) assert.deepEqual(routeOf(path), { page: 'missing' })
    assert.deepEqual(routeOf(reportPath({ project: 'a b', file: 'report-x.md' })), { page: 'report', project: 'a b', file: 'report-x.md' })
  })
  it('asks the server for what the page shows', () => {
    assert.deepEqual(needs(routeOf('/decisions')), { state: '/api/state', decisions: '/api/decisions' })
    assert.deepEqual(needs(routeOf('/rapports/a/report-x.md')), { state: '/api/state', report: '/api/reports/a/report-x.md' })
  })
})
