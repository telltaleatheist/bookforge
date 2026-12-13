/**
 * ONE LIST ANSWERS BOTH QUESTIONS — what the narration modal OFFERS, and what it ACCEPTS.
 *
 * The offer is the SERVERS' picker (`VoicePickerDto`, asked on every open) and nothing else: since
 * BF-16 BookForge keeps no voice catalog of its own (Owen, 2026-12-11: *"crucible … just report the
 * voices that are available and bookforge … just list those voices"*). The validator reads the same
 * object the dropdown was drawn from, so a voice that can be picked is a voice that is accepted, and
 * a voice that is refused says so in the words of whoever refused it.
 *
 * ── A chosen value is a key or a bare id ───────────────────────────────────
 *
 * A row's value is `voiceChoiceKey(id, identity)` (`shared/crucible/voice-identity.ts`). A saved
 * default, a part-finished render's provenance and an old preset carry only the Crucible id. Owen's
 * ruling 7: an id that equals a Crucible id just works — it resolves to the one voice the servers list
 * under it — and an id no server lists is refused BY NAME, never substituted. An id the servers list
 * as two DIFFERENT voices (they disagree about its adapter) is not resolved by guessing: the person
 * picks which.
 *
 * Pure — no Angular, no IPC, no `window` — so both the renderer and a keeper can drive it
 * (`tools/test-narration-voice-choice.js`).
 */

import type { VoicePickerDto } from './voice-picker-dto';
import { readVoiceChoice, type VoiceIdentity } from '../crucible/voice-identity';

/** One row of the offer. `unavailable` is a SENTENCE or null, never ''. */
export interface OfferedVoice {
  /** The picker value: id and identity in one string. */
  readonly value: string;
  /** Crucible's voice id. */
  readonly voice: string;
  readonly identity: VoiceIdentity;
  readonly label: string;
  readonly unavailable: string | null;
  /** The name without its heading, when `label` needs one (`VoicePickerVoice.chosenLabel`). */
  readonly chosenLabel?: string;
}

/** One group of rows: "Every server", or one server's own. */
export interface OfferedVoiceSection {
  readonly label: string;
  readonly locks: boolean;
  readonly voices: readonly OfferedVoice[];
}

/**
 * WHO MADE THIS OFFER. `servers` is the servers' answer; `unasked` is the moment before it arrives
 * (or after it could not be had), when there is nothing to offer and nothing is refused on it.
 */
export type VoiceOfferSource = 'servers' | 'unasked';

export interface VoiceOffer {
  readonly source: VoiceOfferSource;
  readonly sections: readonly OfferedVoiceSection[];
}

/** The offer for one engine: the servers' answer, or nothing yet. */
export function voiceOffer(
  picker: VoicePickerDto | null,
  /** The engine the modal has selected: the servers' list carries every engine's voices. */
  engine: string,
): VoiceOffer {
  if (picker === null) return { source: 'unasked', sections: [] };
  return {
    source: 'servers',
    sections: picker.sections.map((section) => ({
      label: section.label,
      locks: section.locks,
      voices: section.voices.filter((v) => v.engine === engine).map((v) => ({
        value: v.value,
        voice: v.voice,
        identity: v.identity,
        label: v.label,
        unavailable: v.unavailable,
        ...(v.chosenLabel ? { chosenLabel: v.chosenLabel } : {}),
      })),
    })).filter((section) => section.voices.length > 0),
  };
}

/** Every row of the offer, flat — the set a choice is checked against. */
export function offeredVoices(offer: VoiceOffer): readonly OfferedVoice[] {
  return offer.sections.flatMap((section) => section.voices);
}

/** What a chosen value comes to against an offer. */
export type ResolvedVoiceChoice =
  /** One voice. `row` is a choosable row when the offer has one for it, else its greyed row. */
  | { readonly kind: 'voice'; readonly row: OfferedVoice }
  /** The offer does not carry it. */
  | { readonly kind: 'not-offered' }
  /** A bare id the servers list as two or more different voices. */
  | { readonly kind: 'ambiguous'; readonly rows: readonly OfferedVoice[] };

