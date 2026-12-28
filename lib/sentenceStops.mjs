// Which full stops end a sentence.
//
// The checks that take a sentence out of an answer cut at every full stop, and
// so cut "(e.g., scRNA-seq clusters)" in two: the half with the claim went and
// the answer read "g., scRNA-seq clusters ...". "0.51" and "et al." the same.

const ABBREVIATION_RE = /\b(?:e\.g|i\.e|et al|cf|vs|approx|ca|Fig|Figs|Dr|Prof)\./gi

/**
 * The text with every full stop that does not end a sentence replaced by a
 * character no pattern looks for. Same length, so offsets hold for both.
 */
export function maskInnerStops(text = '') {
  return String(text)
    .replace(ABBREVIATION_RE, m => m.replace(/\./g, '\u2024'))
    .replace(/\.(?=[\p{L}\p{N}])/gu, '\u2024')
}
