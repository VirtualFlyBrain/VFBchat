// Questions whose plan is settled by their wording.
//
// "What neurons are similar to X?" has one plan, whatever X is, and the planner
// took 12 to 60 seconds and two or three of the gateway's calls to write it.
// Here the wording gives it at once. The match is on the WHOLE question, with
// one subject in it: anything more ("... and what do they connect to?") is for
// the planner. So is a subject that turns out not to be a neuron type, which
// only resolving it can tell: lib/orchestrator.mjs asks the planner after all.

const DATASET = '(?:hemibrain|flywire|fafb|manc|banc|fanc|male\\s?cns)'
const KINDS = '(?:neurons?|cells?|(?:neuron|cell)\\s+types?)'
const STRENGTH = '(?:(?:strongest|main|top|major|primary|biggest|largest)\\s+)?'
const ASK = '(?:what|which)'

const step = (tool, args) => [{ tool, args }]
const subjectId = s => `$term:${s}`

const RULES = [
  { kind: 'similar', re: new RegExp(`^${ASK}\\s+(?:${DATASET}\\s+)?${KINDS}\\s+(?:are|look)\\s+(?:the\\s+)?(?:(?:most|morphologically|closely)\\s+)*similar\\s+(?:in\\s+(?:shape|morphology)\\s+)?to\\s+(?<x>.+?)(?:\\s+(?:using|by)\\s+nblast)?$`, 'i'),
    steps: x => step('vfb_find_similar_neurons', { neuron_type: subjectId(x) }) },
  { kind: 'similar', re: new RegExp(`^(?:find|list|show\\s+me)\\s+(?:me\\s+)?(?:the\\s+)?(?:${DATASET}\\s+)?${KINDS}\\s+(?:(?:most|morphologically|closely)\\s+)*similar\\s+to\\s+(?<x>.+?)(?:\\s+(?:using|by)\\s+nblast)?$`, 'i'),
    steps: x => step('vfb_find_similar_neurons', { neuron_type: subjectId(x) }) },
  { kind: 'transmitter', re: new RegExp(`^${ASK}\\s+(?:neuro)?transmitters?\\s+(?:do|does)\\s+(?<x>.+?)\\s+(?:use|release|express)$`, 'i'),
    steps: x => step('vfb_get_neurotransmitter_profile', { neuron_type: subjectId(x) }) },
  { kind: 'transmitter', re: new RegExp(`^${ASK}\\s+(?:neuro)?transmitters?\\s+(?:is|are)\\s+(?:used|released)\\s+by\\s+(?<x>.+?)$`, 'i'),
    steps: x => step('vfb_get_neurotransmitter_profile', { neuron_type: subjectId(x) }) },
  { kind: 'subtypes', re: new RegExp(`^${ASK}\\s+(?:are\\s+the\\s+)?(?:sub-?types|sub-?classes|types|kinds)\\s+of\\s+(?<x>.+?)(?:\\s+(?:are\\s+there|exist))?$`, 'i'),
    steps: x => step('vfb_run_query', { id: subjectId(x), query_type: 'SubclassesOf' }) },
  // The rest are planned from the wording once the subject is known, by the
  // maybeInject... functions, whoever named the subject.
  { kind: 'partners', re: new RegExp(`^${ASK}\\s+(?:are|is)\\s+the\\s+${STRENGTH}(?:up|down)stream\\s+(?:synaptic\\s+)?partners?(?:\\s+(?:neurons?|(?:neuron|cell)\\s+types?))?\\s+(?:of|for)\\s+(?<x>.+?)$`, 'i') },
  { kind: 'partners', re: new RegExp(`^${ASK}\\s+(?:are|is)\\s+the\\s+${STRENGTH}(?:inputs?\\s+(?:in)?to|outputs?\\s+(?:of|from))\\s+(?<x>.+?)$`, 'i') },
  { kind: 'splits', re: new RegExp(`^${ASK}\\s+split-?\\s?gal4\\s+(?:driver\\s+)?lines?\\s+(?:label|target|mark)\\s+(?<x>.+?)$`, 'i') },
  { kind: 'genes', re: new RegExp(`^${ASK}\\s+are\\s+the\\s+(?:(?:top|main|key|best)\\s+)?(?:marker\\s+genes?|gene\\s+markers?)\\s+(?:for|of|in)\\s+(?<x>.+?)$`, 'i'),
    steps: x => step('vfb_scrnaseq_gene_expression', { neuron_type: subjectId(x) }) },
  { kind: 'genes', re: new RegExp(`^${ASK}\\s+genes\\s+(?:are\\s+expressed\\s+(?:in|by)\\s+(?<x>.+?)|(?:do|does)\\s+(?<y>.+?)\\s+express)$`, 'i'),
    steps: x => step('vfb_scrnaseq_gene_expression', { neuron_type: subjectId(x) }) }
]

// More than one thing, or a condition on it.
const COMPOUND_RE = /[,;:?&]|\b(?:and|or|vs|versus|but|not|than|that|which|who|when|where|with|without|in|on|at|from|to|of|for|between|via|if|using|per|by|both|each|all|any)\b/i
const POINTING_RE = /\b(?:it|its|they|them|their|this|that|these|those|one|ones|same|other|others)\b/i

/**
 * { kind, plan } for a question that one of the rules above covers whole, or
 * null. The plan names a subject that is still to be resolved.
 */
export function detectSetPlan(question = '') {
  const q = String(question).trim().replace(/[?.!\s]+$/, '').replace(/\s+/g, ' ')
  if (!q || q.length > 140) return null
  for (const rule of RULES) {
    const m = rule.re.exec(q)
    if (!m) continue
    const subject = String(m.groups.x || m.groups.y || '').replace(/^(?:the|an?)\s+(?=\S)/, '').trim()
    if (!subject || subject.split(' ').length > 7 || COMPOUND_RE.test(subject) || POINTING_RE.test(subject)) return null
    const steps = (rule.steps ? rule.steps(subject) : []).map((s, i) => ({ id: `s${i + 1}`, answers: [String(question)], ...s }))
    return { kind: rule.kind, plan: { intent: 'other', underspecified: false, clarifying_question: '', terms_to_resolve: [subject], steps } }
  }
  return null
}
