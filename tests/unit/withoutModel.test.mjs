// Answering while the language model is away (25-26 December 2026).
// Run: node --test tests/unit/withoutModel.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModelHealth, createProbe, isOutageStatus, retryAfterMs, waitForTurn } from '../../lib/modelHealth.mjs'
import { composePlainAnswer, isWhatWasAsked, subjectsWithoutModel, PLAIN_ANSWER_NOTICE, PLAIN_TERMS_NOTICE } from '../../lib/plainAnswer.mjs'
import { callStructured } from '../../lib/elmClient.mjs'
import { runHarness } from '../../lib/orchestrator.mjs'

test('three failures mean down; one success ends it', () => {
  const h = createModelHealth()
  h.record(false, 502); h.record(false, 502)
  assert.equal(h.isDown(), false)
  h.record(false, 502)
  assert.equal(h.isDown(), true)
  assert.equal(h.status().last_error, 'HTTP 502')
  h.record(true, 200)
  assert.equal(h.status().state, 'available')
})

test('a refusal of our request is not an outage, and parallel timeouts are one', () => {
  assert.equal(isOutageStatus(400), false)
  assert.equal(isOutageStatus(429), false)
  let t = 0
  const h = createModelHealth({ now: () => t })
  for (let i = 0; i < 9; i++) h.record(false, 0)
  assert.equal(h.isDown(), false, 'nine at the same moment count once')
  t = 60000; h.record(false, 0)
  t = 120000; h.record(false, 0)
  assert.equal(h.isDown(), true)
})

test('the test call is shared, limited, and settles the matter either way', async () => {
  let t = 0; let calls = 0; let status = 502
  const health = createModelHealth({ now: () => t })
  const probe = createProbe({ health, now: () => t, wait: async () => {}, fetchImpl: async () => { calls++; return new Response('{}', { status }) } })
  const o = { baseUrl: 'http://x', model: 'm' }
  await Promise.all([probe(o), probe(o)])
  assert.equal(calls, 2, 'asked twice before calling it down')
  assert.equal(health.isDown(), true)
  await probe(o)
  assert.equal(calls, 2, 'not asked again at once')
  t = 31000; status = 200
  assert.equal((await probe(o)).state, 'available')
})

test('no call is made while the model is known to be down', async () => {
  const health = createModelHealth(); let calls = 0
  const o = { baseUrl: 'http://x', model: 'm', messages: [], schema: { type: 'object' }, health, fetchImpl: async () => { calls++; return new Response('', { status: 502 }) } }
  await callStructured(o)
  assert.equal(calls, 3)
  const r = await callStructured(o)
  assert.equal(calls, 3)
  assert.equal(r.unavailable, true)
})

test('a call that is waiting stops when the model is found to be down', async () => {
  const health = createModelHealth()
  setTimeout(() => health.failure(502, { definite: true }), 50)
  const started = Date.now()
  const keepAlive = setInterval(() => {}, 100)
  const r = await callStructured({ baseUrl: 'http://x', model: 'm', messages: [], schema: { type: 'object' }, health, timeoutMs: 60000,
    fetchImpl: (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) })
  clearInterval(keepAlive)
  assert.equal(r.ok, false)
  assert.ok(Date.now() - started < 5000)
})

test('names are read from the question', () => {
  assert.deepEqual(subjectsWithoutModel('How many Kenyon cells are there?'), ['Kenyon cells'])
  assert.deepEqual(subjectsWithoutModel('Which GAL4 lines label the medulla?'), ['medulla'])
  assert.deepEqual(subjectsWithoutModel('How does the ellipsoid body connect to the fan-shaped body?'), ['fan-shaped body', 'ellipsoid body'])
  assert.deepEqual(subjectsWithoutModel('What does VFB_jrchjtk6 connect to downstream?'), [])
  assert.deepEqual(subjectsWithoutModel('Which neurons are there?'), [])
  assert.ok(subjectsWithoutModel('Quelles sont les entrées de la medulla ?').includes('medulla'))
})

test('a near match is not taken for what was typed', () => {
  const t = (name, synonyms = []) => ({ id: 'FBbt_1', digest: { name, synonyms } })
  assert.equal(isWhatWasAsked('Kenyon cells', t('Kenyon cell')), true)
  assert.equal(isWhatWasAsked('MBON01', t('mushroom body output neuron 1', ['MBON01'])), true)
  assert.equal(isWhatWasAsked('learning centre', t('abnormal learning')), false)
})

const kenyon = {
  id: 'FBbt_00003686',
  digest: {
    name: 'Kenyon cell',
    synonyms: [],
    description: 'Intrinsic neuron of the mushroom body. It has a soma in the rind (Ito et al., 1997). ' + 'More text here. '.repeat(40),
    queries: [
      { query_type: 'SubclassesOf', label: 'Subclasses of Kenyon cell', count: 37, countKind: 'exact' },
      { query_type: 'ListAllAvailableImages', label: 'List all available images of Kenyon cell', count: -1, countKind: 'unknown' }
    ]
  }
}

