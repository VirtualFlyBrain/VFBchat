import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCallGate, PRIORITY } from '../../lib/callGate.mjs'
import { createModelHealth } from '../../lib/modelHealth.mjs'
import { callStructured } from '../../lib/elmClient.mjs'
import { majorityVote } from '../../lib/structuredOutput.mjs'
import { votePlanUntilAgreed } from '../../lib/planner.mjs'

// A clock that the test moves: nothing here waits for real.
function clock() {
  let t = 0
  let timers = []
  const flush = async () => { for (let i = 0; i < 20; i++) await null }
  return {
    now: () => t,
    setTimer: (fn, ms) => { const e = { fn, at: t + ms }; timers.push(e); return e },
    clearTimer: e => { timers = timers.filter(x => x !== e) },
    async advance(ms) {
      const end = t + ms
      await flush()
      for (;;) {
        const next = timers.filter(e => e.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        timers = timers.filter(e => e !== next)
        t = Math.max(t, next.at)
        next.fn()
        await flush()
      }
      t = end
      await flush()
    }
  }
}
const gateOn = (c, o = {}) => createCallGate({ burst: 2, perSecond: 0.5, reserve: 1, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, ...o })

test('the burst goes at once and the rest at the rate the gateway gives calls back', async () => {
  const c = clock(); const g = gateOn(c); const at = []
  for (let i = 0; i < 4; i++) g.acquire().then(() => at.push(c.now()))
  await c.advance(10000)
  assert.deepEqual(at, [0, 0, 2000, 4000])
})

test('what is nearest to an answer goes first, however late it asked', async () => {
  const c = clock(); const g = gateOn(c, { burst: 1 }); const order = []
  const ask = (name, priority) => g.acquire({ priority }).then(ok => ok && order.push(name))
  ask('first', PRIORITY.plan); ask('spare', PRIORITY.spare); ask('plan', PRIORITY.plan); ask('step', PRIORITY.step); ask('answer', PRIORITY.answer)
  await c.advance(60000)
  assert.deepEqual(order, ['first', 'answer', 'step', 'plan', 'spare'])
})

test('a spare call leaves some for the calls that are needed, and goes when it becomes one', async () => {
  const c = clock(); const g = gateOn(c, { burst: 4, reserve: 3 }); let spare = true; let went = null
  await g.acquire()
  g.acquire({ priority: () => (spare ? PRIORITY.spare : PRIORITY.plan) }).then(() => { went = c.now() })
  await c.advance(500)
  assert.equal(went, null)
  spare = false
  await c.advance(1000)
  assert.equal(went, 1000)
})

test('a call that cannot be made in time is told so, and one no longer wanted costs nothing', async () => {
  const c = clock(); const g = gateOn(c, { burst: 1 }); const out = []
  await g.acquire()
  g.acquire({ withinMs: 1000 }).then(ok => out.push(['late', ok, c.now()]))
  const ctrl = new AbortController()
  g.acquire({ signal: ctrl.signal }).then(ok => out.push(['cancelled', ok, c.now()]))
  g.acquire().then(ok => out.push(['next', ok, c.now()]))
  await c.advance(500); ctrl.abort(); await c.advance(5000)
  assert.deepEqual(out, [['cancelled', false, 500], ['late', false, 1000], ['next', true, 2000]])
})

test('a refusal corrects the account and keeps everybody away for as long as was asked', async () => {
  const c = clock(); const g = gateOn(c, { burst: 10 }); const at = []
  g.refused(3000)
  for (let i = 0; i < 2; i++) g.acquire().then(() => at.push(c.now()))
  await c.advance(20000)
  assert.deepEqual(at, [5000, 7000])
})

test('twenty questions\' worth of calls at once: none refused six times and dropped', async () => {
  // A gateway with the measured allowance, part of it already used by others.
  let tokens = 5; let last = Date.now(); let refused = 0
  const rate = 200 // per second, so that the test is quick
  const fetchImpl = async () => {
    const t = Date.now(); tokens = Math.min(30, tokens + (t - last) / 1000 * rate); last = t
    if (tokens < 1) { refused++; return { ok: false, status: 429, headers: { get: () => '0.01' }, text: async () => '' } }
    tokens -= 1
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ choices: [{ message: { content: '{"a":1}' } }] }) }
  }
  const health = createModelHealth({ gate: createCallGate({ burst: 28, perSecond: rate }) })
  const call = () => callStructured({ baseUrl: 'http://x', model: 'm', messages: [], schema: { type: 'object', properties: { a: { type: 'number' } } }, fetchImpl, health })
  const results = await Promise.all(Array.from({ length: 200 }, call))
  assert.equal(results.filter(r => !r.ok).length, 0)
  assert.ok(refused < 60, `${refused} refusals`)
  assert.equal(health.isDown(), false)
})

test('the third plan is spare until two disagree', async () => {
  const seen = []
  const plans = ['a', 'b', 'a']
  const gates = plans.map(() => { let open; const p = new Promise(r => { open = r }); return { p, open } })
  const done = votePlanUntilAgreed({
    votes: 3, policy: { quorum: 2 }, vote: majorityVote, voteKeyFn: x => x.k,
    sample: async ({ spare }) => { const i = seen.length; seen.push(spare); await gates[i].p; return { k: plans[i] } }
  })
  await null; await null
  assert.deepEqual(seen.map(f => f()), [false, false, true])
  gates[0].open(); gates[1].open()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(seen[2](), false, 'needed now')
  gates[2].open()
  assert.equal((await done).value.k, 'a')
})
