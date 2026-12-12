/**
 * DRAMA 3 CHUNK HISTORY: what each chunk hears while it is rendered (BF-17).
 *
 * The modes Crucible takes as `params.history` (3.11.79):
 *   none             every chunk renders on its own.
 *   anchor           every chunk hears one REAL recording of the narrator: the voice's stored
 *                    anchor clip. No generated take, no lanes; renders in parallel like none.
 *   previous         each chunk hears the generated chunk before it.
 *   anchor+previous  each chunk also hears the book's anchor take (chunk 0).
 * Absent means the machine's own `[tts.drama3] history`, which is why BookForge always states one.
 *
 * And the choice a person makes, which adds AUTOMATIC: "anchor" when the rendering server's voice
 * row has a stored anchor clip, else "none". Resolved at render time against the server that
 * renders, because the clip is that server's. Owen, 2026-12-11/12, after A/B renders: "definitely
 * sounds significantly better with the real anchor, and with no history ... it should set the
 * anchor as automatic". Automatic is the default.
 */

export const DRAMA3_HISTORIES = ['none', 'anchor', 'previous', 'anchor+previous'] as const;
export type Drama3History = typeof DRAMA3_HISTORIES[number];

export const DRAMA3_HISTORY_CHOICES = ['auto', ...DRAMA3_HISTORIES] as const;
export type Drama3HistoryChoice = typeof DRAMA3_HISTORY_CHOICES[number];

export const DEFAULT_DRAMA3_HISTORY_CHOICE: Drama3HistoryChoice = 'auto';

export const DRAMA3_HISTORY_LABELS: Readonly<Record<Drama3HistoryChoice, string>> = {
  auto: 'Automatic (the voice\'s anchor clip if it has one, else Off)',
  none: 'Off (each chunk on its own)',
  anchor: 'Anchor clip (a real recording of the narrator)',
  previous: 'Previous chunk',
  'anchor+previous': 'Book anchor + previous chunk',
};

export function isDrama3History(value: unknown): value is Drama3History {
  return typeof value === 'string' && (DRAMA3_HISTORIES as readonly string[]).includes(value);
}

export function isDrama3HistoryChoice(value: unknown): value is Drama3HistoryChoice {
  return typeof value === 'string' && (DRAMA3_HISTORY_CHOICES as readonly string[]).includes(value);
}

/** The mode a choice renders with, given whether the rendering server's voice has an anchor clip. */
export function resolveDrama3History(choice: Drama3HistoryChoice, voiceHasAnchor: boolean): Drama3History {
  if (choice !== 'auto') return choice;
  return voiceHasAnchor ? 'anchor' : 'none';
}

/** Does a resume seed each gap with the generated chunk before it? */
export function seedsPrevious(history: Drama3History): boolean {
  return history === 'previous' || history === 'anchor+previous';
}

/**
 * Does a resume seed the BOOK's anchor take (chunk 0)? Only for anchor+previous: "anchor" uses the
 * voice's stored clip on the server, so a resume of it needs no seeds at all.
 */
export function seedsBookAnchor(history: Drama3History): boolean {
  return history === 'anchor+previous';
}
