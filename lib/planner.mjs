// Planner (pure) — one structured call that turns a user question into a typed
// plan the deterministic controller executes. Replaces the in-loop tool-policy
// guesswork. The plan is advisory DATA for the controller (validated against
// guardrails), not instructions another agent executes. See design report §4.3.
//
// The network call uses callStructured() from elmClient.mjs with PLAN_SCHEMA;
// everything here (schema, prompt, normalisation, fast-path) is offline-testable.

import { connectomeName } from './connectomeNames.mjs'
import { plannerGuidance } from './guidanceCards.mjs'
import { stripMarkdownLinks } from './markdownLinks.mjs'
import { contextPromptBlock } from './conversationContext.mjs'
import { serviceIdentityBlock } from './serviceIdentity.mjs'

// "What datasets are available?" / "list the datasets" — a request to enumerate
// VFB's datasets (plural). Deliberately requires the PLURAL so a specific
// "what's in the FAFB dataset" doesn't match.
const DATASETS_INTENT = /\b(what|which|list|show|available|all)\b[\s\S]{0,40}\bdata\s?sets\b|\bdata\s?sets\b[\s\S]{0,40}\b(available|are there|exist|do you have|does vfb|in vfb|on vfb)\b/i

// …but "datasets" is not always the SUBJECT. In "list every individual neuron
// across all datasets" it is a SCOPE, and DATASETS_INTENT matched it anyway on
// "list … datasets" — so the question about DA1 lPN neurons was answered, in
// three seconds, with the full list of VFB datasets and then a denial that VFB
// holds any DA1 lPN individuals. It holds 45 in FAFB alone.
//
// Two vetoes, either one enough. A dataset phrase governed by a preposition is a
// scope ("across all datasets", "in each dataset", "per connectome dataset"); and
// a question that also names a specific subject — a quoted name, a VFB id, a
// "neuron type" — is asking about that subject, whatever else it mentions.
//
// The preposition can also come AFTER the noun — "which datasets they're in",
// "which dataset each comes from" — which is the phrasing the NeuroFly workshop
// published for its discovery exercise (issue #39). Both forms are a scope. The
// stranded form must not catch "what datasets are in VFB", which is the
// enumeration itself, so the preposition may not be followed by VFB.
const DATASET_SCOPE_RE = /\b(?:across|within|in|from|for|per|by|throughout|between|among)\s+(?:all\s+|each\s+|every\s+|the\s+|both\s+|these\s+|those\s+|any\s+)*(?:connectome\s+|em\s+)?data\s?sets?\b|\bdata\s?sets?\s+(?:\w+['’]?\w*\s+){0,3}?(?:in|from)\b(?!\s+(?:vfb|virtual))/i
const NAMED_SUBJECT_RE = /'[^']{2,}'|"[^"]{2,}"|\bVFB_[0-9a-z]+\b|\bFBbt_\d+\b|\b(?:neuron|cell|gene|transgene|region|body|lineage)\s+types?\b/i
// A subject can also be named without quotes or an id: a symbol-like token — one
// with a capital letter after its first character, or a digit — right before
// "neuron(s)" or "cell(s)" ("DA1 lPN neurons", "Kenyon cells", "LPLC2 neurons").
// Case-sensitive on purpose: a sentence-initial "List neurons" is not a symbol.
const SYMBOL_SUBJECT_RE = /\b(?:[A-Za-z0-9'/-]*(?:[A-Za-z0-9'/-][A-Z]|\d)[A-Za-z0-9'/-]*|[A-Z][a-z]{2,})\s+(?:neurons?|cells?)\b/
const namesASubject = (q) => NAMED_SUBJECT_RE.test(q) || SYMBOL_SUBJECT_RE.test(q.replace(/^\s*\w+/, ''))
// AllDatasets run against any template returns the full dataset list; the template
// is just an anchor. JRC2018Unisex (the default adult-brain template) is fine.
export const ALL_DATASETS_TEMPLATE = 'VFB_00101567'

export const INTENTS = [
  'term_info', 'taxonomy', 'connectivity', 'region_connections', 'neuron_profile',
  'genetic_tools', 'pathway', 'comparison', 'neuron_count', 'containment',
  'documentation', 'literature', 'other'
]

// Strict json_schema (works with ELM response_format / guided_json). All
// properties required + additionalProperties:false per strict-mode rules.
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'underspecified', 'clarifying_question', 'terms_to_resolve', 'steps', 'language', 'requested_language', 'language_request_only'],
  properties: {
    intent: { type: 'string', enum: INTENTS },
    underspecified: { type: 'boolean' },
    clarifying_question: { type: 'string' },
    terms_to_resolve: { type: 'array', items: { type: 'string' } },
    language: { type: 'string' },
    requested_language: { type: 'string' },
    language_request_only: { type: 'boolean' },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'tool', 'answers'],
        properties: {
          id: { type: 'string' },
          tool: { type: 'string' },
          answers: { type: 'array', items: { type: 'string' } }
        }
      }
    }
  }
}

