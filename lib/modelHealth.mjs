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

export function createModelHealth({ now = Date.now, failuresToOpen = FAILURES_TO_OPEN } = {}) {
  let failures = 0
  let lastSilentAt = -Infinity
  let downSince = null
  let lastError = null
  let lastSuccessAt = null
  return {
    isDown() { return downSince !== null },
    /** Milliseconds since the model last replied; Infinity if it never has. */
    sinceSuccess() { return lastSuccessAt === null ? Infinity : now() - lastSuccessAt },
    success() {
      failures = 0
      downSince = null
      lastError = null
      lastSuccessAt = now()
    },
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
      if (downSince === null && (definite || failures >= failuresToOpen)) downSince = now()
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

/** The one this process uses. */
export const modelHealth = createModelHealth()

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
