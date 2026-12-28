// A lookup that failed is not a finding.
//
// The compound tools (vfb_find_similar_neurons and its like) each make several
// VFB lookups, and tolerate one of them failing. Tolerating them all failing
// gave "VFB holds no registered ... neuron" when VFB had not replied. Every
// lookup goes through one function in the route, which writes its failures
// here, so a tool that comes back with nothing after a failure is reported as
// not having looked, whatever the tool itself made of it.

/** A client that keeps a list of the lookups that failed on it. */
export function withFailureList(client, failures) {
  return new Proxy(client, {
    get(target, key) {
      if (key === FAILURES) return failures
      const value = target[key]
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

const FAILURES = Symbol('vfbLookupFailures')

/** Note a failed lookup on a client that keeps a list; otherwise nothing. */
export function noteFailure(client, name, args = {}) {
  const list = client?.[FAILURES]
  if (Array.isArray(list)) list.push({ lookup: args.query_type || name, ...(args.id ? { id: args.id } : {}) })
}

// Lists that say what was asked or tried, not what was found.
const NOT_FINDINGS = /^(?:seed_|candidate|warning|requested|lookup|missing|datasets?_|excluded|constructs|instruction|errors?$)/i

/** Every list that would hold findings is there and empty. */
export function foundNothing(payload) {
  const lists = Object.entries(payload || {}).filter(([k, v]) => Array.isArray(v) && !NOT_FINDINGS.test(k))
  return lists.length > 0 && lists.every(([, v]) => v.length === 0)
}

/**
 * A tool's result, given which of its lookups failed. Nothing found and
 * something failed: the result becomes an error. Something found: it stands,
 * and says that it may be incomplete.
 */
export function withLookupFailures(out, failures = [], tool = '') {
  if (!failures.length) return out
  let payload
  try { payload = typeof out === 'string' ? JSON.parse(out) : out } catch { return out }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return out
  const names = [...new Set(failures.map(f => f.lookup))].join(', ')
  const result = payload.error || foundNothing(payload)
    ? { error: `VFB did not complete a lookup this needed (${names}).`, tool: payload.tool || tool, recoverable: true, lookup_failed: true, ...(payload.resolved ? { resolved: payload.resolved } : {}) }
    : { ...payload, incomplete: `Some VFB lookups did not complete (${names}), so this may not be everything VFB holds.` }
  return typeof out === 'string' ? JSON.stringify(result) : result
}

/** The name a tool said it could not match, or ''. */
export function unmatchedNameIn(payload) {
  return payload && typeof payload === 'object' && !payload.lookup_failed
    ? (/^could not resolve "([^"]+)"/i.exec(String(payload.error || '')) || [])[1] || ''
    : ''
}