const PLANNER_SYSTEM = `You are the planner for a Virtual Fly Brain (VFB) assistant.
Turn the user's question into a JSON plan. Do NOT answer the question.
- intent: the single best category from the allowed list.
- underspecified: true only if you genuinely cannot proceed without a clarifying detail; then put one short clarifying_question (else empty string). If the question uses a pronoun or back-reference ("it", "they", "them", "those", "these", "that one") that clearly points to an entity named in PRIOR CONVERSATION, resolve it from there — do NOT mark underspecified or ask which entity. A broad question about a named subject is NOT underspecified: "how do I use X", "what was in the latest release", "what is X for" are answerable as asked, and VFB documentation can be read for them. Never ask which "aspect", "part" or "details" of a subject the user wants — answer broadly instead. Ask only when you cannot tell WHICH ENTITY is meant.
- terms_to_resolve: anatomy / neuron / gene names mentioned that need resolving to VFB ids (use the user's natural-language names, not ids). When the current question refers back to an entity by pronoun, put that entity's full name here (taken from the prior conversation), not the pronoun. VFB's labels are English: when the question is written in another language, write each anatomical or cell-type name here as its standard ENGLISH name (Hungarian "ellipszis test" -> "ellipsoid body"; Persian "جسم قارچی" -> "mushroom body"; German "Kenyon-Zellen des Pilzkörpers" -> "Kenyon cell"), one entity per entry, and leave symbols, gene names, driver-line names and dataset names (GAL4, fru, FlyWire, hemibrain) exactly as written. Never put a whole phrase or a category word (driver lines, split-GAL4 lines, neurons, images) into an entry: "Welche split-GAL4-Linien markieren die Kenyon-Zellen" resolves "Kenyon cell", not "Kenyon-Zellen split-GAL4".
- language: the ISO 639-1 code of the language the user WROTE this message in (en, fa, hu, de, zh, …). Text in Latin letters can still be another language — Persian or Hindi typed in the Latin alphabet is fa or hi, not en. A message in English that merely contains foreign anatomical names is en.
- requested_language: the ISO 639-1 code of a language the message asks to be ANSWERED in ("reply in Persian", "válaszolj magyarul", "auf Deutsch bitte"), else "". This can differ from language ("can you reply in persian?" is written in en and requests fa).
- language_request_only: true only when the message asks for a language and asks nothing else — no VFB question, no entity, nothing to look up. Then also set steps to [] and terms_to_resolve to [].
- steps: the minimal ordered tool calls needed. Each step has an id (s1, s2, …), one tool name from the catalogue, and "answers" — the specific sub-questions that step must satisfy. Prefer one macro tool over chaining primitives. Keep the plan as short as possible.
VFB-FIRST: for "what is / function of / where is / what is known about X" questions, use vfb_get_term_info — its Description and Relationships (e.g. capable_of, is_part_of, synaptic regions) usually answer function/anatomy/containment directly. Use specialised tools (connectivity, neurotransmitter, taxonomy, genetic tools) only for their specific purpose. Do NOT plan a literature/PubMed step: papers are a last resort the controller adds only if VFB data and the available queries cannot answer.
Output JSON only, matching the schema.`

/** Build planner messages: system + (resolved context) + (prior conversation) + question + tool catalogue. */
export function buildPlannerMessages(question, toolCatalogue = [], history = [], context = null) {
  const catalogue = (toolCatalogue || [])
    .map(t => `- ${t.name}: ${t.purpose || t.description || ''}`.trim())
    .join('\n')
  // What the conversation has already RESOLVED, as ids rather than as prose.
  // This sits above the history deliberately: the history is where the planner
  // guesses what the user meant, and this is where it does not have to. It is
  // also the half that survives the 2000-char slice below, which the ids the
  // conversation depends on previously did not.
  const resolvedBlock = contextPromptBlock(context)
  const contextBlock = resolvedBlock ? `${resolvedBlock}\n\n` : ''
  // Prior turns let the planner resolve pronouns/back-references to the entity the
  // user already named, instead of asking which entity they mean.
  const historyBlock = Array.isArray(history) && history.length
    ? `PRIOR CONVERSATION (resolve pronouns/back-references from this; do not invent facts):\n${history.map(m => `${m.role}: ${m.content}`).join('\n').slice(0, 2000)}\n\n`
    : ''
  // Intent-scoped guidance: only the cards whose matcher fires for THIS question
  // are injected, so the prompt stays short and on-point instead of carrying every
  // domain rule at once.
  const cards = plannerGuidance(question)
  const guidanceBlock = cards ? `\n\nGUIDANCE FOR THIS QUESTION:\n${cards}` : ''
  return [
    { role: 'system', content: PLANNER_SYSTEM + serviceIdentityBlock() },
    { role: 'user', content: `${contextBlock}${historyBlock}QUESTION:\n${question}\n\nTOOL CATALOGUE:\n${catalogue}${guidanceBlock}\n\nReturn the plan as JSON.` }
  ]
}

