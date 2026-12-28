import { test } from 'node:test'
import assert from 'node:assert/strict'
import { maskInnerStops } from '../../lib/sentenceStops.mjs'
import { findAbsenceClaims } from '../../lib/absence.mjs'

test('a full stop inside a sentence does not end it', () => {
  const text = 'VFB does not hold profiles (e.g., clusters scoring 0.51, Li et al. 2022) for this type. It holds images.'
  assert.equal(maskInnerStops(text).length, text.length)
  assert.equal(maskInnerStops(text).split('.').length - 1, 2)
  const claims = findAbsenceClaims(text)
  assert.equal(claims.length, 1)
  assert.match(claims[0].text, /^VFB does not hold .* for this type\.$/)
})

test('an answer in which the model argues with itself is noticed', async () => {
  const { thinksAloud } = await import('../../lib/orchestrator.mjs')
  assert.ok(thinksAloud("It is X. Let's re-read carefully. The list has Y."))
  assert.ok(thinksAloud('It is X. Wait, looking at the list, it is Y.'))
  for (const fine of ['Kenyon cells project to the lobes.', 'Let me know if you need more.', 'Cells wait, then divide.']) assert.ok(!thinksAloud(fine), fine)
})
