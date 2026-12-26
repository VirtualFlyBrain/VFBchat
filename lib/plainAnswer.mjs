// An answer without the language model.
//
// Two jobs that the model normally does, done plainly when it is not there:
// finding what a question is about (subjectsWithoutModel), and setting out what
// was found (composePlainAnswer). Everything between them, looking terms up,
// choosing queries, ranking partners and counting, is code already.
//
// The answer states VFB's own text and numbers and nothing else. It says what it
// is, it draws no conclusion, and it never says that VFB lacks something: with
// no planner, "not found" says nothing about VFB.

import { stripMarkdownLinks } from './markdownLinks.mjs'

export const PLAIN_ANSWER_NOTICE = 'The AI model that writes answers could not reply just now, so this is VFB\'s own data for your question, as recorded and without an explanation.'
// When nothing that ran answers the question itself, the text must not claim to.
export const PLAIN_TERMS_NOTICE = 'The AI model that writes answers could not reply just now, so I cannot answer this in full. This is what VFB records for the terms in your question.'
export const PLAIN_PAGES_NOTICE = 'The AI model that writes answers could not reply just now. These VFB pages are the closest to your question:'
export const PLAIN_NO_TERM_NOTICE = 'The AI model that writes answers could not reply just now, and without it I could not tell which VFB term your question is about.'

// Words that ask rather than name. A run of words between them is a candidate.
const ASKING = new Set(('a an the of in on at to from for by with without within into between and or but if than then as is are was were be been do does did can could '
  + 'would should will may might have has had there their its it this that these those them they i me my we our you your what which who whom whose where when why how many much '
  + 'more most some any all each every other another about tell show give find list explain describe compare name please help want need know see look looks like get got '
  + 'connect connects connected connecting connection connections connectivity connectome connectomes synapse synapses synaptic input inputs output outputs upstream downstream partner partners receive receives '
  + 'provide provides send sends project projects projecting target targets targeting label labels labelled labeled labelling strongest strong strongly weakest best similar similarity '
  + 'difference differences different exist exists available contain contains include includes express expresses expressed expressing expression gal4 split-gal4 split lexa driver drivers line lines stock stocks tool tools '
  + 'gene genes marker markers transcriptomic scrnaseq image images picture pictures 3d data dataset datasets information paper papers publication publications reference references evidence study studies '
  + 'type types kind kinds subtype subtypes subclass subclasses class classes part parts subdivision subdivisions component components structure function functions role anatomy anatomical major main '
  + 'download downloading install python api vfb_connect vfbquery tutorial documentation access account website browser catmaid '
  + 'play plays learning memory behaviour behavior scene cite citing '
  // The small words of other languages, which are in the way of a name that is the same in all of them.
  + 'le la les de des du un une et est sont dans quels quelles quelle quel el los las del en y que cual cuales son der die das den dem ein eine und ist sind im il lo gli nel della di e o os da do no '
  + 'vfb virtual brain-wide drosophila melanogaster fly flies using use used number count total also both same via through across respond responds involved selected current scene neurotransmitter neurotransmitters').split(/\s+/))
// Part of a name after another word ("Kenyon cells"), nothing by themselves.
const NOUNS = new Set(['neuron', 'neurons', 'cell', 'cells', 'region', 'regions', 'neuropil', 'neuropils', 'area', 'areas', 'brain', 'adult', 'larval', 'larva'])
const MAX_SUBJECTS = 3
const MAX_NAME_WORDS = 6

/** The names a question seems to mention, longest first. */
export function subjectsWithoutModel(question = '') {
  const runs = []
  let run = []
  const close = () => {
    while (run.length && NOUNS.has(run[0].toLowerCase()) && run.every(w => NOUNS.has(w.toLowerCase()))) run.shift()
    if (run.length && run.length <= MAX_NAME_WORDS) runs.push(run.join(' '))
    run = []
  }
  for (const raw of String(question || '').normalize('NFKC').split(/\s+/)) {
    const ends = /[,;:?!]$|[^A-Z.]\.$/.test(raw)
    const word = raw.replace(/^[("'“‘]+/, '').replace(/[)"'”’,;:?!.]+$/, m => (raw.includes('(') && m.startsWith(')') ? ')' : '')).replace(/['’]s$/, '')
    if (!word || ASKING.has(word.toLowerCase())) { close(); continue }
    // An id is found by the id rule, not by name.
    if (/^(?:VFB|FBbt|FBgn)[a-z]*_\w+$/i.test(word)) { close(); continue }
    run.push(word)
    if (ends) close()
  }
  close()
  const seen = new Set()
  return runs.filter(r => r.length > 1 && !seen.has(r.toLowerCase()) && seen.add(r.toLowerCase()))
    .sort((a, b) => b.length - a.length).slice(0, MAX_SUBJECTS)
}

const words = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').map(w => w.replace(/s$/, '')).filter(Boolean)

/**
 * Whether a resolved term is what the words said. The resolver may settle on the
 * nearest thing, which a model would then question; nobody does here.
 */
export function isWhatWasAsked(asked, term) {
  if (/_\w*\d/.test(asked)) return true
  const want = words(asked).filter(w => !NOUNS.has(w))
  if (!want.length) return true
  const names = [term.digest?.name, term.label, ...(term.digest?.synonyms || [])]
  return names.some(n => { const have = new Set(words(n)); return want.every(w => have.has(w)) })
}