// A clarifying question that only asks WHICH ASPECT of an already-named subject
// the user wants. It is not a clarification: the planner has nothing concrete it
// is missing, so there is nothing the user could say that it could not have
// worked out itself.
//
// This is what "How do I use the Virtual Fly Brain MCP tool?" and "What was
// included in the latest Virtual Fly Brain release?" both came back with — "What
// specific aspect … do you need help with?" — and it cost more than one turn:
// underspecified also suppresses the concurrent documentation search, so the two
// questions that most obviously have a documentation answer were the two that
// never went looking for one. Asked the same way, "How do I use the 3D Viewer on
// the VFB website?" reads the docs and answers in full.
//
// Deliberately anchored and narrow. A clarification that names what is MISSING —
// "Which neuron do you mean?", "Which dataset?" — is a real question about an
// entity the planner cannot pick, and passes through untouched. That is why the
// noun list below names facets of the QUESTION and never an entity: the veto
// turns on "what kind of problem", not on "what kind of neuron".
const STALL_NOUN = '(?:aspects?|parts?|areas?|topics?|details?|information|info|problems?|issues?|data|help|support|feedback|contributions?)'

// "What specific type of problem or data are you trying to report?" — the D5
// form, and the same stall wearing a different noun. The earlier version only
// knew "kinds? of" followed by four fixed words, so it let this one through.
const ASPECT_ONLY_CLARIFICATION = new RegExp(
  '^\\s*(?:could you |can you |please )?(?:be more specific|clarify what|specify what|' +
  `(?:what|which)\\s+(?:specific\\s+|particular\\s+)?(?:(?:kinds?|sorts?|types?)\\s+of\\s+)?${STALL_NOUN})\\b`,
  'i'
)

// A question that asks how to DO something. There is always something to do for
// one of these — search the documentation — so there is never a reason to answer
// it with a question back.
//
// The intent veto above is only as good as the intent classifier, and the
// classifier is the unreliable link. "How do I connect Claude to the Virtual Fly
// Brain MCP server?" is as plainly a documentation question as any, but "Claude"
// reads as an entity name, so it was not classified as one — and the answer came
// back "What is Claude in the context of Virtual Fly Brain?", asking the user to
// define a word they had just used. The grammar of the QUESTION says what the
// intent field failed to: this is a how-to, and a how-to has a documentation
// search waiting for it whether or not anything was named correctly.
//
// Erring here is cheap in the same way the fast-path vetoes are. Worst case a
// genuinely vague how-to gets a general answer instead of a question back, which
// is still a turn the reader can use; and if the docs cover nothing, the answer
// is allowed to say so.
const HOW_TO_QUESTION = new RegExp(
  '^\\s*(?:how\\s+(?:do|can|could|would|should)\\s+(?:i|we|you|one)\\b' +
  '|how\\s+to\\b' +
  '|what(?:\'s|\\s+is|\\s+are)\\s+the\\s+(?:best\\s+)?(?:way|ways|steps?)\\s+to\\b)',
  'i'
)

// The SERVICE, not an entity in it. VFB's ontology holds fly anatomy; it does not
// hold "Virtual Fly Brain", and asking it to is not a lookup that can succeed.
//
// It was being asked anyway. "What was included in the latest Virtual Fly Brain
// release?" put "Virtual Fly Brain" in terms_to_resolve, VFB's search returned
// VFB_SYMBOL, term-info on that answered nothing, and the answer became "VFB does
// not currently hold data on the latest Virtual Fly Brain release". "How do I use
// the Virtual Fly Brain Model Context Protocol (MCP) tool?" fared worse: nothing
// matched, so the UNMATCHED NAMES block fired and the whole answer became a
// request to clarify which VFB term "Virtual Fly Brain MCP" meant. Neither is a
// naming failure. Both are questions about the software, with a documentation
// answer, and dropping the name lets them reach it.
//
// Matched only when the name IS the product, alone or qualified by a software
// noun — "Virtual Fly Brain" and "VFB MCP" are dropped, "mushroom body" and any
// VFB_/FBbt_ id are not (an id has no word boundary before its underscore).
const SERVICE_NOUN = /\b(?:web ?site|site|portal|platform|database|db|server|api|mcp|model context protocol|connect|tool|tools|viewer|browser|interface|app|application|software|service|releases?|versions?|docs?|documentation|project|consortium|team|home ?page)\b/i
const SERVICE_NAME = /^\s*(?:the\s+)?(?:vfb|virtual\s*fly\s*brain)\b[\s\-–—:,]*(.*?)\s*$/i

