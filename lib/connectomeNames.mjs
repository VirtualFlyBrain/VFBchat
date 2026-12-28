// The connectomes VFB holds, by the names people use for them.
// Shared by the planner (which questions need no plan) and the resolver.

// The connectomes people call by name, as VFB's dataset list writes them. The
// optic lobe one is absent on purpose: "optic lobe" is a brain region first.
const CONNECTOME_NAMES = [
  [/^fly\s?wire$/i, 'FlyWire'],
  [/^(?:jrc[\s_-]*)?(?:flyem[\s_-]*)?hemi\s?brain$/i, 'Hemibrain'],
  [/^banc$/i, 'BANC'],
  [/^fanc$/i, 'FANC'],
  [/^manc$/i, 'MANC'],
  [/^male[\s_-]?cns$/i, 'Male CNS']
]
const CONNECTOME_NOUN_RE = /\s+(?:em|connectomes?|connectomics|data\s?sets?|data|volumes?|v?\d+(?:\.\d+)*)$/i

/** "the FlyWire connectome data" -> "FlyWire"; '' when it is not a connectome's name. */
export function connectomeName(name = '') {
  let bare = String(name || '').trim().replace(/^the\s+/i, '')
  while (CONNECTOME_NOUN_RE.test(bare)) bare = bare.replace(CONNECTOME_NOUN_RE, '')
  return CONNECTOME_NAMES.find(([re]) => re.test(bare))?.[1] || ''
}
