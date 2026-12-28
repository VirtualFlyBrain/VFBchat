import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectSetPlan } from '../../lib/setPlans.mjs'
import { runHarness } from '../../lib/orchestrator.mjs'

const read = q => { const h = detectSetPlan(q); return h ? `${h.kind}: ${h.plan.terms_to_resolve[0]}` : null }

test('the wording settles the plan for a question about one thing', () => {
  for (const [q, want] of [
    ['What neurons are similar to adult lateral horn neurons?', 'similar: adult lateral horn neurons'],
    ['Which hemibrain neurons are most similar to mAL neurons?', 'similar: mAL neurons'],
    ['Find neurons similar to DA1 using NBLAST', 'similar: DA1'],
    ['What neurotransmitter do mushroom body Kenyon cells use?', 'transmitter: mushroom body Kenyon cells'],
    ['Which neurotransmitter is used by the LC4 neuron?', 'transmitter: LC4 neuron'],
    ['What are the subclasses of Kenyon cell?', 'subtypes: Kenyon cell'],
    ['what are the strongest downstream partner cell types of EPG neurons?', 'partners: EPG neurons'],
    ['What are the strongest inputs to giant fibre neurons?', 'partners: giant fibre neurons'],
    ['Which split-GAL4 lines label gamma Kenyon cells?', 'splits: gamma Kenyon cells'],
    ['What genes are expressed in the antennal lobe?', 'genes: antennal lobe'],
    ['What are the marker genes for dopaminergic neurons?', 'genes: dopaminergic neurons'],
    ['Which genes do T4 neurons express?', 'genes: T4 neurons'],
    ['What are the inputs to AN neurons?', 'partners: AN neurons']
  ]) assert.equal(read(q), want, q)
})

test('anything more than that is for the planner', () => {
  for (const q of [
    'What neurons are similar to LC4 and what do they connect to?',
    'What neurons are similar to LC4 but in the other hemisphere?',
    'What neurons are similar to them?',
    'What neurons are similar to that one?',
    'Which neurons are similar to LC4 or LC6?',
    'What neurotransmitter do neurons in the medulla use?',
    'What are the inputs to the neurons that LC4 targets?',
    'What are the strongest inputs to LC4 in FlyWire?',
    'How similar are LC4 and LC6?',
    'Which split-GAL4 lines label the Kenyon cells of the mushroom body?',
    'What is NBLAST?', ''
  ]) assert.equal(read(q), null, q)
})

function deps({ flags = ['Class', 'Neuron'], found = true } = {}) {
  const calls = []
  const TOOLS = ['vfb_find_similar_neurons', 'vfb_get_neurotransmitter_profile']
  return {
    calls, models: {}, maxToolRounds: 6,
    toolDefs: TOOLS.map(name => ({ name, purpose: 'x', parameters: { type: 'object', required: ['neuron_type'], properties: { neuron_type: { type: 'string' } } } })),
    async callStructured({ schemaName }) {
      calls.push(schemaName)
      if (schemaName === 'plan') return { ok: true, value: { intent: 'other', terms_to_resolve: ['Kenyon cell'], steps: [] } }
      if (schemaName === 'extract') return { ok: true, value: { relevant: true, answered: true, claim: 'c', verbatim: 'v' } }
      return { ok: false }
    },
    async callText() { return 'An answer.' },
    async runTool(name, args) {
      if (name === 'vfb_search_terms') return { response: { docs: found ? [{ short_form: 'FBbt_00003686', label: 'Kenyon cell' }] : [] } }
      if (name === 'vfb_get_term_info') return { Name: 'Kenyon cell', Id: 'FBbt_00003686', SuperTypes: flags, Meta: { Name: 'Kenyon cell' }, Queries: [] }
      if (TOOLS.includes(name)) calls.push([name, args.neuron_type])
      return { tool: name, evidence: [1] }
    }
  }
}

test('a neuron type is answered without the planner', async () => {
  const d = deps()
  await runHarness('What neurotransmitter do Kenyon cells use?', d)
  assert.ok(!d.calls.includes('plan'))
  assert.deepEqual(d.calls.find(Array.isArray), ['vfb_get_neurotransmitter_profile', 'FBbt_00003686'])
})

test('a region, or a name that matches nothing, goes to the planner after all', async () => {
  for (const o of [{ flags: ['Class', 'Anatomy'] }, { found: false }]) {
    const d = deps(o)
    await runHarness('What neurotransmitter do Kenyon cells use?', d)
    assert.equal(d.calls.filter(c => c === 'plan').length, 1, JSON.stringify(o))
    assert.ok(!d.calls.some(Array.isArray), 'and the tool for a neuron type is not run on it')
  }
})

test('the rules that add steps run again for the planner\'s plan', async () => {
  const d = deps({ flags: ['Class', 'Anatomy'] })
  d.toolDefs.push({ name: 'vfb_get_region_neuron_count', purpose: 'x', parameters: { type: 'object', required: ['region'], properties: { region: { type: 'string' } } } })
  const { trace } = await runHarness('What are the strongest inputs to Kenyon cell?', d)
  const at = trace.findIndex(e => e.via === 'set-plan-dropped')
  assert.ok(at > 0)
  assert.equal(trace.filter(e => e.via === 'planner').length, 1)
})

test('no single-cell data is something VFB says, so the answer may say it', async () => {
  const d = deps()
  d.toolDefs.push({ name: 'vfb_scrnaseq_gene_expression', purpose: 'x', parameters: { type: 'object', required: ['neuron_type'], properties: { neuron_type: { type: 'string' } } } })
  const run = d.runTool
  d.runTool = async (n, a) => (n === 'vfb_scrnaseq_gene_expression' ? { tool: n, has_scrnaseq: false, note: 'VFB does not currently hold scRNA-seq expression data for Kenyon cell.' } : run(n, a))
  d.callText = async () => 'VFB does not currently hold single-cell data (e.g., scRNA-seq clusters) for Kenyon cell.'
  const r = await runHarness('What genes are expressed in Kenyon cells?', d)
  assert.match(r.answer, /^VFB does not currently hold single-cell data \(e\.g\., scRNA-seq clusters\) for Kenyon cell\.$/)
  assert.ok(!d.calls.includes('plan'))
})

test('expression levels are not passed off as marker genes', async () => {
  const d = deps()
  d.toolDefs.push({ name: 'vfb_scrnaseq_gene_expression', purpose: 'x', parameters: { type: 'object', required: ['neuron_type'], properties: { neuron_type: { type: 'string' } } } })
  const run = d.runTool
  d.runTool = async (n, a) => (n === 'vfb_scrnaseq_gene_expression' ? { tool: n, has_scrnaseq: true, not_markers: 'VFB records levels, not which genes are markers.', genes: [{ symbol: 'ple' }, { symbol: 'Vmat' }] } : run(n, a))
  const { ledger } = await runHarness('What are the marker genes for Kenyon cells?', d)
  assert.ok(ledger.evidence.some(e => /not which genes are markers\. In order of peak level: ple, Vmat/.test(e.claim)))
})
