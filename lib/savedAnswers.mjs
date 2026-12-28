// Answers to the welcome screen's own questions, prepared before anyone asks.
//
// A class that opens the chat together clicks the same example together, and
// each click was ten calls of the thirty that the gateway allows. These few
// answers are made once a day by this process, asking itself.
//
// Only EXAMPLE_QUESTIONS are ever kept. The privacy notice says that a user's
// question and its answer are not stored, and they are not: nothing asked by a
// user is written here, only compared with the list. Held in memory, so a new
// release starts with none, and a day is the longest that a VFB data release
// can go unnoticed.

import { randomUUID } from 'node:crypto'
import { EXAMPLE_QUESTIONS } from './exampleQuestions.mjs'

const REFRESH_MS = 24 * 60 * 60 * 1000
const RETRY_MS = 60 * 60 * 1000
// Past this, preparing it has kept failing: better to ask for real.
const MAX_AGE_MS = 3 * REFRESH_MS
const FIRST_AFTER_MS = 60 * 1000
const GAP_MS = 45 * 1000

export const REFRESH_HEADER = 'x-vfb-example-refresh'

const plain = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The example this is, word for word, or ''. */
export function exampleAsked(message) {
  const asked = plain(message)
  return (asked && EXAMPLE_QUESTIONS.find(q => plain(q) === asked)) || ''
}

/** Why an answer is not good enough to be given to everybody, or ''. */
export function unfitToSave(result) {
  if (!result?.ok) return 'failed'
  if (result.modelUnavailable) return 'model-unavailable'
  if (result.lookupsFailed) return 'lookup-failed'
  const text = String(result.responseText || '')
  if (text.length < 200) return 'too-short'
  if (/did not complete|could not match|could not be matched|could not establish/i.test(text)) return 'incomplete'
  return ''
}

export function createSavedAnswers({ now = Date.now } = {}) {
  const kept = new Map()
  return {
    /** Keep a result for an example; for anything else, nothing. */
    save(question, payload) {
      const q = exampleAsked(question)
      if (!q) return false
      kept.set(q, { payload, at: now() })
      return true
    },
    /**
     * { payload, savedAt } if this request may be given a kept answer: the
     * client said that it can show one, and nothing was asked before it.
     */
    find({ message, messages = [], focus = null, accepts = false } = {}) {
      if (!accepts || focus || messages.filter(m => m?.role === 'user').length > 1) return null
      const hit = kept.get(exampleAsked(message))
      if (!hit || now() - hit.at > MAX_AGE_MS) return null
      return { payload: hit.payload, savedAt: new Date(hit.at).toISOString() }
    }
  }
}

export const savedAnswers = createSavedAnswers()

export const savedAnswersOn = () => String(process.env.VFB_SAVED_ANSWERS || '').toLowerCase() === 'true'

// Known to this process alone, and shared through its environment because Next
// may load this module once for each route.
function token() {
  if (!process.env.VFB_EXAMPLE_REFRESH_TOKEN) process.env.VFB_EXAMPLE_REFRESH_TOKEN = randomUUID()
  return process.env.VFB_EXAMPLE_REFRESH_TOKEN
}

/** Is this the process asking itself to prepare an answer? */
export function isRefreshRequest(request) {
  const given = request.headers.get(REFRESH_HEADER)
  return Boolean(savedAnswersOn() && given && given === process.env.VFB_EXAMPLE_REFRESH_TOKEN)
}

/** Prepare every example, one at a time so that people asking are not held up. */
export async function refreshAll({ ask, wait = ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.() }), gapMs = GAP_MS, questions = EXAMPLE_QUESTIONS } = {}) {
  const failed = []
  for (const [i, q] of questions.entries()) {
    if (i) await wait(gapMs)
    const ok = await ask(q).catch(() => false)
    if (!ok) failed.push(q)
  }
  return failed
}

let started = false
/** Start preparing answers, once per process. Called by whatever is asked first. */
export function startSavedAnswers({ port = process.env.PORT || 3000, fetchImpl = fetch, later = (fn, ms) => { setTimeout(fn, ms).unref?.() } } = {}) {
  if (started || !savedAnswersOn()) return false
  started = true
  const ask = async question => {
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [REFRESH_HEADER]: token() },
      body: JSON.stringify({ question })
    })
    return Boolean((await res.json())?.saved)
  }
  const round = async questions => {
    const failed = await refreshAll({ ask, questions })
    if (failed.length) later(() => round(failed), RETRY_MS)
  }
  const daily = async () => { later(daily, REFRESH_MS); await round(EXAMPLE_QUESTIONS) }
  later(daily, FIRST_AFTER_MS)
  return true
}
