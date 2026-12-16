/**
 * DRAMA 3 CONTEXT: what each chunk is fed while it renders (BF-17, BF-28).
 *
 * Two numbers, each 0 to 3, set by two switches in the narration settings:
 *   anchors        how many of the voice's stored REAL recordings (Crucible's voice anchors, in
 *                  the order Owen stored them) each chunk is fed.
 *   historyChunks  how many of the run's most recently rendered chunks each chunk is fed after them.
 * Both default to 3. Owen, 2026-12-16, after an A/B (3 anchors + recent chunks clearly beat one
 * anchor + the previous chunk): "history gets a switch with 0/1/2/3, and anchor gets the same.
 * default is 3 anchors, 3 history chunks". Crucible takes more (anchors up to 5 or "all",
 * history_chunks up to "max"), but the context holds about 3 + 3, so the switches stop there.
 *
 * On the wire (Crucible 3.11.90, CRU-88): both 0 is `history: "none"`, each chunk on its own;
 * anything else is `history: "anchor+recent"` with `anchors` and `history_chunks`. anchors 0 there
 * is history only, history_chunks 0 is anchors only. The old modes (previous, anchor+previous,
 * anchor, and Automatic) are gone from BookForge. Every job states its context, "none" included,
 * because an absent one is the machine's own `[tts.drama3]` default and not the run's choice.
 */

export const DRAMA3_CONTEXT_STEPS = [0, 1, 2, 3] as const;
export type Drama3ContextStep = typeof DRAMA3_CONTEXT_STEPS[number];

export interface Drama3Context {
  readonly anchors: Drama3ContextStep;
  readonly historyChunks: Drama3ContextStep;
}

export const DEFAULT_DRAMA3_CONTEXT: Drama3Context = { anchors: 3, historyChunks: 3 };

/** What a Drama 3 job's params carry for its context. */
export type Drama3ContextWire =
  | { readonly history: 'none' }
  | { readonly history: 'anchor+recent'; readonly anchors: number; readonly history_chunks: number };

export function isDrama3ContextStep(value: unknown): value is Drama3ContextStep {
  return typeof value === 'number' && (DRAMA3_CONTEXT_STEPS as readonly number[]).includes(value);
}

export function isDrama3Context(value: unknown): value is Drama3Context {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return isDrama3ContextStep(v['anchors']) && isDrama3ContextStep(v['historyChunks']);
}

/** The job params for a context: none when both are 0, else anchor+recent with both counts. */
export function drama3ContextWire(context: Drama3Context): Drama3ContextWire {
  if (context.anchors === 0 && context.historyChunks === 0) return { history: 'none' };
  return { history: 'anchor+recent', anchors: context.anchors, history_chunks: context.historyChunks };
}

/** "3 anchors, 3 history chunks", or "no anchors or history" for a context of none. */
export function describeDrama3Context(context: Drama3Context): string {
  if (context.anchors === 0 && context.historyChunks === 0) return 'no anchors or history';
  const n = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
  return `${n(context.anchors, 'anchor', 'anchors')}, ${n(context.historyChunks, 'history chunk', 'history chunks')}`;
}

/**
 * Does a resume seed each gap with the chunk rendered before it? Only when chunks hear history:
 * the anchors are real recordings on the server, never a take of this book, so they need no seed.
 */
export function seedsPrevious(context: Drama3Context): boolean {
  return context.historyChunks > 0;
}
