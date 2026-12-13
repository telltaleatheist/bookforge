/**
 * WHICH VOICE A CRUCIBLE ROW IS — the one rule for "the same voice on two machines".
 *
 * BF-16 (Owen, 2026-12-11 and 2026-12-13): *"ideally id like crucible to just report the voices that
 * are available and bookforge to just list those voices."* BookForge keeps no voice catalog of its own
 * any more. A narration's voice IS a Crucible voice id, and since two servers each answer only for
 * themselves, the id alone does not say that two machines hold the same voice: a Drama 3 fine-tune
 * retrained on one machine keeps its id and changes its adapter. So a job records the voice's
 * IDENTITY beside its id, and every door that places or renders a job compares identities with the
 * rule below — the picker's sections, the queue's venue filter, the render door's last check.
 *
 * ── The rule (Owen's ruling 3) ──────────────────────────────────────────────
 *
 *  - SAME VOICE = same id AND, when the voice runs a LoRA adapter, the same adapter (Crucible's
 *    `adapter`, the sha256's first 12 hex digits). A hosted zero-shot (kind "zeroshot" with a stored
 *    clip) compares the clip's sha256: its base revision differs per machine like an adapter's.
 *    Otherwise, the same `revision`.
 *  - `baseRevision` is IGNORED: under an adapter it is the base weights' revision, which differs per
 *    machine by design (an MLX conversion on the Mac, the CUDA weights on the PC).
 *  - Anchors are never compared: Crucible guarantees they do not differ between machines.
 *
 * A row whose identity cannot be read (no adapter and a null revision — Crucible publishes null when
 * the host's backend has no block for the voice) is the same as nothing: it proves no sameness, so it
 * matches no job and no other row.
 *
 * Pure: no Angular, no Electron, no SDK. The renderer, main and the keepers all import it.
 */

/** What a job records about its voice beside the id, and what a row is compared on. */
export interface VoiceIdentity {
  /** The LoRA adapter (sha12) the voice runs, or null for a voice with none. */
  readonly adapter: string | null;
  /**
   * A HOSTED ZERO-SHOT's stored clip (the anchor's sha256), or null. Owen, 2026-12-13: "all thats
   * required to have a zero shot speaker is to have the base model and an anchor clip". The base is
   * per-machine by design (as under an adapter), so the clip is what makes it the same speaker.
   * Read only when `adapter` is null. Absent in identities persisted before it existed.
   */
  readonly clip?: string | null;
  /** The voice's own revision. Read only when `adapter` and `clip` are null. */
  readonly revision: string | null;
}

/** The row facts identity reads. `kind`/`anchor` are optional only for rows built in keepers. */
export interface VoiceIdentityFacts {
  readonly adapter: string | null;
  readonly revision: string | null;
  readonly kind?: string | null;
  readonly anchor?: { readonly sha256: string } | null;
}

/** The fields of a `GET /v1/voices` row this module reads. Structural, so no SDK import is needed. */
export interface VoiceRowFacts extends VoiceIdentityFacts {
  readonly id: string;
  readonly backendSupported: boolean;
  readonly installed: boolean;
  readonly loadable: boolean;
  readonly reason: string | null;
}

/** The identity a row states, copied out of it. */
export function voiceIdentityOf(row: VoiceIdentityFacts): VoiceIdentity {
  const adapter = row.adapter ?? null;
  const clip = adapter === null && row.kind === 'zeroshot' ? (row.anchor?.sha256 ?? null) : null;
  // `clip` is present only when it is the identity, so a checkpoint voice's identity keeps its shape.
  return clip === null ? { adapter, revision: row.revision ?? null } : { adapter, clip, revision: row.revision ?? null };
}

/** Does this identity say anything at all? An adapter, or else a revision. */
export function identityIsKnown(identity: VoiceIdentity): boolean {
  return identity.adapter !== null || (identity.clip ?? null) !== null || identity.revision !== null;
}

/**
 * Ruling 3, exactly. Two identities name the same voice when both run the same adapter, or neither
 * runs one and both state the same revision. An unknown identity is never the same as anything.
 */
