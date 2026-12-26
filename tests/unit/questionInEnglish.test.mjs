// A question in another language is put into English before it is worked on.
// Run: node --test tests/unit/questionInEnglish.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { questionInEnglish, runHarness, unplannedQuestionSymbols } from '../../lib/orchestrator.mjs'
import { isReagentKind, normalizePlan } from '../../lib/planner.mjs'

const says = value => ({ callStructured: async () => ({ ok: true, value: { english_question: value } }) })

test('a faithful translation is used', async () => {
  const en = 'Which split-GAL4 lines label the Kenyon cells of the mushroom body?'
  assert.equal(await questionInEnglish('Welche split-GAL4-Linien markieren die Kenyon-Zellen des Pilzkörpers?', 'de', says(en)), en)
})

test('one that loses an id, a number or a symbol is not', async () => {
  assert.equal(await questionInEnglish('Wie viele Partner hat VFB_jrchjtk6?', 'de', says('How many partners does it have?')), '')
  assert.equal(await questionInEnglish('Was ist nompC-LexA?', 'de', says('What is this line?')), '')
  assert.equal(await questionInEnglish('Zeige 5 Bilder', 'de', says('Show images')), '')
  assert.equal(await questionInEnglish('LC4神经元连接到什么？', 'zh', says('What do LC4 neurons connect to?')), 'What do LC4 neurons connect to?')
})

test('a failed call leaves the question as it was', async () => {
  assert.equal(await questionInEnglish('Was ist die Medulla?', 'de', { callStructured: async () => ({ ok: false }) }), '')
  assert.equal(await questionInEnglish('Was ist die Medulla?', 'de', { callStructured: async () => { throw new Error('x') } }), '')
})

test('a kind of reagent is not a name; a named line is', () => {
  for (const n of ['split-GAL4 lines', 'split-GAL4-Linien', 'split-GAL4 driver', 'GAL4 drivers', 'líneas GAL4']) assert.equal(isReagentKind(n), true, n)
  for (const n of ['OK107-GAL4', 'elav-GAL4', 'nompC-lexA', 'MB002B split-GAL4', 'Kenyon cells', '']) assert.equal(isReagentKind(n), false, n)
  assert.deepEqual(normalizePlan({ intent: 'genetic_tools', terms_to_resolve: ['split-GAL4 lines', 'Kenyon cell'], steps: [] }).terms_to_resolve, ['Kenyon cell'])
  assert.ok(!unplannedQuestionSymbols('Welche split-GAL4-Linien markieren die Medulla?').some(s => /split/i.test(s)))
})

function harness({ plan, english }) {
  const calls = []; const searches = []
  const deps = {
    toolDefs: [], models: {},
    callStructured: async ({ schemaName, messages }) => {
      calls.push(schemaName)
      if (schemaName === 'plan') return { ok: true, value: plan }
      if (schemaName === 'english_question') return english ? { ok: true, value: { english_question: english } } : { ok: false }
      return { ok: false }
    },
    callText: async m => { deps.synth = JSON.stringify(m); return 'An answer.' },
    runTool: async (name, args) => {
      if (name === 'vfb_search_terms') { searches.push(args.query); return { response: { docs: /kenyon/i.test(args.query) ? [{ short_form: 'FBbt_00003686', label: 'Kenyon cell' }] : [] } } }
      if (name === 'vfb_get_term_info') return { Id: 'FBbt_00003686', Name: 'Kenyon cell', Meta: { Name: '[Kenyon cell](FBbt_00003686)', Description: 'Intrinsic neuron.' }, Queries: [] }
      return {}
    }
  }
  return { deps, calls, searches }
}
const plan = language => ({ intent: 'genetic_tools', underspecified: false, clarifying_question: '', terms_to_resolve: ['Kenyon cell'], steps: [], language, requested_language: '', language_request_only: false })

test('the harness works on the English question and still answers in German', async () => {
  const en = 'Which split-GAL4 lines label the Kenyon cells of the mushroom body?'
  const { deps, searches } = harness({ plan: plan('de'), english: en })
  const r = await runHarness('Welche split-GAL4-Linien markieren die Kenyon-Zellen des Pilzkörpers?', deps)
  assert.equal(r.ledger.question, en)
  assert.equal(r.ledger.language, 'de')
  assert.ok(!searches.some(q => /split|zellen|linien/i.test(q)), searches.join(' | '))
})

test('an English question costs no translation call', async () => {
  const { deps, calls } = harness({ plan: plan('en') })
  await runHarness('Please compare drivers for the Kenyon cell with me', deps)
  assert.ok(!calls.includes('english_question'))
})

test('without a translation the original question is used, as before', async () => {
  const { deps } = harness({ plan: plan('de') })
  const q = 'Welche Linien markieren die Kenyon-Zellen?'
  assert.equal((await runHarness(q, deps)).ledger.question, q)
})