/** The first sentences of a definition, whole, up to about `max` characters. */
function opening(text, max = 420) {
  const clean = stripMarkdownLinks(String(text || '')).replace(/\s+/g, ' ').trim()
  let out = ''
  for (const s of clean.split(/(?<=[.!?])\s+(?=[A-Z])/)) {
    if (out && out.length + s.length > max) break
    out += (out ? ' ' : '') + s
  }
  return out
}

const countOf = q => q.countKind === 'exact' ? Number(q.count).toLocaleString('en-US')
  : q.countKind === 'many' ? 'many results' : 'not counted'

/**
 * @param {object} ledger   the finished run
 * @param {object} [o]
 * @param {Array}  [o.queries]  [{termId, query}] that fit the question, best first
 * @param {Array}  [o.pages]    [{title, url}] documentation pages on the subject
 * @returns {string} markdown
 */
export function composePlainAnswer(ledger = {}, { queries = [], pages = [] } = {}) {
  const terms = []
  for (const [asked, t] of Object.entries(ledger.terms || {})) {
    if (!t?.id || !t.digest?.name || terms.some(x => x.id === t.id) || !isWhatWasAsked(asked, t)) continue
    terms.push(t)
  }
  const claims = plainClaims(ledger)
  const links = pages.slice(0, 3).map(d => `- [${stripMarkdownLinks(d.title || d.url)}](${d.url})`).join('\n')

  if (!terms.length && !claims.length) {
    return links
      ? `${PLAIN_PAGES_NOTICE}\n\n${links}`
      : `${PLAIN_NO_TERM_NOTICE}\n\nYou can ask again with the name of a neuron, brain region, gene or dataset, for example "What is the medulla?", or look it up with the search on [Virtual Fly Brain](https://virtualflybrain.org).`
  }

  const direct = claims.length || (ledger.tables || []).length || queries.some(q => terms.some(t => t.id === q.termId))
  const out = [direct ? PLAIN_ANSWER_NOTICE : PLAIN_TERMS_NOTICE, ...claims]
  // What has been run and is answered above, or in a table under this text, is
  // not offered a second time.
  const ran = new Set((ledger.plan || []).filter(s => s.status === 'satisfied').map(s => s.args?.query_type).filter(Boolean))
  for (const t of terms.slice(0, MAX_SUBJECTS)) {
    const lines = []
    const definition = claims.length ? '' : opening(t.digest.description)
    if (definition) lines.push(definition)
    const all = (t.digest.queries || []).filter(q => q.label && !(claims.length && ran.has(q.query_type)))
    const fitting = queries.filter(q => q.termId === t.id && all.includes(q.query)).map(q => q.query)
    // What fits the question; failing that, a few things VFB can show.
    const offered = fitting.length ? fitting.slice(0, 3) : claims.length ? [] : all.slice(0, 4)
    if (offered.length) {
      lines.push(`${fitting.length ? 'VFB data that fits your question' : 'VFB also has'}:\n\n${offered.map(q => `- ${stripMarkdownLinks(q.label)}: ${countOf(q)}`).join('\n')}`)
    }
    if (lines.length) out.push(claims.length ? lines.join('\n\n') : [`**${t.digest.name}**`, ...lines].join('\n\n'))
  }
  if (links) out.push(`These VFB pages may also help:\n\n${links}`)
  return out.join('\n\n')
}

/** The findings of the steps that ran, worded for a reader rather than a model. */
function plainClaims(ledger) {
  const rows = (ledger.evidence || []).filter(e => e.source === 'vfb' && e.stepId && e.claim)
  // The tree under the answer lists the subclasses, so the flat list goes.
  const hasTree = (ledger.appendices || []).some(Boolean)
  const labels = new Map([['AllDatasets', 'Datasets in VFB']].concat(Object.values(ledger.terms || {}).flatMap(t => (t?.digest?.queries || []).map(q => [q.query_type, stripMarkdownLinks(q.label || '')]))))
  const hasSplits = rows.some(r => /^VFB records (?:at least )?\d+ split-GAL4 combinations/.test(r.claim))
  const claims = []
  for (const row of rows) {
    let c = String(row.claim).trim()
    // A handful of search hits: the terms themselves say it better.
    if (/^VFB returned matching entries/.test(c)) continue
    if (hasTree && /^VFB's "SubclassesOf"/.test(c)) continue
    if (/^\w+_\w+$/.test(c)) continue
    // The class's own split query is empty, and its subtypes have splits.
    if (hasSplits && /^VFB records no split-GAL4 lines/.test(c)) continue
    c = c.replace(/^VFB's "(\w+)" query/, (m, type) => labels.get(type) ? `VFB's "${labels.get(type)}" query` : m)
      .replace(', with their VFB ids,', '')
      .replace(/ \((?:VFB|FBbt|FBgn|FBti|FBtp|FBal)[a-z]*_\w+\)/g, '')
      .replace(' The full tree is shown below the answer.', ' The full tree is below.')
    const list = /^(.*?(?:\bare|\bin full|\bof them|\bsubtypes)): (.+?)\.?$/s.exec(c)
    if (list && list[2].includes('; ')) c = `${list[1]}:\n\n${list[2].split('; ').map(x => `- ${x}`).join('\n')}`
    if (!claims.includes(c)) claims.push(c)
  }
  return claims.slice(0, 4)
}