export function sameVoiceIdentity(a: VoiceIdentity, b: VoiceIdentity): boolean {
  if (a.adapter !== null || b.adapter !== null) return a.adapter === b.adapter;
  const ca = a.clip ?? null;
  const cb = b.clip ?? null;
  if (ca !== null || cb !== null) return ca === cb;
  return a.revision !== null && a.revision === b.revision;
}

/** "adapter abac3a9c4b20" / "revision 3d778ad4f4" — for sentences and logs. */
export function describeVoiceIdentity(identity: VoiceIdentity): string {
  if (identity.adapter !== null) return `adapter ${identity.adapter}`;
  if ((identity.clip ?? null) !== null) return `clip ${identity.clip!.slice(0, 12)}`;
  if (identity.revision !== null) return `revision ${identity.revision.slice(0, 10)}`;
  return 'no stated identity';
}

/**
 * CAN THIS SERVER RENDER THIS ROW RIGHT NOW (Owen's ruling 1): its backend runs the voice's engine,
 * the voice is installed, and the server says it can load it. Anything else is shown greyed with the
 * server's own `reason`.
 */
export function voiceRowAvailable(row: Pick<VoiceRowFacts, 'backendSupported' | 'installed' | 'loadable'>): boolean {
  return row.backendSupported && row.installed && row.loadable;
}

/** The server's sentence for a row that is not available, never empty. */
export function voiceRowUnavailableReason(row: Pick<VoiceRowFacts, 'backendSupported' | 'installed' | 'loadable' | 'reason'>): string {
  const said = (row.reason ?? '').trim();
  if (said !== '') return said;
  if (!row.backendSupported) return 'its backend does not run this voice\'s engine';
  if (!row.installed) return 'the voice is not installed';
  return 'the server did not say why it cannot load it';
}

/**
 * THE ENGINES BOOKFORGE NARRATES, keyed by narrator's spelling on the row (`narratorEngine`). A row
 * naming any other engine is not a narration voice and is not listed.
 */
export const NARRATED_ENGINE_BY_NARRATOR: Readonly<Record<string, 'higgs' | 'drama3'>> = {
  'higgs-v3': 'higgs',
  drama3: 'drama3',
};

/** BookForge's engine for a row, or null when the row is not one BookForge narrates. */
export function narratedEngineOf(narratorEngine: string | null | undefined): 'higgs' | 'drama3' | null {
  if (typeof narratorEngine !== 'string') return null;
  return NARRATED_ENGINE_BY_NARRATOR[narratorEngine.trim()] ?? null;
}

/**
 * A persisted identity, checked. Answers the identity, `undefined` when the record carries none, and
 * THROWS by name on a value that is not one — a queue file or a settings blob that says something
 * else under this key is corrupt, and reading it as "no identity" would silently widen where the
 * book may render.
 */
export function readVoiceIdentity(value: unknown, where: string): VoiceIdentity | undefined {
  if (value === undefined || value === null) return undefined;
  const v = value as { adapter?: unknown; clip?: unknown; revision?: unknown };
  const okField = (x: unknown) => x === null || (typeof x === 'string' && x.trim() !== '');
  if (typeof value !== 'object' || !okField(v.adapter ?? null) || !okField(v.clip ?? null) || !okField(v.revision ?? null)) {
    throw new Error(
      `${where}: voiceIdentity ${JSON.stringify(value)} is not {adapter, clip, revision} (each a string or null). `
      + 'Pick the voice again in the narration dialog.');
  }
  const clip = (v.clip as string | null) ?? null;
  const identity: VoiceIdentity = {
    adapter: (v.adapter as string | null) ?? null,
    ...(clip === null ? {} : { clip }),
    revision: (v.revision as string | null) ?? null,
  };
  if (!identityIsKnown(identity)) {
    throw new Error(
      `${where}: voiceIdentity names no adapter, clip or revision, so it identifies no voice. `
      + 'Pick the voice again in the narration dialog.');
  }
  return identity;
}

// ─────────────────────────────────────────────────────────────────────────────
// One voice on one server, judged for a job
// ─────────────────────────────────────────────────────────────────────────────