/** Is this "term" the VFB service itself rather than something VFB holds? */
export function isServiceName(name = '') {
  const m = SERVICE_NAME.exec(String(name))
  if (!m) return false
  const rest = m[1].replace(/[()]/g, ' ').trim()
  return !rest || SERVICE_NOUN.test(rest)
}

// The OTHER end of the connection. "How do I connect Claude to the VFB MCP
// server?" names two pieces of software; VFB holds neither, and the MCP guide is
// largely a list of these clients, so the whole class recurs.
//
// Looking one up is not merely useless, it is actively wrong, and silently so.
// VFB's search for "Claude" returns a FAFB neuron: its matched synonym is
// "LHPV5d3#1 5807250 Jean-Claude ARJ", the tracer's own name recorded in the
// annotation. The token is real, so no lexical guard in the resolver can reject
// it — pickBestTermId's last-resort rule asks only that the hit share a
// distinctive word with the query, and a person's given name is as distinctive
// as words get. The answer then carried a link and a thumbnail for a lateral
// horn neuron, and one run went on to compute its connectivity.
//
// Nothing in the search result says which "Claude" was meant. The question does,
// and this is where the question is still in view. Anchored whole-string: these
// are names the planner extracted as terms, so "cursor" here is the editor, not
// a word inside a sentence about something else.
const LLM_CLIENT_NAME = new RegExp(
  '^\\s*(?:the\\s+)?(?:anthropic\\s+|openai\\s+|google\\s+|github\\s+)?(?:' +
  'claude(?:\\s+(?:desktop|code|ai))?|chat\\s?gpt|openai|gpt-?[0-9.]*|' +
  'gemini(?:\\s+cli)?|copilot|cursor|windsurf|cline|goose|' +
  'vs\\s?code|visual\\s+studio\\s+code|lm\\s?studio|ollama|librechat|msty|' +
  'llm|large\\s+language\\s+model|ai\\s+assistant' +
  ')\\s*$',
  'i'
)

/** Is this "term" the LLM client at the other end, rather than something VFB holds? */
export function isLlmClientName(name = '') {
  return LLM_CLIENT_NAME.test(String(name))
}

// The KIND of reagent, not one of them. VFB's search answers "split-GAL4 lines"
// with whatever carries the words: a dataset of lobula columnar lines, or, for
// "split-GAL4 driver", a publication. None of them is what was asked about.
// Every word must be one of these, so "OK107-GAL4" and "elav-GAL4" are names.
const REAGENT_WORD = /^(?:the|a|split|gal4|gal80|lexa|qf|qf2|driver|drivers|line|lines|fly|stock|stocks|strain|strains|transgene|transgenes|transgenic|genetic|tool|tools|reagent|reagents|linien?|treiberlinien?|lignées?|lignes?|líneas?|linee|linhas?|lijn|lijnen|vonal|vonalak|linje|linjer)$/i

/** Is this "term" a kind of genetic reagent rather than a named one? */
export function isReagentKind(name = '') {
  const words = String(name).trim().split(/[\s\-–]+/).filter(Boolean)
  return words.length > 0 && words.every(w => REAGENT_WORD.test(w))
}

/**
 * Coerce a raw planner output into a safe, normalised plan.
 *
 * `underspecified` is vetoed when the clarifying question is a stalling one (see
 * above): the plan proceeds with whatever steps it has, and an empty plan reaches
 * the controller's documentation/literature escalation instead of dead-ending on
 * a question back to the user.
 *
 * `question` is optional because eight call sites in the tests pass a raw plan
 * and nothing else; the only veto that reads it is the how-to one, which simply
 * does not fire without it.
 */
