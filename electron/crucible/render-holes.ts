/**
 * A RENDER WITH HOLES IS NOT A FINISHED RENDER (Owen, 2026-12-10).
 *
 * Ghostworld's Crucible job lost its GPU at 305 of 841 chunks; the server's done
 * frame listed the failures, the render step logged them and finished, and the row
 * went on to align, which failed on the first missing file. Owen: "bookforge wont
 * just go to the next step, itll show the failure at the top as it does now".
 *
 * The files on disk are the judge, not the server's tally: every chunk the job
 * was handed must have audio larger than `RESUME_MIN_BYTES`, the same floor a
 * resume uses to decide what is already rendered. Nothing rendered is lost:
 * Continue re-renders only the missing chunks and goes on from there.
 */

import { promises as fs } from 'fs';
import * as path from 'path';
import { RESUME_MIN_BYTES } from '../render-carryover';

/** The indices among `indices` with no usable `<index>.flac` in `sentencesDir`, ascending. */
export async function unrenderedChunks(sentencesDir: string, indices: readonly number[]): Promise<number[]> {
  const missing: number[] = [];
  for (const index of [...indices].sort((a, b) => a - b)) {
    try {
      const stat = await fs.stat(path.join(sentencesDir, `${index}.flac`));
      if (stat.size > RESUME_MIN_BYTES) continue;
    } catch { /* absent */ }
    missing.push(index);
  }
  return missing;
}

/** The step's failure sentence: what is missing, the server's first reasons, and what Continue does. */
export function renderHolesError(
  server: string,
  jobId: string,
  missing: number,
  submitted: number,
  failed: readonly { index: number; message: string }[],
): string {
  const reasons = failed.slice(0, 3).map((f) => `${f.index}: ${f.message}`).join('; ');
  return `Crucible "${server}" job ${jobId} ended with ${missing} of ${submitted} chunk(s) `
    + `unrendered${reasons ? ` (${reasons})` : ''}. The ${submitted - missing} rendered chunk(s) are `
    + 'kept: Continue renders only the missing ones and then goes on to align and assembly.';
}
