import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { foundNothing, noteFailure, unmatchedNameIn, withFailureList, withLookupFailures } from '../../lib/toolLookups.mjs'
import { gateAbsence, resolvedIdForName, resolvedSubjectFor, runHarness } from '../../lib/orchestrator.mjs'

const LH = 'FBbt_00048293'
const label = 'adult lateral horn neuron'

test('nothing found after a failed lookup is an error, not a finding about VFB', () => {
  const failures = []
  const client = withFailureList({ callTool() { return this.x }, x: 7 }, failures)
  assert.equal(client.callTool(), 7)
  noteFailure(client, 'run_query', { id: LH, query_type: 'ListAllAvailableImages' })
  noteFailure({}, 'run_query')
  const empty = JSON.stringify({ tool: 't', resolved: { id: LH, label }, seed_neurons: [{ id: 'VFB_1' }], similar_classes: [], note: 'VFB holds no registered neuron' })
  const out = JSON.parse(withLookupFailures(empty, failures, 't'))
  assert.equal(out.lookup_failed, true)
  assert.match(out.error, /did not complete.*ListAllAvailableImages/)
  assert.equal(out.note, undefined)
  assert.equal(withLookupFailures(empty, [], 't'), empty, 'an honest empty stands')
  const found = JSON.parse(withLookupFailures(JSON.stringify({ similar_classes: [1] }), failures))
  assert.deepEqual(found.similar_classes, [1])
  assert.match(found.incomplete, /may not be everything/)
  assert.equal(foundNothing({ note: 'x' }), false)
})

test('every compound tool runs with a failure list, and every lookup writes to it', () => {
  const route = readFileSync(new URL('../../app/api/chat/route.js', import.meta.url), 'utf8')
  assert.match(route, /withLookupFailures\(out, lookupFailures, name\)/)
  // One way to VFB. A second would fail unrecorded.
  assert.equal(route.match(/\.callTool\(/g).length, 1)
  assert.equal(route.match(/await callMcpToolTextRefreshing\(/g).length, 1)
})

test('a name is known by the label it resolved to, not only as first written', () => {
  const ledger = { terms: { 'lateral horn neurons': { id: LH, digest: { name: label } } } }
  assert.equal(resolvedIdForName(ledger, 'adult lateral horn neurons'), LH)
  assert.equal(unmatchedNameIn({ error: 'Could not resolve "adult lateral horn neurons" to a VFB term.' }), 'adult lateral horn neurons')
})

test('the one subject of a question fills the argument it suits, and only that', () => {
  const neuron = { id: LH, digest: { name: label }, info: { SuperTypes: ['Class', 'Neuron'] } }
  const region = { id: 'FBbt_00003748', digest: { name: 'medulla' }, info: { SuperTypes: ['Class', 'Anatomy'] } }
  assert.equal(resolvedSubjectFor({ terms: { a: neuron } }, 'neuron_type'), label)
  assert.equal(resolvedSubjectFor({ terms: { a: neuron } }, 'region'), '')
  assert.equal(resolvedSubjectFor({ terms: { a: region } }, 'neuron_type'), '')
  assert.equal(resolvedSubjectFor({ terms: { a: neuron, b: region } }, 'focus'), '', 'two subjects')
  assert.equal(resolvedSubjectFor({ terms: { a: neuron, b: { id: null } } }, 'focus'), '', 'one unmatched')
  assert.equal(resolvedSubjectFor({ terms: { a: neuron } }, 'source'), '')
})

const NT = { name: 'vfb_get_neurotransmitter_profile', purpose: 'nt', parameters: { type: 'object', required: ['neuron_type'], properties: { neuron_type: { type: 'string' } } } }
function deps(tool, repaired) {
  const calls = []
  return {
    calls,
    toolDefs: [NT],
    models: { planner: 'm', extract: 'm', synth: 'm' },
    maxToolRounds: 8,
    async callStructured({ schemaName }) {
      calls.push(schemaName)
      if (schemaName === 'plan') return { ok: true, value: { intent: 'other', terms_to_resolve: ['lateral horn neurons'], steps: [{ id: 's1', tool: NT.name, answers: ['x'] }] } }
      if (schemaName === 'extract') return { ok: true, value: { relevant: true, answered: true, claim: 'cholinergic', verbatim: 'q' } }
      if (schemaName.endsWith('_args')) return { ok: true, value: repaired }
      return { ok: false }
    },
    async callText() { return 'Here is something about its connections.' },
    async runTool(name, args) {
      if (name === 'vfb_search_terms') return { response: { docs: [{ short_form: LH, label }] } }
      if (name === 'vfb_get_term_info') return { Name: label, Id: LH, SuperTypes: ['Class', 'Neuron'], Meta: { Name: label }, Queries: [] }
      if (name === NT.name) { calls.push(args); return tool(args, calls) }
      return {}
    }
  }
}

test('a tool that cannot match a name is given the id and asked again', async () => {
  const d = deps(args => (args.neuron_type === LH ? { tool: NT.name, evidence: [1] } : { error: `Could not resolve "${args.neuron_type}" to a VFB neuron class.`, tool: NT.name, recoverable: true }))
  const r = await runHarness('What transmitter do lateral horn neurons use?', d)
  const asked = d.calls.filter(c => typeof c === 'object').map(c => c.neuron_type)
  assert.equal(asked.at(-1), LH)
  assert.ok(!d.calls.includes(`${NT.name}_args`), 'and no model was asked for the name')
  assert.ok(!/did not complete/.test(r.answer))
})

test('a lookup that fails twice is said to have failed', async () => {
  const d = deps(() => ({ error: 'VFB did not complete a lookup this needed (x).', lookup_failed: true, recoverable: true }))
  d.toolDefs = [{ ...NT, name: 'vfb_find_similar_neurons' }]
  const run = d.runTool; const plan = d.callStructured
  d.runTool = (n, a) => run(n === 'vfb_find_similar_neurons' ? NT.name : n, a)
  d.callStructured = async o => {
    const v = await plan(o)
    if (o.schemaName === 'plan') v.value.steps[0].tool = 'vfb_find_similar_neurons'
    if (o.schemaName === 'extract') return { ok: true, value: { relevant: false, answered: false } }
    return v
  }
  const r = await runHarness('What neurons are similar to lateral horn neurons?', d)
  assert.equal(d.calls.filter(c => typeof c === 'object').length, 2)
  assert.match(r.answer, /morphological similarity lookup did not complete/)
})

test('a failure that another step made good is not mentioned', () => {
  const plan = [
    { id: 's1', tool: 'vfb_find_similar_neurons', failure: 'x', status: 'not_found' },
    { id: 's2', tool: 'vfb_run_query', args: { query_type: 'SimilarMorphologyTo' }, status: 'satisfied' }
  ]
  const text = 'They resemble these.'
  assert.equal(gateAbsence({ plan, terms: {}, evidence: [{ stepId: 's2' }] }, text), text)
  assert.match(gateAbsence({ plan, terms: {}, evidence: [] }, text), /did not complete/)
})