test('with only a term, it says it cannot answer in full and quotes whole sentences', () => {
  const md = composePlainAnswer({ question: 'q', terms: { 'Kenyon cells': kenyon }, evidence: [], plan: [] })
  assert.ok(md.startsWith(PLAIN_TERMS_NOTICE))
  assert.match(md, /Intrinsic neuron of the mushroom body\. It has a soma in the rind \(Ito et al\., 1997\)\. More text here\./)
  assert.match(md, /Subclasses of Kenyon cell: 37/)
  assert.match(md, /images of Kenyon cell: not counted/)
})

test('a finding leads, without raw query names or ids', () => {
  const md = composePlainAnswer({
    question: 'q',
    terms: { 'Kenyon cells': kenyon },
    plan: [{ status: 'satisfied', args: { query_type: 'SubclassesOf' } }],
    evidence: [
      { source: 'vfb', stepId: 's1', claim: 'VFB\'s "SubclassesOf" query returns 2 results, in full: alpha KC (FBbt_00000001); beta KC (FBbt_00000002).' },
      { source: 'vfb', stepId: 's2', claim: 'VFB returned matching entries including the following (a selection): X.' }
    ]
  })
  assert.ok(md.startsWith(PLAIN_ANSWER_NOTICE))
  assert.match(md, /VFB's "Subclasses of Kenyon cell" query returns 2 results, in full:\n\n- alpha KC\n- beta KC/)
  assert.doesNotMatch(md, /SubclassesOf|FBbt_|matching entries/)
})

test('it never says that VFB lacks something', () => {
  const md = composePlainAnswer({ question: 'asdf', terms: {}, evidence: [], plan: [] })
  assert.doesNotMatch(md, /does not (?:currently )?hold|no data|not in VFB/i)
  assert.match(md, /could not tell which VFB term/)
})

test('the harness answers with every model call failing', async () => {
  const tools = {
    vfb_search_terms: { response: { docs: [{ short_form: 'FBbt_00003748', label: 'medulla' }] } },
    vfb_get_term_info: { Id: 'FBbt_00003748', Name: 'medulla', Meta: { Name: '[medulla](FBbt_00003748)', Description: 'The second optic neuropil.' }, Queries: [] }
  }
  const r = await runHarness('Tell me about the medulla please', {
    toolDefs: [], models: {},
    callStructured: async () => ({ ok: false, error: 'HTTP 502' }),
    callText: async () => '', callTextStream: async () => '',
    runTool: async (name) => tools[name] || {}
  })
  assert.equal(r.modelUnavailable, true)
  assert.match(r.answer, /The second optic neuropil\./)
})

test('the health address reports the outage without saying where the gateway is', async () => {
  const saved = { ...process.env }; const realFetch = globalThis.fetch
  process.env.ELM_BASE_URL = 'https://gateway.example/v1'
  globalThis.fetch = async () => new Response('', { status: 502 })
  try {
    const { GET } = await import('../../app/api/health/route.js')
    const res = await GET()
    const body = await res.json()
    assert.equal(res.status, 200)
    assert.equal(body.ok, false)
    assert.match(body.problems[0], /HTTP 502/)
    assert.doesNotMatch(JSON.stringify(body), /gateway\.example/)
  } finally { globalThis.fetch = realFetch; process.env = saved }
})

test('told to slow down, every caller waits, and it is not an outage', async () => {
  let t = 0
  const h = createModelHealth({ now: () => t })
  h.record(false, 429); h.slowDown(); h.slowDown(); h.slowDown()
  assert.equal(h.isDown(), false)
  assert.equal(h.pauseLeft(), 4000, 'refused together is one pause')
  t = 4000; h.slowDown()
  assert.equal(h.pauseLeft(), 8000, 'the next is longer')
  t = 12000; h.success(); h.slowDown()
  assert.equal(h.pauseLeft(), 4000, 'a success starts over')
  h.slowDown(); t = 16000; h.slowDown(30000)
  assert.equal(h.pauseLeft(), 30000, 'the gateway\'s own figure is used')
  const waited = []
  const o = { random: () => 0, wait: async ms => { waited.push(ms) } }
  assert.equal(await waitForTurn(h, o), true)
  assert.equal(await waitForTurn(h, { ...o, withinMs: 1000 }), false)
  assert.deepEqual(waited, [30000])
  assert.equal(retryAfterMs('7'), 7000)
  assert.equal(retryAfterMs(null), 0)
})

test('a refused call is made again, and does not use up its attempts', async () => {
  let t = 0; let n = 0
  const health = createModelHealth({ now: () => t }); health.pauseLeft = () => 0
  const r = await callStructured({ baseUrl: 'http://x', model: 'm', messages: [], schema: { type: 'object' }, health,
    fetchImpl: async () => { n++; t += 60000; return n <= 4 ? new Response('{}', { status: 429 }) : new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] })) } })
  assert.equal(r.ok, true)
  assert.equal(r.attempts, 1)
  assert.equal(n, 5)
})
