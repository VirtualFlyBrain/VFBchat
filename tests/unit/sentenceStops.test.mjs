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
