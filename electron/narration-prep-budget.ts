/**
 * THE BAND A NARRATION IS PACKED TO — from the rendering Crucible's own row, and nothing local.
 *
 * This is what is left of `electron/higgs-models.ts` after BF-16 (Owen, 2026-12-11: *"crucible …
 * just report the voices that are available and bookforge … just list those voices"*). The voice
 * catalog (`electron/data/higgs-models.json`), its loader, its per-arm checkpoint paths, its
 * zero-shot reference clips, its licence fields, its engine-level sampling and its chunk gaps are
 * gone: every one of those is a fact about a voice, and the voice's facts are its Crucible row on
 * `GET /v1/voices`. What remains is BookForge's own text work — how a book is CUT for a voice — and
 * it reads only the venue's numbers (`CrucibleStatedBand`, built by `crucible/voice-band.ts`).
 *
 * Structural and SDK-free on purpose: `crucible/prep-band.ts` and the keepers take the band without
 * importing the SDK. `tools/test-crucible-venue-band.js` compares this shape with what
 * `statedBandForDocument` builds.
 */

/** What packing a book reads off the venue's row, already resolved by `voice-band.ts`. */
export interface CrucibleStatedBand {
  /** The registered server the numbers came from. */
  server: string;
  /** Crucible's voice id the row belonged to. */
  voice: string;
  /** The cap certificate for this (voice, backend) on that server. */
  maxChars: number;
  /** The packing ceiling, ALREADY RESOLVED by `venuePackingCeiling`. */
  ceilingChars: number;
  /** The merge floor the venue states (`safe_min_chars`), or null. */
  floorChars: number | null;
  /** The target, ALREADY RESOLVED by `venuePackingTarget` — the server's, or null. */
  targetChars: number | null;
  paceCharsPerSec: number | null;
  maxCharsPerSec: number | null;
  minCharsPerSec: number | null;
  /**
   * The row's `kind` in the server's word (`checkpoint`, `zeroshot`, `token`), or null on a pinned
   * voice the host cannot read. A `checkpoint` is a fine-tune, packed only to its own measured band.
   */
  voiceKind: string | null;
  /**
   * The silence the assembler inserts after each chunk, NET of the model's own tail — the row's
   * `chunkGap.injectS`. NULL MEANS NOT MEASURED, and then BookForge's default join applies: it is
   * never read as zero (Owen's ruling 6).
   */
  sentenceGapS: number | null;
}

/**
 * The base model's placeholder chunk length — what a voice with no safe band and no target is packed
 * to. It was `v3_served.MAX_CHARS` (600) when the rule moved here; this constant is BookForge's only
 * copy.
 */
export const HIGGS_PREP_PLACEHOLDER_CHARS = 600;

/** The two numbers a prep packs a book between. */
export interface NarrationPrepBudget {
  /** The merge floor: short paragraphs travel together until a group reaches it. */
  floorChars: number;
  /** The packing cap: no group crosses it. */
  capChars: number;
  /**
   * Present for a Drama 3 voice: prep packs TOWARD this many characters, in sentences, and the floor
   * is not used (`packTowardTarget`). It is the server's `target_chars`.
   */
  targetChars?: number;
}

/**
 * THE BAND A PREP PACKS TO, from the rendering Crucible's numbers.
 *
 *  - Drama 3: toward the server's target, never past its ceiling; no target is refused by name.
 *  - Higgs, a floor AND a ceiling: pack between them.
 *  - Higgs, otherwise a FINE-TUNE (`voiceKind` `checkpoint`) is refused by name: its band is measured
 *    on its own training clips, and packing it at the base model's placeholder is a book rendered at
 *    someone else's length.
 *  - Higgs, otherwise (the model's own voice, a hosted zero-shot): the target is both floor and cap,
 *    and with no target the placeholder is.
 *  - A stated floor at or above the ceiling is not a band, and is refused.
 */
export function narrationPrepBudget(engine: 'higgs' | 'drama3', band: CrucibleStatedBand): NarrationPrepBudget {
  // DRAMA 3 IS NOT PACKED BY HIGGS'S RULES (Owen, 2026-12-08: "these are totally different engines").
  if (engine === 'drama3') {
    const target = band.targetChars;
    if (!target) {
      throw new Error(
        `Drama 3 voice "${band.voice}": crucible "${band.server}" states no target_chars for it on `
        + 'GET /v1/voices, and a Drama 3 book is packed toward that target. State it in the voice\'s '
        + 'manifest on that server.',
      );
    }
    return { floorChars: 0, capChars: band.ceilingChars, targetChars: Math.min(target, band.ceilingChars) };
  }
  const floor = band.floorChars;
  const ceiling = band.ceilingChars;
  let floorChars: number;
  let capChars: number;
  if (floor && ceiling) {
    if (floor >= ceiling) {
      throw new Error(
        `Higgs voice "${band.voice}": crucible "${band.server}" states safe_min_chars ${floor} at or `
        + `above its packing ceiling ${ceiling}, which is not a band.`,
      );
    }
    floorChars = floor;
    capChars = ceiling;
  } else if (band.voiceKind === 'checkpoint') {
    throw new Error(
      `Higgs voice "${band.voice}" is a fine-tune and crucible "${band.server}" states no safe band `
      + `for it (safe_min_chars ${JSON.stringify(floor)}, safe_max_chars ${JSON.stringify(ceiling)} `
      + 'on GET /v1/voices). Its band comes from THAT model\'s own training clip lengths, in its '
      + `crucible-voice.toml — refusing to pack a book at the base model's ${HIGGS_PREP_PLACEHOLDER_CHARS}-char `
      + 'placeholder.',
    );
  } else if (band.targetChars) {
    floorChars = capChars = band.targetChars;
  } else {
    floorChars = capChars = HIGGS_PREP_PLACEHOLDER_CHARS;
  }
  if (floorChars > capChars || capChars <= 0) {
    throw new Error(
      `Higgs voice "${band.voice}" has a safe floor ${floorChars} and cap ${capChars} from crucible `
      + `"${band.server}", which is not a band the packer can pack between.`,
    );
  }
  return { floorChars, capChars };
}
