// A question in another language is put into English before it is worked on.
// Run: node --test tests/unit/questionInEnglish.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { claimSplits, looksForeign, questionInEnglish, runHarness, unplannedQuestionSymbols } from '../../lib/orchestrator.mjs'
import { detectFastPath, isReagentKind, normalizePlan } from '../../lib/planner.mjs'
import { resolveQuestionToTemplate } from '../../lib/anaphora.mjs'
import { keepLinkNames } from '../../lib/translateAnswer.mjs'

const says = (english_question, language = 'de', more = {}) => ({ callStructured: async () => ({ ok: true, value: { language, english_question, requested_language: '', language_request_only: false, ...more } }) })
const english = async (...a) => (await questionInEnglish(...a))?.english || ''

test('a faithful translation is used', async () => {
  const en = 'Which split-GAL4 lines label the Kenyon cells of the mushroom body?'
  assert.deepEqual(await questionInEnglish('Welche split-GAL4-Linien markieren die Kenyon-Zellen des Pilzkörpers?', '', says(en)), { english: en, language: 'de', requested: '' })
})

test('one that loses an id, a number or a symbol is not', async () => {
  assert.equal(await english('Wie viele Partner hat VFB_jrchjtk6?', 'de', says('How many partners does it have?')), '')
  assert.equal(await english('Was ist nompC-LexA?', 'de', says('What is this line?')), '')
  assert.equal(await english('Zeige 5 Bilder', 'de', says('Show images')), '')
  assert.equal(await english('LC4神经元连接到什么？', '', says('What do LC4 neurons connect to?', 'zh')), 'What do LC4 neurons connect to?')
})

test('English, a language request and a failed call leave the question as it was', async () => {
  assert.equal(await questionInEnglish('mushroom body lobes image', '', says('mushroom body lobes image', 'en')), null)
  assert.equal(await questionInEnglish('auf Deutsch bitte', '', says('In German please', 'de', { language_request_only: true })), null)
  assert.equal(await questionInEnglish('Was ist die Medulla?', 'de', { callStructured: async () => ({ ok: false }) }), null)
  assert.equal(await questionInEnglish('Was ist die Medulla?', 'de', { callStructured: async () => { throw new Error('x') } }), null)
})

test('looksForeign reads the words', () => {
  for (const q of ['Welche split-GAL4-Linien markieren die Kenyon-Zellen?', 'Was ist die Medulla?', 'キノコ体の構造は？', 'LC4神经元连接到什么？', 'chand ta driverline dar flywire data vojood dare?', 'Mi az ellipszis test?', 'Quelles sont les entrées de la medulla ?']) assert.equal(looksForeign(q), true, q)
  for (const q of ['What is the medulla?', 'mushroom body', 'medulla', 'Kenyon cells', 'Show me LC4', 'α/β Kenyon cells', 'VFB_jrchjtk6', 'inputs to DA1 lPN', 'DA1 lPN split-GAL4 lines image', 'How does α/β differ from γ?', '']) assert.equal(looksForeign(q), false, q)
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
      if (schemaName === 'plan') deps.planned = [...(deps.planned || []), messages.at(-1).content]
      if (schemaName === 'plan') return { ok: true, value: plan }
      if (schemaName === 'english_question') return english ? { ok: true, value: { language: plan.language, english_question: english, requested_language: '', language_request_only: false } } : { ok: false }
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
  assert.equal(deps.planned.length, 1, 'planned once')
  assert.ok(deps.planned[0].includes(en), 'the planner reads the English')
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

test('a language the quick reading misses is caught by the planner', async () => {
  const { deps } = harness({ plan: plan('nl'), english: 'What is known about Kenyon cells and driver lines?' })
  const r = await runHarness('Tell iets of Kenyon cells', deps)
  assert.equal(r.ledger.question, 'What is known about Kenyon cells and driver lines?')
  assert.equal(r.ledger.language, 'nl')
  assert.equal(deps.planned.length, 2)
})

test('"part of what" asks for the whole, not the parts', () => {
  for (const q of ['What is the medulla part of?', 'What larger brain region is the medulla part of?', 'Which system is the medulla a part of?']) {
    assert.equal(resolveQuestionToTemplate(q), null, q)
    assert.deepEqual(detectFastPath(q)?.terms_to_resolve, ['medulla'], q)
  }
  assert.equal(resolveQuestionToTemplate('What are the parts of the medulla?')?.query_type, 'PartsOf')
})

test('split combinations are counted from the rows tagged Split', () => {
  const row = (id, name, where, tags) => ({ id, name: `[${name} expression pattern](${id})`, expressed_in: `[${where}](FBbt_1)`, tags })
  const r = claimSplits({ count: 3, rows: [
    row('a', 'P{A.DBD} ∩ P{B.AD}', 'gamma Kenyon cell', 'Expression_pattern|Split'),
    row('b', 'P{GAL4}X', 'Kenyon cell', 'Expression_pattern'),
    row('c', 'P{C.DBD} ∩ P{B.AD}', 'alpha/beta Kenyon cell', 'Expression_pattern|Split')
  ] }, 'Kenyon cell')
  assert.equal(r.total, 2)
  assert.match(r.claim, /records 2 split-GAL4 combinations .* in Kenyon cell or its subtypes: P\{A\.DBD\} ∩ P\{B\.AD\} \(gamma Kenyon cell\)/)
  assert.doesNotMatch(r.claim, /GAL4\}X/)
  assert.equal(claimSplits({ count: 1, rows: [row('b', 'x', 'y', 'Expression_pattern')] }), null)
})

test('VFB names in links are put back into English', () => {
  const src = 'The [fan-shaped body](https://x/FBbt_00003679 "Open it") is large; [405](https://x/q) reports.'
  assert.equal(keepLinkNames(src, '[بدن بادبزنی](https://x/FBbt_00003679 "Open it") بزرگ است؛ [405](https://x/q).'), '[fan-shaped body](https://x/FBbt_00003679 "Open it") (بدن بادبزنی) بزرگ است؛ [405](https://x/q).')
  const kept = 'Der [fan-shaped body](https://x/FBbt_00003679 "Open it") (Fächerkörper) ist groß.'
  assert.equal(keepLinkNames(src, kept), kept)
})

test('an empty reply is asked for again; a model known to be down is not', async () => {
  for (const [down, calls] of [[false, 2], [true, 1]]) {
    const { deps } = harness({ plan: plan('en') })
    let n = 0
    deps.callText = async () => { n++; return n === 2 ? 'Second time.' : '' }
    deps.modelIsDown = () => down
    const r = await runHarness('Please compare drivers for the Kenyon cell with me', deps)
    assert.equal(n, calls)
    assert.equal(Boolean(r.modelUnavailable), down)
  }
})