export function normalizePlan(raw = {}, question = '') {
  const intent = INTENTS.includes(raw.intent) ? raw.intent : 'other'
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map((s, i) => ({
    id: (s && s.id) ? String(s.id) : `s${i + 1}`,
    tool: (s && s.tool) ? String(s.tool) : '',
    answers: Array.isArray(s?.answers) ? s.answers.map(String).filter(Boolean) : []
  })).filter(s => s.tool)
  // de-duplicate step ids
  const seen = new Set()
  steps.forEach((s, i) => { if (seen.has(s.id)) s.id = `s${i + 1}`; seen.add(s.id) })
  const asked = String(raw.clarifying_question || '').trim()
  // An "underspecified" with no question to ask is not a clarification either —
  // the controller needs BOTH to clarify, so leaving the flag set would only
  // suppress the doc search and then fall through anyway.
  // A question about VFB itself is never clarified. There is always something
  // to do — search the documentation — and if nothing covers it the answer can
  // say so, which is a better turn than a question back. Clarifying also
  // suppresses the concurrent documentation search, so the cost of a wrong
  // clarify here is two turns, not one.
  //
  // Every clarify observed on a documentation question was a stall, and they
  // kept arriving in new grammar: "What specific aspect …?", then "What
  // specific type of problem or data …?", then "Are you looking to report a
  // problem or contribute new data?" — the last one offering a choice between
  // the two halves of a question that had already asked for both. Chasing the
  // phrasing is a losing game; the intent is the reliable signal.
  //
  // The same argument, made against the question rather than the intent, because
  // the intent classifier is what missed "How do I connect Claude to the VFB MCP
  // server?" — see HOW_TO_QUESTION above.
  const underspecified = Boolean(raw.underspecified) && Boolean(asked) &&
    intent !== 'documentation' &&
    !HOW_TO_QUESTION.test(String(question || '')) &&
    !ASPECT_ONLY_CLARIFICATION.test(asked)
  // The language fields are read by lib/language.mjs (decideTurnLanguage). They
  // are normalised there, not here: this keeps the planner's raw reading so a
  // wrong code and a name-instead-of-code are both recoverable. A bare language
  // request is only honoured when the plan really is bare — a planner that
  // flags it while also planning a lookup has misread the message, and the
  // lookup is the safer half to keep.
  const language = typeof raw.language === 'string' ? raw.language.trim() : ''
  const requestedLanguage = typeof raw.requested_language === 'string' ? raw.requested_language.trim() : ''
  const terms = (Array.isArray(raw.terms_to_resolve) ? raw.terms_to_resolve.map(String) : [])
    .filter(Boolean).filter(n => !isServiceName(n) && !isLlmClientName(n) && !isReagentKind(n))
  const languageRequestOnly = Boolean(raw.language_request_only) && Boolean(requestedLanguage) &&
    steps.length === 0 && terms.length === 0
  return {
    intent,
    // A bare language request is not underspecified: it is answered by
    // re-rendering the previous turn, never by asking what the user meant.
    underspecified: languageRequestOnly ? false : underspecified,
    clarifying_question: (underspecified && !languageRequestOnly) ? asked : '',
    terms_to_resolve: terms,
    steps,
    language,
    requested_language: requestedLanguage,
    language_request_only: languageRequestOnly
  }
}

// The two cue lists that hold the fast path back. Both are written with their
// inflections spelled out, because bare stems inside \b(...)\b do not have any:
// \binput\b does not match "inputs", so "What are the main inputs to MBON-a1?"
// reached the fast path, had its whole phrase handed to search_terms as if it
// were a term name, matched nothing, and answered that the name could not be
// matched to a VFB term. Routed to the planner it answers properly, naming
// MBON-a1's strongest presynaptic partners.
//
// \bmorpholog\b was worse: there is no word boundary between "g" and "y", so
// that alternative could never match anything at all.
//
// Erring towards the veto is cheap. A vetoed question goes to the planner, which
// is strictly more capable than this path — the cost is one model call. A missed
// veto is a confidently wrong answer.
// "partners" was missing, and with it the whole synaptic vocabulary that does
// not contain the string "connect". "What are the main synaptic partners of
// Kenyon cells?" therefore matched the generic `^what (is|are) X` fast path,
// resolved "main synaptic partners of Kenyon cells" as if it were a term name,
// ran one term-info lookup, found no VFB connectivity and answered out of the
// literature: "…are projection neuron boutons." Correct, and not from VFB, for a
// term whose digest advertises the connectivity queries that answer it properly.
// The veto is the cheap side of this trade — see the note above.
/**
 * Vote key for planner self-consistency.
 *
 * A whole-plan key scores two plans that reach the same intent through the same
 * tools as a disagreement whenever they phrase `answers[]` differently, so vote
 * on the DECISION and let the wording vary.
 *
 * Tools count as a set. The harness resolves the terms first and runs whatever
 * the plan names, so the same tools listed in another order, or one of them
 * listed twice, is the same decision. In 96 plans drawn for 16 battery
 * questions, order alone split one question's six votes four ways.
 */
export function planVoteKey(raw = {}) {
  const p = normalizePlan(raw, '')
  return JSON.stringify({
    intent: p.intent,
    clarify: Boolean(p.underspecified && p.clarifying_question),
    tools: [...new Set((p.steps || []).map(s => s.tool))].sort()
  })
}

