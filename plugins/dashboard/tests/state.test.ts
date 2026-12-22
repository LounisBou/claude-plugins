// What the tabs are given, read from the fixture's files.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { filesReader } from '../server/files.ts'
import type { Request, Session, Snapshot } from '../server/model.ts'
import { readSnapshot } from '../server/state.ts'
import { homeIn, writeFixture } from './fixture.ts'

const NOW = new Date('2026-03-10T10:00:00Z')
const made: string[] = []
after(() => made.forEach(dir => rmSync(dir, { recursive: true, force: true })))

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dashboard-'))
  made.push(root)
  writeFixture(root, NOW)
  return root
}
const read = (root: string): Snapshot => readSnapshot(filesReader(), root, NOW, homeIn(root))
const snapshot = read(fixture())
function session(name: string): Session {
  const found = snapshot.sessions.find(one => one.name === name)
  assert.ok(found, `no entry for ${name}`)
  return found
}

describe('Sessions', () => {
  it('lists every session, the fullest first, one past the gate before the others, a worker only while it waits on him', () => {
    assert.deepEqual(snapshot.sessions.map(one => one.name), [
      'Orch: boutique', 'Orch: application mobile', 'Orch: site vitrine', 'Coord: général', 'Audit: accessibilité', 'Orch: archives', 'Work: poids des images', 'Work: notifications',
    ])
    assert.deepEqual(session('Orch: boutique').context, { percent: 34, past: true, at: '2026-03-10T09:56:00.000Z' })
  })
  it('names the account, the voie rapide and the other machine', () => {
    assert.equal(session('Orch: boutique').account, 'plan 1')
    assert.equal(session('Orch: site vitrine').fast, true)
    const far = session('Orch: application mobile')
    assert.deepEqual([far.machine, far.account, far.agents], ['atelier-2', 'plan 2', 3])
  })
  it('puts the workers under their orchestrator: those waiting on him, those at work, the rest', () => {
    assert.deepEqual(session('Orch: boutique').workers.map(one => [one.name, one.tone, one.said, one.detail]), [
      ['Work: poids des images', 'waiting', 'waiting for you', 'permission dialog: Bash npm publish --dry-run'],
      ['Work: panier vide', 'busy', 'busy', '12 PANIER: le panier se vide quand la session expire'],
      ['Work: refus bancaire', 'busy', 'busy', '11 PAIEMENT: afficher le refus de la banque'],
      ['Work: avis clients', 'done', 'delivered', null],
    ])
  })
  it('says what an orchestration waits on when nobody works, and only then', () => {
    assert.equal(session('Orch: boutique').still, null)
    assert.deepEqual(session('Orch: site vitrine').still?.map(one => one.who), ['Orch: site vitrine', 'Work: carte de contact'])
  })
  it('says the pull requests nobody attends', () => {
    assert.deepEqual(session('Orch: boutique').unattended.map(one => [one.label, one.text, one.anomaly]), [
      ['Ready', 'boutique#418 · boutique#402', false], ['Attend', 'boutique#409', false], ['En conflit', 'boutique#421', true],
    ])
  })
})

describe('Questions and Décisions', () => {
  const kinds = (kind: string): string[] => snapshot.waiting.filter(one => one.kind === kind).map(one => `${one.link?.text ?? one.tab}: ${one.what}`)
  it('keeps the open questions whose session is there, the oldest first', () => {
    assert.deepEqual(kinds('question'), ['Orch: boutique: Panier d’un client déconnecté', 'Orch: application mobile: Heure des notifications'])
    const [first, second] = snapshot.waiting.filter(one => one.kind === 'question')
    assert.equal(first?.asked?.recommended, 'A')
    assert.equal(second?.machine, 'atelier-2')
  })
  it('lists the dialogs, the merges not ended since, and the trials asked of him', () => {
    assert.deepEqual(kinds('dialog'), ['Work: poids des images: Bash npm publish --dry-run'])
    assert.deepEqual(kinds('merge'), ['boutique#409: ton essai sur le téléphone de la boutique', 'boutique#418: Ready'])
    assert.deepEqual(kinds('trial'), ['Orch: boutique: essayer le paiement refusé sur ton téléphone'])
  })
})

describe('Réponses', () => it('keeps every machine’s, the oldest first, a withdrawn one left out', () => {
  assert.deepEqual(snapshot.answers.map(one => [one.id, one.open]), [['opq-1', false], ['opq-2', false], ['opq-5', false], ['opq-3', true]])
}))

describe('Demandes', () => {
  const states = (list: readonly Request[]): string[][] => list.map(one => [one.label, one.state])
  it('computes where each stands, the last said first, the same words in two lists being one, the voie rapide left out', () => {
    assert.deepEqual(states(snapshot.requests.filter(one => !one.closed)), [
      ['Retrouver la facture depuis le compte', 'reçue'], ['La page des métiers en anglais', 'en cours'], ['Alléger les photos', 'en cours'], ['La recherche doit accepter les fautes de frappe', 'à clore'],
      ['Montrer les délais de livraison sur la page produit', 'preuve attendue'], ['Le message de refus de la banque dans la langue du client', 'à confirmer'], ['Refaire les photos d’hiver', 'illisible'],
    ])
    assert.deepEqual(states(snapshot.requests.filter(one => one.closed)), [['Changer le logo', 'terminée']])
  })
  it('says what each waits on, and why one cannot be read', () => {
    const one = (label: string): Request | undefined => snapshot.requests.find(request => request.label.startsWith(label))
    assert.deepEqual(one('Le message')?.waits, { on: 'essayer le paiement refusé sur ton téléphone', him: true })
    assert.equal(one('Alléger')?.waits?.on, 'la fin du travail en cours')
    assert.equal(one('Refaire')?.cause, 'ligne 77 introuvable')
    assert.equal(one('La recherche')?.rows[0]?.proofs[0]?.machine, 'atelier-1')
  })
})

describe('Rapports', () => it('lists the reports alone, the newest first, by their title', () => {
  assert.deepEqual(snapshot.reports.map(one => one.file), ['report-panier.md', 'report-recherche.md', 'report-images.md', 'report-contact.md', 'report-metiers.md'])
  assert.equal(snapshot.reports[0]?.title, 'Panier vidé à l’expiration de la session')
}))

describe('the files', () => {
  it('are only read', () => {
    const root = fixture()
    const state = (): string[] => readdirSync(root, { recursive: true, encoding: 'utf8' }).sort().map(name => {
      const stat = statSync(join(root, name))
      return `${name} ${stat.mtimeMs} ${stat.isFile() ? readFileSync(join(root, name), 'utf8') : ''}`
    })
    const before = state()
    read(root)
    assert.deepEqual(state(), before)
  })
  it('may be absent, or caught mid-write', () => {
    const empty = mkdtempSync(join(tmpdir(), 'dashboard-'))
    made.push(empty)
    assert.deepEqual(read(empty), { readAt: null, sessions: [], waiting: [], answers: [], requests: [], reports: [], machines: [] })
    const root = fixture()
    writeFileSync(join(root, 'deck.json'), '{"version": 3, "orch')
    writeFileSync(join(root, 'store/shown/o-2'), '{')
    assert.deepEqual(read(root).sessions, [])
    assert.equal(read(root).requests.length, 8)
  })
})
