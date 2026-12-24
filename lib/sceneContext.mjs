// What the viewer has on screen, used to answer questions that point at it.
//
// The viewer's chat tab posts the scene with every question: which template is
// open, what is loaded, what is selected, and the focus term. Until now the
// server used it only to order images by template, so
//
//   "What is the neuron I have selected?"   + selected: [VFB_jrchjtk6]
//     -> "The phrase 'neuron I have selected' could not be matched to a VFB term."
//
// The question was never ambiguous to the person asking: they were looking at
// the answer. This module turns a question that points at the scene into one
// that names its subject, by REPLACING the pointing phrase with the ids the
// scene supplies: "What is the neuron I have selected?" becomes "What is
// VFB_jrmc37gy?". That is a question a user could have typed, so it takes the
// ordinary direct-id path, keeps its shape for every check that reads the
// question (definitional, connectivity, list...), and no model is asked to guess
// what "this" means. A phrase is replaced or the question is left alone; text
// is never appended, because the question is also used as a search query.
//
// ## The scene is UNTRUSTED INPUT
//
// It is a client-posted object, exactly like the echoed conversation context.
// `sanitizeScene` is the only door in: ids must match VFB's id grammar, arrays
// are capped, everything else is dropped. A forged scene can therefore only make
// a question be about a real-looking VFB id the user did not load — the same
// thing they could do by typing the id.
//
// ## When it applies, and when it deliberately does not
//
// Only when the wording points at the scene AND the scene has something there.
// It never applies when the question already carries an id, and a bare "this
// neuron" defers to the conversation when earlier turns established terms:
// mid-conversation, "this neuron" far more often means the one just discussed
// than whatever happens to be selected. Saying "selected" or "in my scene" is
// explicit and always wins.

const VFB_ID_RE = /^(?:FBbt|FBgn|FBal|FBti|FBtp|FBco|FBlc|FBrf|VFBexp|VFB)_[0-9a-zA-Z]+$/
const EXPLICIT_ID_RE = /(?<!\w)(?:FBbt|FBgn|FBal|FBti|FBtp|FBco|FBlc|FBrf|VFBexp|VFB)_[0-9a-zA-Z]+/

export const MAX_SCENE_LOADED = 60
export const MAX_SCENE_SELECTED = 20
// How many scene items one question may be rewritten to be about. One, for now:
// measured against the live pipeline, "What are A, B and C?" is answered for A
// alone, and "the scene contains A" when three things are loaded is worse than
// not answering from the scene at all. A question that points at several items
// is therefore left as typed until the direct-id path handles several ids.
export const MAX_SCENE_SUBJECTS = 1

const cleanIds = (value, max) => {
  const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : [])
  const out = []
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (id && VFB_ID_RE.test(id) && !out.includes(id)) out.push(id)
    if (out.length >= max) break
  }
  return out
}

/**
 * Validate a client-posted scene. Accepts the viewer's v2 shape
 * ({ template, id, selected[], loaded[] }) and the older { id, i } pair.
 * Always returns an object; unknown or malformed fields are dropped.
 */
export function sanitizeScene (raw) {
  const scene = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const fromI = cleanIds(scene.i, MAX_SCENE_LOADED)
  const loaded = cleanIds(scene.loaded, MAX_SCENE_LOADED)
  const all = loaded.length > 0 ? loaded : fromI
  const template = typeof scene.template === 'string' && VFB_ID_RE.test(scene.template) ? scene.template : undefined
  const focus = typeof scene.id === 'string' && VFB_ID_RE.test(scene.id) ? scene.id : undefined
  // A selection can only be of something that is loaded.
  const selected = cleanIds(scene.selected, MAX_SCENE_SELECTED).filter(id => all.includes(id) && id !== template)
  return {
    template,
    focus,
    selected,
    loaded: all,
    items: all.filter(id => id !== template)
  }
}

const NOUN = '(?:neuron|cell type|cell|term|image|region|neuropil|structure|expression pattern|pattern|line|driver|clone|tract|item|thing|one)'
const NOUNS = '(?:neurons|cell types|cells|terms|images|regions|neuropils|structures|expression patterns|patterns|lines|drivers|clones|tracts|items|things|ones)'
const ANY_NOUN = `(?:${NOUNS}|${NOUN})`
const I_PICKED = "i(?:'ve| have)? (?:just |currently )?(?:selected|clicked(?: on)?|picked|highlighted)"
const SCENE_PLACE = '(?:my|the|this) (?:scene|view|viewer|canvas|3d view(?:er)?)'

const re = source => new RegExp(`(?<!\\w)${source}(?!\\w)`, 'i')