/**
 * Vote the planner, and decide as soon as enough votes agree.
 *
 * Votes are drawn at once and counted as they arrive; the first decision to
 * reach `policy.quorum` wins and the calls still running are cancelled. When
 * the votes in hand disagree, more are drawn straight away, up to
 * `policy.extraVotes`, without waiting for a slow one to finish.
 *
 * It used to wait for every vote and then, if they disagreed, buy a second
 * round and wait for all of that. A planner call usually takes 10 to 30
 * seconds, but about one in twenty takes 70 to 290, so the more votes were
 * cast the longer everyone waited, and planning was 72% of the time a reader
 * spent waiting. Replayed over 96 real plans this rule takes 24 s on average
 * against 41 to 49, and lands on the usual decision 83% of the time against 84
 * to 85%.
 *
 * Two clocks. After `settleMs` the best plan in hand is used even without a
 * quorum: disagreement is a reason to ask again, not to wait on one slow call.
 * `phaseBudgetMs` is what each call may spend, and bounds the phase when no
 * plan has arrived at all.
 *
 * PURE and fully injected, so the policy is unit-testable offline:
 * @param {object}   o
 * @param {number}   o.votes          votes drawn at the start
 * @param {function} o.sample         async ({signal, budgetMs}) => plan | null
 * @param {function} o.vote           (values, keyFn) => {value,count,total,agreement}
 * @param {function} [o.voteKeyFn]    decision key, defaults to planVoteKey
 * @param {object}   o.policy         {quorum, extraVotes, settleMs, phaseBudgetMs, minRoundMs}
 * @param {function} [o.accept]       (pool) => plan | null, a reading taken without a vote
 * @param {function} [o.onContested]  called once, when the first extra vote is drawn
 * @param {function} [o.now=Date.now] injectable clock, so the budget is testable
 * @returns {Promise<{ok, value, agreement, votes, drawn, escalated, budgetExhausted, rounds}>}
 */
export function votePlanUntilAgreed(o = {}) {
  const voteKeyFn = o.voteKeyFn || planVoteKey
  const policy = o.policy || {}
  const num = (v, d) => (Number.isFinite(v) ? v : d)
  const first = Math.max(1, o.votes || 1)
  const quorum = Math.max(1, Math.min(first, num(policy.quorum, 2)))
  const limit = first + Math.max(0, num(policy.extraVotes, 0))
  const settleMs = num(policy.settleMs, 0)
  const phaseBudgetMs = num(policy.phaseBudgetMs, 0) > 0 ? policy.phaseBudgetMs : Infinity
  const minRoundMs = num(policy.minRoundMs, 20000)
  const now = typeof o.now === 'function' ? o.now : Date.now
  const startedAt = now()
  const remainingMs = () => phaseBudgetMs - (now() - startedAt)

  return new Promise((resolve) => {
    const ctrl = new AbortController()
    const pool = []
    let drawn = 0
    let running = 0
    let settled = false
    let late = false
    let budgetExhausted = false
    let timer = null

    const finish = (extra = {}) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      ctrl.abort()
      const escalated = drawn > first
      if (!pool.length) {
        resolve({ ok: false, error: 'planner produced no valid plans', drawn, escalated, budgetExhausted, rounds: [] })
        return
      }
      const tally = o.vote(pool, voteKeyFn)
      const out = { value: tally.value, agreement: tally.agreement ?? null, ...extra }
      resolve({
        ok: true,
        ...out,
        votes: pool.length,
        drawn,
        escalated,
        budgetExhausted,
        rounds: [{ agreement: out.agreement, votes: pool.length, drawn, escalated }]
      })
    }

    const draw = () => {
      const nth = ++drawn
      running += 1
      Promise.resolve()
        .then(() => o.sample({
          signal: ctrl.signal,
          budgetMs: remainingMs(),
          // Beyond the votes that can settle it, and none has yet disagreed.
          spare: () => nth > quorum && pool.length < quorum
        }))
        .catch(() => null)
        .then(plan => {
          running -= 1
          if (settled) return
          if (plan) pool.push(plan)
          decide()
        })
    }

    const decide = () => {
      if (pool.length) {
        // "Can you reply in Persian?" names nothing to look up, so there is no
        // plan to disagree over. See acceptBareLanguageRequest. One vote is not
        // enough to say so: a vote that found an entity must be able to object.
        if (typeof o.accept === 'function' && (pool.length >= quorum || !running)) {
          const accepted = o.accept(pool)
          if (accepted) return finish({ value: accepted, agreement: 1 })
        }
        if (o.vote(pool, voteKeyFn).count >= quorum || late) return finish()
        // Contested: keep two calls in flight, one slow one must not hold it up.
        while (pool.length >= quorum && running < 2 && drawn < limit) {
          if (remainingMs() < minRoundMs) { budgetExhausted = true; break }
          if (drawn === first && typeof o.onContested === 'function') {
            try { o.onContested() } catch { /* status is best-effort */ }
          }
          draw()
        }
      }
      if (!running) finish()
    }

    if (settleMs > 0) {
      timer = setTimeout(() => { late = true; if (pool.length) finish() }, settleMs)
    }
    for (let i = 0; i < first; i++) draw()
  })
}

/**
 * The one reading a planner round may settle without a vote: the message is a
 * bare request for a language. Accepted when at least one vote read it that
 * way AND no vote found anything to resolve — a vote that extracted an entity
 * is evidence the message asked something, and then the votes are counted as
 * usual. Returns the accepted raw plan, or null.
 */
