import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NAMED_MAX, namedPulls, namedRows } from './named-work.ts'

describe('the work a text names', () => {
  it('names each pull request once, as written, a URL as owner/name#N', () => {
    assert.deepEqual(namedPulls('api#12 then a/b#3, #4 and https://github.com/a/b/pull/3/files; api#12'), ['a/b#3', 'api#12', '#4'])
    assert.deepEqual(namedPulls('no pull request here, not even x/y/z#1'), [])
    assert.equal(namedPulls(Array.from({ length: 30 }, (_, i) => `a#${i + 1}`).join(' ')).length, NAMED_MAX)
  })

  it('names each row once, in either language, and no other number', () => {
    assert.deepEqual(namedRows('Fermer la ligne 605 et la ligne 12 (row 605)'), ['605', '12'])
    assert.deepEqual(namedRows('en ligne 24 h sur 24, 605 lignes, baseline 3'), ['24'])
  })
})
