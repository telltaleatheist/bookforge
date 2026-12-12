/**
 * DRAMA 3 CHUNK HISTORY: what each chunk hears of the book while it is rendered (BF-17).
 *
 *   none             every chunk renders on its own: no anchor, no lanes, no resume seeds.
 *   previous         each chunk hears the chunk before it.
 *   anchor+previous  each chunk also hears the book's anchor take.
 *
 * Crucible takes it per tts job as `params.history`; absent means the machine's own
 * `[tts.drama3] history`, which is why BookForge always states it and "Off" is "none", never
 * absent. Owen, 2026-12-11: "i think it sounds significantly better with no history or anchor...
 * add that them as an option in the drama 3 narrate settings". His pick then was Off, so a person
 * who has never chosen gets Off.
 */

export const DRAMA3_HISTORIES = ['none', 'previous', 'anchor+previous'] as const;
export type Drama3History = typeof DRAMA3_HISTORIES[number];

export const DEFAULT_DRAMA3_HISTORY: Drama3History = 'none';

export const DRAMA3_HISTORY_LABELS: Readonly<Record<Drama3History, string>> = {
  none: 'Off (each chunk on its own)',
  previous: 'Previous chunk',
  'anchor+previous': 'Anchor + previous',
};

export function isDrama3History(value: unknown): value is Drama3History {
  return typeof value === 'string' && (DRAMA3_HISTORIES as readonly string[]).includes(value);
}

/** Does this mode hear the chunk before (so a resume seeds each gap with it)? */
export function hearsPrevious(history: Drama3History): boolean {
  return history !== 'none';
}

/** Does this mode hear the book's anchor take (so a resume seeds the anchor)? */
export function hearsAnchor(history: Drama3History): boolean {
  return history === 'anchor+previous';
}
