import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EXAMPLE_QUESTIONS, WORKSHOP_QUESTIONS } from '../../lib/exampleQuestions.mjs'
import { createSavedAnswers, exampleAsked, isRefreshRequest, refreshAll, startSavedAnswers, unfitToSave, REFRESH_HEADER } from '../../lib/savedAnswers.mjs'

const [example] = EXAMPLE_QUESTIONS
const DAY = 24 * 60 * 60 * 1000

test('only our own questions are ever kept', () => {
  const s = createSavedAnswers()
  assert.equal(s.save('What is the medulla?', { response: 'x' }), false)
  assert.equal(s.find({ message: 'What is the medulla?', accepts: true }), null)
  assert.equal(exampleAsked(` ${example.toLowerCase().replace('?', '')} `), example)
  assert.equal(exampleAsked(`${example} And in larvae?`), '')
  assert.equal(exampleAsked(''), '')
})

test('a kept answer goes only to a client that can say so, once, while it is recent', () => {
  let t = 0
  const s = createSavedAnswers({ now: () => t })
  s.save(example, { response: 'x' })
  const one = [{ role: 'assistant' }, { role: 'user', content: example }]
  const ask = o => s.find({ message: example, messages: one, accepts: true, ...o })
  assert.equal(ask().payload.response, 'x')
  assert.equal(ask().savedAt, new Date(0).toISOString())
  assert.equal(ask({ accepts: false }), null, 'another client')
  assert.equal(ask({ messages: [...one, { role: 'assistant' }, { role: 'user', content: example }] }), null, 'asked again')
  assert.equal(ask({ messages: [{ role: 'user', content: 'What is the medulla?' }, ...one] }).payload.response, 'x', 'later in a chat')
  assert.equal(ask({ language: 'fa' }), null, 'a chat in Persian')
  assert.equal(ask({ focus: { id: 'x' } }), null)
  t = 4 * DAY
  assert.equal(ask(), null, 'too old')
})

test('an answer with something wrong is not kept for everybody', () => {
  const good = { ok: true, responseText: 'Kenyon cells are neurons. '.repeat(12) }
  assert.equal(unfitToSave(good), '')
  for (const bad of [null, { ok: false }, { ...good, modelUnavailable: true }, { ...good, lookupsFailed: true }, { ...good, responseText: 'Short.' }, { ...good, responseText: `${good.responseText} Wait, looking at the list, the id is not there.` }, { ...good, responseText: `${good.responseText} I could not match "DA1" to a VFB term.` }]) {
    assert.notEqual(unfitToSave(bad), '')
  }
})

test('it is off unless switched on, and nobody else can ask for a refresh', async () => {
  const req = h => ({ headers: new Headers(h) })
  assert.equal(startSavedAnswers(), false)
  assert.equal(isRefreshRequest(req({ [REFRESH_HEADER]: 'undefined' })), false)
  process.env.VFB_SAVED_ANSWERS = 'true'
  try {
    const queue = []; const sent = []
    const fetchImpl = async (url, o) => { sent.push(o); return { json: async () => ({ saved: true }) } }
    assert.equal(startSavedAnswers({ fetchImpl, later: (fn, ms) => queue.push({ fn, ms }) }), true)
    assert.equal(startSavedAnswers({ fetchImpl }), false, 'once')
    queue.shift().fn()
    await new Promise(r => setTimeout(r, 5))
    assert.equal(JSON.parse(sent[0].body).question, example)
    assert.equal(isRefreshRequest(req(sent[0].headers)), true)
    assert.equal(isRefreshRequest(req({ [REFRESH_HEADER]: 'guess' })), false)
    assert.equal(isRefreshRequest(req({})), false)
    assert.equal(queue[0].ms, DAY)
  } finally { delete process.env.VFB_SAVED_ANSWERS; delete process.env.VFB_EXAMPLE_REFRESH_TOKEN }
})

test('they are prepared one at a time, and the ones that fail are reported', async () => {
  const order = []
  const failed = await refreshAll({ questions: ['a', 'b', 'c'], gapMs: 7, wait: async ms => order.push(ms), ask: async q => { order.push(q); if (q === 'b') throw new Error('x'); return q !== 'c' } })
  assert.deepEqual(order, ['a', 7, 'b', 7, 'c'])
  assert.deepEqual(failed, ['b', 'c'])
})

test('every question is an example once', () => {
  const all = [...EXAMPLE_QUESTIONS, ...WORKSHOP_QUESTIONS]
  assert.equal(new Set(all.map(exampleAsked)).size, all.length)
})
