// Paces calls to the language model so that the gateway does not refuse them.
//
// ELM allows a burst of 30 calls and gives back one every two seconds, however
// long the prompts are (measured 28 December 2026). A question makes about ten
// calls, so three questions at once used the burst up, and from then on every
// call was refused, waited, and was refused again; six refusals and it failed.
// This keeps the same account the gateway keeps, and hands out the calls in
// order of what is nearest to an answer.
//
// One per process. The allowance belongs to the key, which other processes
// share, so the account can only be an estimate: a refusal corrects it.

/** Lowest goes first. */
export const PRIORITY = { answer: 0, step: 1, plan: 2, spare: 3 }

const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)

export function createCallGate({
  burst = num(process.env.VFB_MODEL_BURST, 28),
  perSecond = num(process.env.VFB_MODEL_CALLS_PER_SECOND, 0.5),
  // A spare call is one that the answer can do without. It is made only while
  // this many would be left for the calls that it cannot.
  reserve = 8,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout
} = {}) {
  let tokens = burst
  let at = now()
  let blockedUntil = 0
  let timer = null
  let seq = 0
  const queue = []

  const refill = () => {
    const t = now()
    // Nothing is counted for the time the gateway said to stay away.
    const from = Math.max(at, blockedUntil)
    if (t > from) tokens = Math.min(burst, tokens + ((t - from) / 1000) * perSecond)
    at = t
  }
  const priorityOf = e => (typeof e.priority === 'function' ? e.priority() : e.priority)
  const needs = p => 1 + (p >= PRIORITY.spare ? Math.min(reserve, burst - 1) : 0)
  const msUntil = n => Math.max(0, blockedUntil - now(), Math.ceil(((n - tokens) / perSecond) * 1000))

  const settle = (e, ok) => {
    const i = queue.indexOf(e)
    if (i >= 0) queue.splice(i, 1)
    e.cleanup()
    e.resolve(ok)
  }

  const run = () => {
    if (timer) { clearTimer(timer); timer = null }
    refill()
    const t = now()
    for (const e of [...queue]) if (t >= e.deadline) settle(e, false)
    while (queue.length) {
      const next = queue
        .map(e => ({ e, p: priorityOf(e) }))
        .sort((a, b) => a.p - b.p || a.e.seq - b.e.seq)[0]
      const wait = msUntil(needs(next.p))
      if (wait > 0) {
        // A priority given as a function can change while it waits.
        const looking = queue.some(e => typeof e.priority === 'function') ? 1000 : Infinity
        const soonest = Math.min(wait, looking, ...queue.map(e => e.deadline - now()))
        timer = setTimer(run, Math.max(20, soonest))
        return
      }
      tokens -= 1
      settle(next.e, true)
    }
  }

  return {
    /** Resolves true when the call may be made, false if it cannot be in time. */
    acquire({ priority = PRIORITY.step, withinMs = Infinity, signal = null } = {}) {
      if (signal?.aborted) return Promise.resolve(false)
      return new Promise(resolve => {
        const e = { priority, seq: seq++, deadline: now() + withinMs, resolve, cleanup: () => {} }
        const onAbort = () => { settle(e, false); run() }
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true })
          e.cleanup = () => signal.removeEventListener('abort', onAbort)
        }
        queue.push(e)
        run()
      })
    },
    /** The gateway refused a call: the account was too hopeful. */
    refused(retryAfterMs = 0) {
      refill()
      tokens = Math.min(tokens, 0)
      blockedUntil = Math.max(blockedUntil, now() + Math.min(60000, retryAfterMs > 0 ? retryAfterMs : 2000))
    },
    /** About how long a call asked for now would wait, in milliseconds. */
    waitMs(priority = PRIORITY.step) {
      refill()
      const ahead = queue.filter(e => priorityOf(e) <= priority).length
      return msUntil(needs(priority) + ahead)
    },
    waiting() { return queue.length }
  }
}
