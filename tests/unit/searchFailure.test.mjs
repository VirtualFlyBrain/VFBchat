import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runHarness } from '../../lib/orchestrator.mjs'

function deps(failures) {
  let left = failures; const searches = []; const prompts = []
  return {
    searches, prompts, toolDefs: [], models: {}, maxToolRounds: 4, searchRetryMs: 1,
    async callStructured({ schemaName }) {
      if (schemaName === 'plan') return { ok: true, value: { intent: 'other', terms_to_resolve: ['medulla'], steps: [] } }
      return { ok: false }
    },
    async callText({ messages }) { prompts.push(JSON.stringify(messages)); return 'An answer.' },
    async runTool(name, args) {
      if (name === 'vfb_search_terms') {
        searches.push(args.query)
        if (left-- > 0) return { error: 'request timed out', tool: name }
        return { response: { docs: [{ short_form: 'FBbt_00003748', label: 'medulla', facets_annotation: ['Class', 'Anatomy'] }] } }
      }
      if (name === 'vfb_get_term_info') return { Name: 'medulla', Id: args.id, SuperTypes: ['Class', 'Anatomy'], Meta: { Name: 'medulla' }, Queries: [] }
      return {}
    }
  }
}

test('a search that fails once is asked for again', async () => {
  const d = deps(1)
  const { ledger } = await runHarness('What are the parts of the medulla?', d)
  assert.equal(ledger.terms.medulla.id, 'FBbt_00003748')
  assert.deepEqual(d.searches.slice(0, 2), ['medulla', 'medulla'])
})

test('a search that keeps failing says nothing about the name', async () => {
  const d = deps(Infinity)
  const { ledger } = await runHarness('What are the parts of the medulla?', d)
  assert.equal(ledger.terms.medulla.id, null)
  assert.equal(ledger.terms.medulla.truncated, true)
  assert.match(d.prompts.join(''), /did not finish/)
  assert.doesNotMatch(d.prompts.join(''), /search returned nothing at all for this wording/)
})