/**
 * WHAT ONE SERVER'S ROWS SAY ABOUT ONE JOB'S VOICE.
 *
 *  - `serves`      the row is there, is the same voice, and is available: the job may run here.
 *  - `unavailable` the same voice is there and cannot load right now; `reason` is the server's.
 *  - `differs`     a voice with that id is there and it is a DIFFERENT voice (another adapter or
 *                  revision); `identity` is what this server has.
 *  - `absent`      no row with that id, or the row is a voice BookForge does not narrate.
 */
export type VoiceAtServer =
  | { readonly kind: 'serves' }
  | { readonly kind: 'unavailable'; readonly reason: string }
  | { readonly kind: 'differs'; readonly identity: VoiceIdentity }
  | { readonly kind: 'absent' };

/**
 * Judge one server's rows for a job's voice. `identity` undefined is a job that recorded none (the
 * CLI, a run queued before BF-16): Owen's ruling 7 says an id that equals a Crucible id just works,
 * so any available row with that id serves it.
 */
export function voiceAtServer(
  rows: readonly VoiceRowFacts[],
  voice: string,
  identity: VoiceIdentity | undefined,
): VoiceAtServer {
  const row = rows.find((r) => r.id === voice);
  if (row === undefined) return { kind: 'absent' };
  if (identity !== undefined && !sameVoiceIdentity(identity, voiceIdentityOf(row))) {
    return { kind: 'differs', identity: voiceIdentityOf(row) };
  }
  if (!voiceRowAvailable(row)) return { kind: 'unavailable', reason: voiceRowUnavailableReason(row) };
  return { kind: 'serves' };
}

/** How one server's verdict reads in a sentence that names it ("Mac has it but cannot load it: …"). */
export function describeVoiceAtServer(server: string, at: VoiceAtServer): string {
  switch (at.kind) {
    case 'serves': return `${server} has it`;
    case 'unavailable': return `${server} has it but cannot load it: ${at.reason}`;
    case 'differs': return `${server} has a different voice under that id (${describeVoiceIdentity(at.identity)})`;
    case 'absent': return `${server} does not have it`;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The picker's value: one string naming a voice AND its identity
// ─────────────────────────────────────────────────────────────────────────────

/*
 * A dropdown carries one string per option, and two servers may list the same id as two different
 * voices — so an option's value is the id AND the identity. `#` never occurs in a Crucible voice id
 * (lowercase letters, digits and dashes), so it separates them without escaping.
 */
const KEY_SEP = '#';

/** The picker value for one voice: `<id>#a:<adapter>`, `<id>#c:<clip>` or `<id>#r:<revision>`. */
export function voiceChoiceKey(voice: string, identity: VoiceIdentity): string {
  if (identity.adapter !== null) return `${voice}${KEY_SEP}a:${identity.adapter}`;
  if ((identity.clip ?? null) !== null) return `${voice}${KEY_SEP}c:${identity.clip}`;
  if (identity.revision !== null) return `${voice}${KEY_SEP}r:${identity.revision}`;
  throw new Error(`voice "${voice}" has no identity to key a picker row on (no adapter, no revision).`);
}

/**
 * A chosen value read back: a picker key gives the id and identity; a bare id (a saved default, a
 * render's provenance, the CLI) gives the id and no identity, which the caller resolves against the
 * offer. Never throws: an unparseable key is returned as a bare id, which no offer carries.
 */
export function readVoiceChoice(value: string): { readonly voice: string; readonly identity: VoiceIdentity | undefined } {
  const at = value.indexOf(KEY_SEP);
  if (at < 0) return { voice: value, identity: undefined };
  const voice = value.slice(0, at);
  const rest = value.slice(at + 1);
  if (rest.startsWith('a:') && rest.length > 2) return { voice, identity: { adapter: rest.slice(2), revision: null } };
  if (rest.startsWith('c:') && rest.length > 2) return { voice, identity: { adapter: null, clip: rest.slice(2), revision: null } };
  if (rest.startsWith('r:') && rest.length > 2) return { voice, identity: { adapter: null, revision: rest.slice(2) } };
  return { voice: value, identity: undefined };
}