/** Prefer a row that can render; a voice listed greyed on one server and live on another is live. */
function bestOf(rows: readonly OfferedVoice[]): OfferedVoice {
  return rows.find((r) => r.unavailable === null) ?? rows[0]!;
}

/** Resolve a chosen value (a picker key or a bare Crucible id) against the offer. */
export function resolveVoiceChoice(offer: VoiceOffer, chosen: string): ResolvedVoiceChoice {
  const rows = offeredVoices(offer);
  const exact = rows.filter((r) => r.value === chosen);
  if (exact.length > 0) return { kind: 'voice', row: bestOf(exact) };
  const { voice, identity } = readVoiceChoice(chosen);
  // A key the offer does not carry is a voice that changed or left: never re-matched by id alone.
  if (identity !== undefined) return { kind: 'not-offered' };
  const byId = rows.filter((r) => r.voice === voice);
  if (byId.length === 0) return { kind: 'not-offered' };
  const values = [...new Set(byId.map((r) => r.value))];
  if (values.length > 1) return { kind: 'ambiguous', rows: byId };
  return { kind: 'voice', row: bestOf(byId) };
}

/** The value the dropdown should show for this choice: its row's key, or the choice itself. */
export function shownVoiceValue(offer: VoiceOffer, chosen: string): string {
  const resolved = resolveVoiceChoice(offer, chosen);
  return resolved.kind === 'voice' ? resolved.row.value : chosen;
}

/** Is this value one the offer carries at all? (Not "can it render" — see {@link refuseVoiceChoice}.) */
export function offerCarries(offer: VoiceOffer, chosen: string): boolean {
  return resolveVoiceChoice(offer, chosen).kind !== 'not-offered';
}

/**
 * Why this choice cannot be run, in the words of whoever refused it — or null.
 *
 * THE CHOICE IS NEVER REPLACED. Owen's rule after the 2026-09-06 render of *Working Towards the
 * Fuhrer* in the base speaker: a voice that does not belong is refused BY NAME, never resolved to
 * some list's first entry.
 *
 * AN EMPTY OFFER IS NOT EVIDENCE. The servers are asked on every open, so "the list has nothing in
 * it" means the answer has not arrived — refusing on it would block the button for the second the
 * modal takes to fill.
 */
export function refuseVoiceChoice(
  offer: VoiceOffer,
  chosen: string,
  engineName: string,
): string | null {
  if (chosen === '') {
    return `No ${engineName} voice is chosen. Pick one on the Reading tab.`;
  }
  if (offeredVoices(offer).length === 0) return null;

  const resolved = resolveVoiceChoice(offer, chosen);
  const { voice } = readVoiceChoice(chosen);
  if (resolved.kind === 'not-offered') {
    return `"${voice}" is not a ${engineName} voice any Crucible server that answered lists. Pick a voice `
      + 'again on the Reading tab — the choice is never replaced with another voice.';
  }
  if (resolved.kind === 'ambiguous') {
    return `The servers list "${voice}" as ${resolved.rows.length} different voices `
      + `(${resolved.rows.map((r) => r.chosenLabel ?? r.label).join(', ')}). Pick the one you mean on `
      + 'the Reading tab.';
  }
  if (resolved.row.unavailable !== null) {
    /*
     * THE REFUSER'S OWN FIRST SENTENCE: the picker's reason is the SERVER's words, quoted rather
     * than paraphrased, because it is the only thing that says where to go.
     */
    return `The voice "${resolved.row.chosenLabel ?? resolved.row.label}" cannot render yet: `
      + `${firstSentence(resolved.row.unavailable)}. Pick another voice on the Reading tab.`;
  }
  return null;
}

/** The first sentence of a reason, so a multi-machine refusal does not run on. */
function firstSentence(reason: string): string {
  return (reason.split('. ')[0] ?? reason).replace(/\.$/, '');
}
