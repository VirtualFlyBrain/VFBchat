// Tests for the planner's vote key and for when its votes are enough.
// Run: node --test tests/unit/plannerVoting.test.mjs
//
// What these guard: the key must measure the DECISION, two agreeing votes must
// settle it without waiting for a slow third, and a split must draw another
// vote rather than commit to whichever plan came back first.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planVoteKey, votePlanUntilAgreed } from '../../lib/planner.mjs'
import { majorityVote } from '../../lib/structuredOutput.mjs'
import { PLANNER_VOTING } from '../../lib/roleProfiles.mjs'

const plan = (intent, tools, extra = {}) => ({
  intent,
  steps: tools.map(tool => ({ tool, args: {} })),
  ...extra
})
const A = plan('neuron_count', ['vfb_get_region_neuron_count'])
const B = plan('connectivity', ['vfb_query_connectivity'])
const C = plan('term_info', ['vfb_get_term_info'])

/** Votes the test settles by hand, so the order they come back in is exact. */
function handVotes() {
  const calls = []
  const sample = ({ signal }) => new Promise(resolve => calls.push({ resolve, signal }))
  const tick = () => new Promise(resolve => setImmediate(resolve))
  return { calls, sample, tick }
}
const start = (sample, extra = {}) => votePlanUntilAgreed({ votes: 3, policy: PLANNER_VOTING, vote: majorityVote, sample, ...extra })

test('planVoteKey ignores wording and tracks intent and tools', () => {
  const a = plan('neuron_count', ['vfb_search_terms', 'vfb_get_region_neuron_count'])
  const b = { ...plan('neuron_count', ['vfb_search_terms', 'vfb_get_region_neuron_count']), answers: ['x'], rationale: 'phrased differently' }
  assert.equal(planVoteKey(a), planVoteKey(b))
  assert.notEqual(planVoteKey(plan('neuron_count', ['vfb_search_terms'])), planVoteKey(plan('connectivity', ['vfb_search_terms'])))
  assert.notEqual(planVoteKey(plan('connectivity', ['vfb_search_terms'])), planVoteKey(plan('connectivity', ['vfb_search_terms', 'vfb_query_connectivity'])))
})

test('planVoteKey: the same tools in another order are the same decision', () => {
  assert.equal(
    planVoteKey(plan('connectivity', ['vfb_search_terms', 'vfb_query_connectivity'])),
    planVoteKey(plan('connectivity', ['vfb_query_connectivity', 'vfb_search_terms', 'vfb_search_terms']))
  )
})

test('planVoteKey treats "ask the user" as its own decision', () => {
  assert.notEqual(planVoteKey(B), planVoteKey({ ...B, underspecified: true, clarifying_question: 'Which dataset did you mean?' }))
})

test('two votes that agree decide, and the slow one is cancelled', async () => {
  const { calls, sample, tick } = handVotes()
  const done = start(sample)
  await tick()
  assert.equal(calls.length, 3)
  calls[2].resolve(A)
  calls[0].resolve(A)
  const r = await done
  assert.equal(r.value.intent, 'neuron_count')
  assert.equal(r.agreement, 1)
  assert.equal(r.votes, 2)
  assert.equal(r.escalated, false)
  assert.equal(calls[1].signal.aborted, true, 'the call still running is cancelled')
})

test('one plan alone does not decide while others are running', async () => {
  const { calls, sample, tick } = handVotes()
  let settled = false
  const done = start(sample).then(r => { settled = true; return r })
  await tick()
  calls[0].resolve(B)
  await tick()
  assert.equal(settled, false)
  calls[1].resolve(A)
  calls[2].resolve(A)
  assert.equal((await done).value.intent, 'neuron_count')
})

test('a split draws another vote without waiting for the slow one', async () => {
  const { calls, sample, tick } = handVotes()
  let contested = 0
  const done = start(sample, { onContested: () => { contested++ } })
  await tick()
  calls[0].resolve(A)
  calls[1].resolve(B)
  await tick()
  assert.equal(calls.length, 4, 'the third is still running, so one more makes two in flight')
  calls[3].resolve(B)
  const r = await done
  assert.equal(r.value.intent, 'connectivity')
  assert.equal(r.escalated, true)
  assert.equal(r.drawn, 4)
  assert.equal(contested, 1, 'the reader is told once')
  assert.equal(calls[2].signal.aborted, true)
})

test('votes that never agree stop at the cap and use the best plan in hand', async () => {
  let n = 0
  const r = await start(async () => plan('other', [`t${n++}`]), { policy: { quorum: 2, extraVotes: 2 } })
  assert.equal(r.ok, true)
  assert.equal(n, 5)
  assert.equal(r.votes, 5)
})

test('failed votes: one plan is still a plan, none is a failure', async () => {
  let n = 0
  const one = await start(async () => { if (n++ === 1) return C; throw new Error('timeout') })
  assert.equal(one.ok, true)
  assert.equal(one.value.intent, 'term_info')
  assert.equal(n, 3, 'failures do not draw more votes: they mean the gateway is in trouble')

  const none = await start(async () => null)
  assert.equal(none.ok, false)
  assert.match(none.error, /no valid plans/i)
})

test('after settleMs the best plan in hand is used', async () => {
  const { calls, sample, tick } = handVotes()
  const done = start(sample, { policy: { ...PLANNER_VOTING, settleMs: 30 } })
  await tick()
  calls[0].resolve(A)
  const r = await done
  assert.equal(r.value.intent, 'neuron_count')
  assert.equal(r.votes, 1)
  assert.equal(calls[1].signal.aborted, true)
})

test('after settleMs with no plan at all, the first to arrive is used', async () => {
  const { calls, sample, tick } = handVotes()
  const done = start(sample, { policy: { ...PLANNER_VOTING, settleMs: 10 } })
  await tick()
  await new Promise(resolve => setTimeout(resolve, 30))
  calls[1].resolve(B)
  assert.equal((await done).value.intent, 'connectivity')
})
