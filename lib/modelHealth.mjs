// Is the language model answering?
//
// The gateway goes away as a whole: on 25-26 December 2026 every call returned
// HTTP 502 for more than fourteen hours. Each question still made every one of
// its model calls, then threw away the VFB data it had gathered and said
// "please try again in a moment". This module is the memory that lets a request
// know the model is down: skip the calls, and answer from VFB's data
// (lib/plainAnswer.mjs).
//
// A small circuit breaker, per process. FAILURES_TO_OPEN failures with no
// success between them and the model is taken to be down; one failure is a
// blip, and the callers retry. While it is down no question is spent finding
// out: a one-token test call does that, at most once every PROBE_EVERY_MS.
// Nothing is persisted, and nothing about a question is kept.

import { createCallGate } from './callGate.mjs'

const FAILURES_TO_OPEN = 3
const SAME_MOMENT_MS = 5 * 1000
const PROBE_EVERY_MS = 30 * 1000

/**
 * Whether an outcome says that the SERVICE is unavailable. A 400 or 422 is
 * about our request and a 429 about our rate; both say that it is there.
 * Status 0 is a network failure or a timeout.
 */
export function isOutageStatus(status) {
  return status === 0 || status === 401 || status === 403 || status === 404 || status >= 500
}

// Told to slow down (HTTP 429), every caller waits for the same moment rather
// than each retrying at once, which is what kept the limit exceeded: on 26
// December 2026 eight questions side by side made 250 refused calls in two
// minutes, and most were answered as if the model were down.
const PAUSES_MS = [4000, 8000, 15000, 25000]
const MAX_PAUSE_MS = 60 * 1000

export function createModelHealth({ now = Date.now, failuresToOpen = FAILURES_TO_OPEN, log = null, gate = null } = {}) {
  let failures = 0
  let lastSilentAt = -Infinity
  let downSince = null
  let lastError = null
  let lastSuccessAt = null
  let pausedUntil = 0
  let pauses = 0
  return {
    isDown() { return downSince !== null },
    /** Milliseconds since the model last replied; Infinity if it never has. */
    sinceSuccess() { return lastSuccessAt === null ? Infinity : now() - lastSuccessAt },
    success() {
      if (log && downSince !== null) log('[VFBchat] MODEL BACK')
      failures = 0
      downSince = null
      lastError = null
      lastSuccessAt = now()
      if (now() >= pausedUntil) pauses = 0
    },
    /** The gateway said to slow down; `retryAfterMs` is its own figure, if given. */
    slowDown(retryAfterMs = 0) {
      // With a queue, calls come back one at a time and in order, so nobody
      // needs a growing pause: the queue is only told that it was too quick.
      if (gate) {
        gate.refused(retryAfterMs)
        if (log) log(`[VFBchat] MODEL RATE LIMIT | ${gate.waiting()} calls waiting`)
        return
      }
      // Calls already in flight are refused together: one refusal, one pause.
      if (now() < pausedUntil) return
      const wait = Math.min(MAX_PAUSE_MS, retryAfterMs > 0 ? retryAfterMs : PAUSES_MS[Math.min(pauses, PAUSES_MS.length - 1)])
      pauses += 1
      pausedUntil = now() + wait
      if (log) log(`[VFBchat] MODEL RATE LIMIT | waiting ${Math.round(wait / 1000)} s`)
    },
    /** Milliseconds until a call may be made; 0 for now. */
    pauseLeft(priority) { return gate ? gate.waitMs(priority) : Math.max(0, pausedUntil - now()) },
    gate,
    /** `definite` is for the test call: its only job was to ask. */
    failure(status, { definite = false } = {}) {
      lastError = status ? `HTTP ${status}` : 'no response'
      // The planner's votes run side by side, so one slow question can time out
      // three times at once. That is one thing going wrong, not three.
      if (!status && !definite) {
        if (now() - lastSilentAt < SAME_MOMENT_MS) return
        lastSilentAt = now()
      }
      failures += 1
      if (log && downSince === null) log(`[VFBchat] MODEL FAILURE | ${lastError} | ${definite ? 'test call' : `${failures} of ${failuresToOpen}`}`)
      if (downSince === null && (definite || failures >= failuresToOpen)) {
        downSince = now()
        if (log) log('[VFBchat] MODEL DOWN | answering from VFB data until it replies')
      }
    },
    /** Record how one call ended. */
    record(ok, status) {
      if (ok) this.success()
      else if (isOutageStatus(status)) this.failure(status)
    },
    status() {
      return {
        state: downSince !== null ? 'unavailable' : lastSuccessAt !== null ? 'available' : 'unknown',
        since: downSince !== null ? new Date(downSince).toISOString() : null,
        last_success: lastSuccessAt !== null ? new Date(lastSuccessAt).toISOString() : null,
        last_error: lastError
      }
    }
  }
}

/**
 * Wait for a turn to call the model: in the queue where there is one, by
 * `priority` (lib/callGate.mjs). Otherwise wait out a pause, with a spread so that the callers do not all return in the
 * same instant. false if the wait would pass `withinMs`, or the reader left.
 */
export async function waitForTurn(health, { withinMs = Infinity, signal = null, priority = undefined, random = Math.random, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (health?.gate) return health.gate.acquire({ priority, withinMs, signal })
  const left = health?.pauseLeft?.() || 0
  if (!left) return true
  const ms = left + Math.round(random() * 3000)
  if (ms > withinMs) return false
  await wait(ms)
  return !signal?.aborted
}

/** Retry-After in milliseconds: seconds or a date; 0 when absent. */
export function retryAfterMs(value, now = Date.now()) {
  if (!value) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - now) : 0
}

/** The one this process uses. */
export const modelHealth = createModelHealth({ log: line => console.error(line), gate: createCallGate() })

/**
 * A test call: the smallest completion there is. Not the model list, which can
 * be served while the model behind it fails. Callers share one in flight, and
 * inside `everyMs` of the last one get what is already known.
 *
 * To declare a working model down takes two failures in a row, since that stops
 * the calls in progress. To find that it is still down takes one.
 */
export function createProbe({ health = modelHealth, fetchImpl = (...a) => fetch(...a), now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let lastAt = -Infinity
  let running = null
  const once = async ({ baseUrl, apiKey, model, timeoutMs }) => {
    try {
      const res = await fetchImpl(`${String(baseUrl || '').replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1, stream: false }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      await res.text().catch(() => '')
      return res.status
    } catch {
      return 0
    }
  }
  return function probe({ everyMs = PROBE_EVERY_MS, ...call }) {
    if (running) return running
    if (now() - lastAt < everyMs) return Promise.resolve(health.status())
    lastAt = now()
    running = (async () => {
      const known = health.isDown()
      let status = await once({ ...call, timeoutMs: known ? 10000 : 20000 })
      if (!known && isOutageStatus(status)) {
        await wait(2000)
        status = await once({ ...call, timeoutMs: 20000 })
      }
      if (!isOutageStatus(status)) health.success()
      else health.failure(status, { definite: true })
      return health.status()
    })().finally(() => { running = null })
    return running
  }
}

export const probeModel = createProbe()

/**
 * Stops a call that is waiting for a model found to be down in the meantime.
 * @returns {() => void} call it when the wait is over
 */
export function abortWhenDown(health, abort) {
  if (!health) return () => {}
  const timer = setInterval(() => { if (health.isDown()) abort() }, 1000)
  timer.unref?.()
  return () => clearInterval(timer)
}
