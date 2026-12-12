/**
 * RESUME SEEDS: a Drama 3 render that resumes a book with holes picks up each hole's history
 * where it stopped (BF-15).
 *
 * Ghostworld, 2026-12-10: the Crucible job lost its GPU at 305 of 841 chunks. A resume submits
 * only the missing chunks, and without seeds Crucible would make the job's first chunk the anchor
 * and start every hole with no previous take. Owen chose to wait for these rather than resume
 * without them ("ill just wait for the crucible+bookforge changes").
 *
 * Crucible 3.11.64's wire (crucible pc 1): `params.previous` is a list of
 *   {role: "anchor", text, input}                 the book's anchor take, chunk 0, when it is not in
 *                                                 the job; Crucible then renders no anchor chunk;
 *   {role: "previous", before: g, text, input}    the take just before a gap start g in the job.
 * Each `input` names a job input carrying that take's audio (the FLAC as written). Older servers
 * refuse `before` by name (422), so `previous` is sent only when there are seeds: a fresh render
 * has none and its wire is unchanged.
 */

import { promises as fs } from 'fs';
import * as path from 'path';
import { RESUME_MIN_BYTES } from '../render-carryover';
import { seedsBookAnchor, seedsPrevious, type Drama3History } from '../../shared/tts/drama3-history';

export interface HistorySeed {
  readonly role: 'anchor' | 'previous';
  /** The job chunk index this take immediately precedes. Absent on the anchor. */
  readonly before?: number;
  /** The seeded chunk's own index (its `<index>.flac`). */
  readonly from: number;
  readonly text: string;
  readonly audioPath: string;
}

/** The book's anchor take: chunk 0, as every Drama 3 book render has made it. */
export const ANCHOR_CHUNK = 0;

async function rendered(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).size > RESUME_MIN_BYTES;
  } catch {
    return false;
  }
}

/**
 * The seeds a job of `jobIndices` needs under `history` (BF-17): for anchor+previous, the book's
 * anchor when chunk 0 is not in the job and has audio; for a mode that hears the chunk before, one
 * previous seed per gap start whose preceding chunk has audio. A chunk with no text or no audio is
 * not seeded (Crucible primes that lane without it). Empty for "none" and "anchor" (the voice's
 * stored clip is on the server), and for a job that starts the book with no gaps.
 */
export async function planHistorySeeds(
  jobIndices: readonly number[],
  textOf: (index: number) => string | undefined,
  sentencesDir: string,
  history: Drama3History,
): Promise<HistorySeed[]> {
  const inJob = new Set(jobIndices);
  if (inJob.size === 0 || !seedsPrevious(history)) return [];
  const seeds: HistorySeed[] = [];
  const seedOf = async (from: number, role: HistorySeed['role'], before?: number): Promise<void> => {
    const text = textOf(from);
    const audioPath = path.join(sentencesDir, `${from}.flac`);
    if (!text || !text.trim() || !(await rendered(audioPath))) return;
    seeds.push({ role, ...(before !== undefined ? { before } : {}), from, text, audioPath });
  };
  if (seedsBookAnchor(history) && !inJob.has(ANCHOR_CHUNK)) await seedOf(ANCHOR_CHUNK, 'anchor');
  for (const index of [...inJob].sort((a, b) => a - b)) {
    if (index > 0 && !inJob.has(index - 1)) await seedOf(index - 1, 'previous', index);
  }
  return seeds;
}

/** The input name a seed's audio travels under: `seed-anchor`, `seed-<before>`. */
export function seedInputName(seed: HistorySeed): string {
  return seed.role === 'anchor' ? 'seed-anchor' : `seed-${seed.before}`;
}

/** `params.previous` and the job inputs carrying each seed's audio inline. */
export async function historySeedWire(seeds: readonly HistorySeed[]): Promise<{
  previous: Record<string, unknown>[];
  inputs: Record<string, { inline: Uint8Array }>;
}> {
  const previous: Record<string, unknown>[] = [];
  const inputs: Record<string, { inline: Uint8Array }> = {};
  for (const seed of seeds) {
    const input = seedInputName(seed);
    previous.push({ role: seed.role, ...(seed.before !== undefined ? { before: seed.before } : {}), text: seed.text, input });
    inputs[input] = { inline: new Uint8Array(await fs.readFile(seed.audioPath)) };
  }
  return { previous, inputs };
}