// Phrases that say "selected". Explicit, so they always win.
const SELECTION_PHRASES = [
  re(`(?:the |my )?${ANY_NOUN} (?:that |which )?${I_PICKED}`),
  re(`what(?:ever)? ${I_PICKED}`),
  re(`(?:the |my )?(?:currently )?(?:selected|highlighted) ${ANY_NOUN}`),
  re('(?:the |my )(?:current )?selection')
]

// The whole question is "what is on screen".
const WHOLE_SCENE_QUESTIONS = [
  re(`what(?:'s| is| do i have| have i(?: got)?) (?:currently |now )?(?:in|on) ${SCENE_PLACE}`),
  re("what(?:'s| is| do i have| have i(?: got)?) (?:currently |now )?(?:loaded|open|showing|displayed|on screen)"),
  re("what (?:have i|i(?:'ve| have)) (?:loaded|opened|added)"),
  re('what am i looking at')
]

// A phrase inside a longer question that means "everything loaded".
const WHOLE_SCENE_PHRASES = [
  re(`(?:all (?:of )?)?(?:the )?${NOUNS} (?:that are |which are )?(?:in|on) ${SCENE_PLACE}`),
  re(`(?:everything|all) (?:that is |that's )?(?:in|on) ${SCENE_PLACE}`),
  re(`(?:everything|all|what) i(?:'ve| have) (?:loaded|opened|added)`),
  re(`(?:the|all the|all of the) (?:loaded|open|displayed) ${NOUNS}`)
]

const PLURAL_DEICTIC = re(`(?:these|those|all (?:of )?(?:these|those)) ${NOUNS}`)
const DEICTIC = re(`(?:this|that|the current|the loaded|the open|the displayed) ${NOUN}`)

const firstMatch = (text, patterns) => {
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match) return match
  }
  return null
}

const joinIds = ids => (ids.length <= 1
  ? ids.join('')
  : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`)

/**
 * What a question points at in the scene, or null if it does not point at it.
 *
 * @param {string} question
 * @param {object} scene              a SANITIZED scene (sanitizeScene)
 * @param {{hasPriorTerms?: boolean}} opts  whether earlier turns established terms
 * @returns {null | {kind, ids, total, start, end, whole}} where [start, end) is
 *   the pointing phrase in the question, and `whole` marks a question that is
 *   nothing but "what is on screen".
 */
export function sceneReference (question, scene, { hasPriorTerms = false } = {}) {
  const text = String(question || '').trim()
  if (!text || !scene || !Array.isArray(scene.items)) return null
  if (EXPLICIT_ID_RE.test(text)) return null

  const pick = (kind, ids, match, whole = false) => (ids.length > 0 && ids.length <= MAX_SCENE_SUBJECTS && match
    ? { kind, ids: ids.slice(), total: ids.length, start: match.index, end: match.index + match[0].length, whole }
    : null)

  const selection = firstMatch(text, SELECTION_PHRASES)
  if (selection) {
    // Explicit, so it is honoured or it is nothing: never silently answer about
    // the focus term when the user said "selected" and nothing is.
    return pick('selected', scene.selected, selection)
  }
  const wholeQuestion = firstMatch(text, WHOLE_SCENE_QUESTIONS)
  if (wholeQuestion) return pick('scene', scene.items, wholeQuestion, true)
  const wholePhrase = firstMatch(text, WHOLE_SCENE_PHRASES)
  if (wholePhrase) return pick('scene', scene.items, wholePhrase)

  if (hasPriorTerms) return null
  const plural = PLURAL_DEICTIC.exec(text)
  if (plural) {
    return scene.selected.length > 1 ? pick('selected', scene.selected, plural) : pick('scene', scene.items, plural)
  }
  const single = DEICTIC.exec(text)
  if (single) {
    if (scene.selected.length === 1) return pick('selected', scene.selected, single)
    if (scene.focus && scene.focus !== scene.template) return pick('focus', [scene.focus], single)
    return scene.items.length === 1 ? pick('scene', scene.items, single) : null
  }
  return null
}

/**
 * The question as the harness should see it: the pointing phrase replaced by
 * the scene's ids.
 *
 * @returns {{question: string, reference: object|null, status: string|null, scene: object}}
 */
export function groundQuestionInScene (question, rawScene, opts = {}) {
  const scene = sanitizeScene(rawScene)
  const text = String(question || '').trim()
  const reference = sceneReference(text, scene, opts)
  if (!reference) return { question, reference: null, status: null, scene }
  const ids = joinIds(reference.ids)
  const rewritten = reference.whole
    ? `What ${reference.ids.length === 1 ? 'is' : 'are'} ${ids}?`
    : `${text.slice(0, reference.start)}${ids}${text.slice(reference.end)}`
  const status = reference.kind === 'selected'
    ? 'Looking at your selection'
    : reference.kind === 'focus' ? 'Looking at the term in focus' : 'Looking at your scene'
  return { question: rewritten, reference, status, scene }
}