export function acceptBareLanguageRequest(pool = []) {
  const plans = (Array.isArray(pool) ? pool : []).map(raw => normalizePlan(raw, ''))
  if (!plans.length) return null
  if (plans.some(p => (p.terms_to_resolve || []).length > 0)) return null
  const i = plans.findIndex(p => p.language_request_only)
  return i === -1 ? null : pool[i]
}

const MULTI_STEP_CUE = /\b(?:connect(?:s|ed|ing|ions?|ivity)?|partners?|synap(?:se|ses|tic)|pre-?synaptic|post-?synaptic|afferents?|efferents?|innervat\w*|projects?\s+to|circuits?|upstream|downstream|between|compar(?:e|es|ed|ing|isons?)|pathways?|trac(?:e|es|ed|ing)|reciprocal|converg(?:e|es|ent|ence)|vs\.?|versus|and the|both)\b/i
const SPECIFIC_ROLE_CUE = /\b(?:functions?|roles?|mechanisms?|evidence|(?:neuro)?transmitters?|express(?:es|ed|ing|ion)?|drivers?|gal4|splits?|stocks?|publications?|papers?|how many|counts?|inputs?|outputs?|similar(?:ity|ities)?|morpholog(?:y|ies|ical))\b/i

/**
 * Cheap deterministic fast-path: a single-term factual lookup doesn't need a
 * full planner call. Returns a minimal plan, or null if the planner should run.
 * Conservative — only fires on clearly simple single-subject questions.
 */
/**
 * The plan for a question the user did not type but CLICKED.
 *
 * A follow-on chip is not a guess about what VFB might hold — it was generated
 * from a specific term's own query catalogue, and it carries the id and the
 * query_type that produced it. Re-planning that from the chip's English sentence
 * throws away a certainty and replaces it with a lexical search: exactly the
 * round trip that answered "Which neurons receive output from the medulla?" with
 * "the term 'medulla' was not matched to a specific VFB entity in this session".
 *
 * So a validated focus becomes the plan directly. The id is put through
 * terms_to_resolve as well as into the step args, because the term-info fetch is
 * what rebuilds the digest — which is what gives THIS turn's answer its links,
 * its sources, and its next set of chips. resolveTerms' existing embedded-id
 * short-circuit recognises a bare id and skips the search, so this costs one
 * lookup and no guessing.
 *
 * Returns null unless both halves are present and well-formed; a malformed focus
 * falls through to the ordinary planner rather than failing the turn, because
 * this arrives from the client and the client can be wrong.
 */
export function detectFocusPlan(question = '', focus = null) {
  const id = typeof focus?.id === 'string' ? focus.id.trim() : ''
  const queryType = typeof focus?.query_type === 'string' ? focus.query_type.trim() : ''
  if (!/^(?:FBbt|FBgn|FBal|FBti|FBtp|FBco|FBlc|FBrf|VFBexp|VFB)_[0-9a-zA-Z]+$/.test(id)) return null
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(queryType)) return null
  const q = String(question || '').trim()
  return {
    intent: 'other',
    underspecified: false,
    clarifying_question: '',
    terms_to_resolve: [id],
    // `via_chip` marks this as CLIENT-AUTHORED. The two regexes above check only
    // that the id and the query type are the right shape; whether this term
    // actually offers that query is checked after resolution, against VFB's own
    // catalogue, in reconcileStepsWithOfferedQueries. It cannot be checked here:
    // the carried context is truncated, so absence from it is not evidence.
    steps: [{ id: 's1', tool: 'vfb_run_query', answers: [q], args: { id, query_type: queryType }, via_chip: true }]
  }
}

// The whole question, so "How many neurons in FANC are cholinergic?" still gets a plan.
const CONNECTOME_COUNT_RE = /^how\s+many\s+(?:neurons?|glia|glial\s+cells|cells|images)\s+(?:(?:are|is)\s+(?:there\s+)?|(?:does|do)\s+(?:vfb|virtual\s+fly\s+brain|you)\s+(?:have|hold)\s+)?(?:in|from|for|of)\s+(.+?)\s*[?.!]*$/i

