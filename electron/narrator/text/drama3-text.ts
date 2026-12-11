/**
 * DRAMA 3'S TEXT RULES: what prep does to a block's text, before packing, for a Drama 3 session
 * only. Higgs text is never touched here. Each rule is Owen's ruling on 2026-12-10, from
 * finetuning's renders on deathstalker-drama3 2700, and the training transcripts are normalized
 * to the same forms so the voice is handed what it learned:
 *
 *   join-spaced-capitals   "F B I" to "FBI" (BF-12: "No spaces sounds best").
 *   fold-spaced-dashes     " - ", " \u2013 " and " \u2014 " between words to an unspaced "\u2014". The
 *                          cleanup is asked for the em dash but does not always write it.
 *   sentence-case-lead-ins "DROPPING THE golden cup" to "Dropping the golden cup". A whole caps
 *                          heading keeps Title Case (the pack's own fold).
 *
 * The session records the list it was prepped with (`bookforge_chunking.drama3_text`), so a
 * session prepped before a rule existed says so.
 */

import { foldCapsRun, joinSpacedCapitals } from './caps';

export const DRAMA3_TEXT_RULES = ['join-spaced-capitals', 'fold-spaced-dashes', 'sentence-case-lead-ins'] as const;

/**
 * A spaced dash between two words. Left of it: a letter, digit, or a closing mark that can end a
 * word ("fury, - and", "said' - then"). Right: a letter, digit or an opening quote or bracket. A
 * dash opening a line, an unspaced en dash ("Hitler\u2013Stalin") and a hyphenated word are untouched.
 */
const SPACED_DASH = /(?<=[\p{L}\p{N}.,;:!?'"\u2019\u201d)])[ \u00a0]+[-\u2013\u2014][ \u00a0]+(?=[\p{L}\p{N}'"\u2018\u201c(])/gu;

export function foldSpacedDashes(text: string): string {
  return text.replace(SPACED_DASH, '\u2014');
}

/** One block's text under every Drama 3 rule. `heading`: the block is a heading, Title Case kept. */
export function drama3Text(text: string, heading: boolean): string {
  const joined = foldSpacedDashes(joinSpacedCapitals(text));
  return heading ? joined : foldCapsRun(joined, 'sentence');
}