export function detectFastPath(question = '') {
  const q = String(question).trim()
  if (!q) return null
  // "What datasets are available?" — list ALL VFB datasets deterministically
  // instead of letting the weak planner abstain (and the empty-VFB literature
  // fallback pull an irrelevant paper). Special case: the AllDatasets query run
  // against ANY template returns the complete dataset list (the template is
  // irrelevant — it just anchors the query), so we hard-wire JRC2018Unisex.
  // The step's result is real VFB evidence, so the literature fallback won't fire.
  if (DATASETS_INTENT.test(q) && !DATASET_SCOPE_RE.test(q) && !namesASubject(q)) {
    return {
      intent: 'other', underspecified: false, clarifying_question: '', terms_to_resolve: [],
      steps: [{ id: 's1', tool: 'vfb_run_query', answers: [q], args: { id: ALL_DATASETS_TEMPLATE, query_type: 'AllDatasets' } }]
    }
  }
  // "How many neurons are in FANC?" The dataset's record answers it whole, and a
  // plan can only do worse: with the gateway refusing calls, the one plan to come
  // back listed the datasets and the answer said VFB gives no number.
  const counted = q.match(CONNECTOME_COUNT_RE)
  const dataset = counted ? connectomeName(counted[1]) : ''
  if (dataset) {
    return {
      intent: 'term_info', underspecified: false, clarifying_question: '', terms_to_resolve: [dataset],
      steps: [{ id: 's1', tool: 'vfb_get_term_info', answers: [q], args: { id: `$term:${dataset}` } }]
    }
  }
  // Multi-step / comparative / connectivity cues → not a fast path.
  if (MULTI_STEP_CUE.test(q)) return null
  // Function/evidence or tool-specific cues need a specific role, not the generic lookup.
  if (SPECIFIC_ROLE_CUE.test(q)) return null
  // "What (larger brain region) is the medulla part of?" The subject sits in the
  // middle, and the term's own record says what it is part of.
  const whole = q.match(/^(?:what|which)\b.*?\bis\s+(?:the\s+|an?\s+)?(.+?)\s+(?:a\s+)?part\s+of\s*\??$/i)
  if (whole && !/^(it|they|them|this|that|these|those)$/i.test(whole[1]) && !/\b(?:and|or)\b/i.test(whole[1])) {
    return {
      intent: 'term_info', underspecified: false, clarifying_question: '', terms_to_resolve: [whole[1].trim()],
      steps: [{ id: 's1', tool: 'vfb_get_term_info', answers: [q] }]
    }
  }
  // Simple "what is / what are X" single-subject lookups. Resolve the subject and
  // mine vfb_get_term_info (Description + Relationships) — far richer than a thin
  // search_terms list, which rarely contains the actual answer.
  const m = q.match(/^what (?:is|are)\s+(?:the\s+)?(.+?)\??$/i)
  const subject = m ? cleanSubject(m[1]) : ''
  // A bare pronoun/back-reference ("what are they?") names no entity on its own —
  // it must reach the history-aware planner, not fast-path "they" into a search.
  if (/^(it|they|them|those|these|that|this|one|ones)$/i.test(subject)) return null
  if (subject && q.length < 120) {
    return {
      intent: 'term_info',
      underspecified: false,
      clarifying_question: '',
      terms_to_resolve: [subject],
      steps: [{ id: 's1', tool: 'vfb_get_term_info', answers: [q], args: { id: `$term:${subject}` } }]
    }
  }
  // "which / where is X" still benefit from a resolved lookup but are less regular;
  // fall through to the planner for those.
  return null
}

/** Trim a captured subject phrase to a clean term name for resolution. */
function cleanSubject(s = '') {
  return stripMarkdownLinks(s)
    // "(major) subdivisions/parts/components of (the) X" -> "X" (resolve the entity,
    // not the descriptor — "major subdivisions of the mushroom body" -> "mushroom body").
    // "anatomical" is in the adjective list because lib/followOns.mjs' own PartsOf
    // template reads "What are the anatomical parts of the {term}?" — leaving it
    // out meant our own chip, typed rather than clicked, went to VFB as the term
    // "anatomical parts of the medulla".
    .replace(/^\s*(?:the\s+)?(?:major|minor|main|principal|key|anatomical|gross|internal|external)?\s*(?:subdivisions?|sub-?parts?|parts?|components?|sub-?components?|substructures?|structures?|divisions?|sections?|segments?|subregions?)\s+of\s+(?:the\s+)?/i, '')
    // drop species/common-name qualifiers (the WORD only — keep the entity after it).
    .replace(/\b(?:drosophila|melanogaster|fruit\s*fly|fruitfly|flies|fly)\b/ig, '')
    // drop a trailing scope qualifier like "in the adult brain / CNS".
    .replace(/\bin\s+(?:the\s+)?(?:adult|larval|embryonic)?\s*(?:brain|cns|nervous system)\b.*$/i, '')
    // A leading indefinite article is grammar, not part of the name: "What is a
    // Kenyon cell?" asks about the Kenyon cell, and searching VFB for "a Kenyon
    // cell" costs the exact-label match — the term then has to be recovered by
    // the weakest stage of the ladder, on a shared distinctive token. The
    // capture in detectFastPath already drops a leading "the"; this is the other
    // half of it. Deliberately case-SENSITIVE and lowercase-only: "AN" is the
    // abbreviation for ascending neuron ("What are AN neurons?"), and a
    // case-insensitive strip would send that question to VFB as "neurons".
    .replace(/^(?:an?)\s+/, '')
    .replace(/[?.!,;:]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
