/**
 * THE NARRATION VOICE PICKER'S LIST — what the Crucible servers report, grouped. Nothing else.
 *
 * BF-16, Owen (2026-12-11): *"ideally id like crucible to just report the voices that are available
 * and bookforge to just list those voices."* And (2026-12-13): *"if theres a model card, it means
 * theres a model available. we should dynamically pull it in each time the user opens the narration
 * dialog … if two servers have identical model cards then it shows up in one section and the job can
 * run on either crucible server. if the crucible servers deviate and have different models … it can
 * have a wsl crucible section for the pc in the dropdown, and it can have a mac section."*
 *
 * So BookForge keeps NO voice catalog. `electron/data/higgs-models.json`'s voice rows and the
 * BookForge-id → Crucible-id map are gone; a row's value is Crucible's id, its label is Crucible's
 * `display`, its engine is the row's `narratorEngine`.
 *
 * ── The rules (Owen's rulings 1–4) ─────────────────────────────────────────
 *
 *  1. Every ENABLED server's rows whose `narratorEngine` BookForge narrates (`higgs-v3`, `drama3`),
 *     asked live each time the dialog opens. Available on a server = `backendSupported && installed
 *     && loadable`; otherwise the row is shown greyed with the server's `reason`.
 *  2. A row that wants its clip from the request (`needsReference`) is not listed.
 *  3. The SAME voice on two servers = same id and same identity (`shared/crucible/voice-identity.ts`).
 *  4. A voice that is the same and available on EVERY server that answered goes in one section and
 *     the job may run on any of them. Every other voice goes in a section per server that lists it,
 *     headed by that server's name (the registered name IS the human label — `servers.ts` keeps no
 *     second one). A server that did not answer is a line of its own (`missing`), never a blocker.
 *  5. Zero-shot voices (`kind: "zeroshot"`, a clip-cloned speaker) are kept apart from the trained ones
 *     and listed AFTER them, in the same sections again, each headed "Zero-shot · <heading>". Owen,
 *     2026-12-13: *"can you organize zero shot into a separate section of the dropdown? zero shot
 *     should be at the bottom of the dropdown maybe, as opposed to fine tuned"*.
 */

import type {
  VoicePickerDto,
  VoicePickerSection,
  VoicePickerVoice,
} from '../../shared/tts/voice-picker-dto';
import {
  identityIsKnown,
  narratedEngineOf,
  voiceChoiceKey,
  voiceIdentityOf,
  voiceRowAvailable,
  voiceRowUnavailableReason,
  type VoiceIdentity,
} from '../../shared/crucible/voice-identity';
import { readVoiceInventory, type InventoryVoice, type VoiceInventory } from './voice-inventory';

/** The heading of the one section whose voices run on every server that answered. */
export const EVERY_SERVER_HEADING = 'Every server';

/** The prefix of a zero-shot section's heading (ruling 5): "Zero-shot · Every server". */
export const ZERO_SHOT_PREFIX = 'Zero-shot · ';

/** Is this row a zero-shot voice — one speaker cloned from a clip, not trained (ruling 5)? */
function isZeroShot(row: InventoryVoice): boolean {
  return row.kind === 'zeroshot';
}

/** One server's row for one voice, as the grouping holds it. */
interface ServerRow {
  readonly server: string;
  readonly row: InventoryVoice;
  readonly engine: 'higgs' | 'drama3';
}

/** The rows BookForge lists from one answering server (rulings 1 and 2). */
function listedRows(server: string, voices: readonly InventoryVoice[]): ServerRow[] {
  return voices.flatMap((row) => {
    const engine = narratedEngineOf(row.narratorEngine);
    if (engine === null || row.needsReference) return [];
    return [{ server, row, engine }];
  });
}

/**
 * The whole picker, from an inventory already read. Pure, so a keeper drives every rule with
 * scripted servers (`tools/test-voice-picker-sections.js`).
 */
export function buildVoicePicker(inventory: VoiceInventory, askedAt: string): VoicePickerDto {
  const answering = inventory.servers.flatMap((s) => (s.state === 'answered' ? [s] : []));
  const answeringNames = answering.map((s) => s.server);
  const rows = answering.flatMap((s) => listedRows(s.server, s.voices));

  /*
   * VARIANTS: one per (id, identity). The key IS the picker value, so two servers listing the same id
   * as two different voices are two options, and one voice on two servers is one.
   */
  const variants = new Map<string, { id: string; identity: VoiceIdentity; rows: ServerRow[] }>();
  /** Rows with no readable identity: they prove nothing, so each is shown, greyed, on its own server. */
  const unidentified: ServerRow[] = [];
  for (const r of rows) {
    const identity = voiceIdentityOf(r.row);
    if (!identityIsKnown(identity)) {
      unidentified.push(r);
      continue;
    }
    const key = voiceChoiceKey(r.row.id, identity);
    let v = variants.get(key);
    if (v === undefined) {
      v = { id: r.row.id, identity, rows: [] };
      variants.set(key, v);
    }
    v.rows.push(r);
  }

  /** Ruling 5: every bucket twice over, the trained voices' and the zero-shots'. */
  const shared = { trained: [] as VoicePickerVoice[], zeroShot: [] as VoicePickerVoice[] };
  const perServer = {
    trained: new Map<string, VoicePickerVoice[]>(answeringNames.map((n) => [n, []])),
    zeroShot: new Map<string, VoicePickerVoice[]>(answeringNames.map((n) => [n, []])),
  };
  const shelf = (row: InventoryVoice) => (isZeroShot(row) ? 'zeroShot' : 'trained');

  for (const [key, v] of variants) {
    const servingServers = v.rows.filter((r) => voiceRowAvailable(r.row)).map((r) => r.server);
    const servers = answeringNames.filter((n) => servingServers.includes(n));
    const first = v.rows[0]!;
    // RULING 4: the same voice, available on every server that answered, is one row in one section.
    if (answeringNames.length > 1 && servers.length === answeringNames.length) {
      shared[shelf(first.row)].push({
        value: key, voice: v.id, identity: v.identity, label: first.row.display,
        engine: first.engine, servers, unavailable: null,
      });
      continue;
    }
    for (const r of v.rows) {
      const available = voiceRowAvailable(r.row);
      perServer[shelf(r.row)].get(r.server)!.push({
        value: key, voice: v.id, identity: v.identity, label: r.row.display,
        engine: r.engine, servers,
        unavailable: available ? null : `${r.server}: ${voiceRowUnavailableReason(r.row)}`,
        // Outside the list the heading is gone, and two servers may list the same name as two voices.
        ...(answeringNames.length > 1 ? { chosenLabel: `${r.row.display} (${r.server})` } : {}),
      });
    }
  }
  for (const r of unidentified) {
    perServer[shelf(r.row)].get(r.server)!.push({
      // Never selectable (it is disabled), and keyed by server so it can never collide with a real row.
      value: `${r.row.id}#?:${r.server}`, voice: r.row.id, identity: { adapter: null, revision: null },
      label: r.row.display, engine: r.engine, servers: [],
      unavailable: `${r.server}: ${voiceRowAvailable(r.row)
        ? 'the server states neither an adapter nor a revision for it, so nothing can say it is the voice a job asked for'
        : voiceRowUnavailableReason(r.row)}`,
    });
  }

  const byName = (a: VoicePickerVoice, b: VoicePickerVoice) =>
    a.label.localeCompare(b.label) || a.voice.localeCompare(b.voice);
  const sections: VoicePickerSection[] = [];
  // Ruling 5: the trained voices' sections first, then the same sections again for the zero-shots.
  for (const kind of ['trained', 'zeroShot'] as const) {
    const zeroShot = kind === 'zeroShot';
    const heading = (label: string) => (zeroShot ? `${ZERO_SHOT_PREFIX}${label}` : label);
    if (shared[kind].length > 0) {
      sections.push({
        label: heading(EVERY_SERVER_HEADING), servers: [...answeringNames], locks: false, zeroShot,
        voices: shared[kind].sort(byName),
      });
    }
    for (const name of answeringNames) {
      const voices = perServer[kind].get(name)!;
      if (voices.length === 0) continue;
      sections.push({
        label: heading(name),
        servers: [name],
        zeroShot,
        /*
         * THE LOCK IS ABOUT CHOICE. With other servers answering, a voice listed only here can render
         * only here — unless the same voice is also available on a third server, which the row's own
         * `servers` says. So the heading warns only when every choosable row in it is this server's alone.
         */
        locks: answeringNames.length > 1
          && voices.some((v) => v.unavailable === null)
          && voices.every((v) => v.unavailable !== null || (v.servers.length === 1 && v.servers[0] === name)),
        voices: voices.sort(byName),
      });
    }
  }

  const missing = inventory.servers.flatMap((entry) => {
    if (entry.state === 'answered') return [];
    return [{
      server: entry.server,
      why: entry.state === 'disabled'
        ? 'switched off in Settings, so its voices are not listed'
        : entry.reason,
    }];
  });

  /*
   * THE ENGINE STRIP: every engine at least one listed row renders on, on a machine whose backend
   * runs it. A strip button that opened an empty list would offer nothing.
   */
  const engines = [...new Set(rows.filter((r) => r.row.backendSupported).map((r) => r.engine))].sort();

  return { sections, engines, missing, complete: inventory.complete, askedAt };
}

/**
 * The whole list, asked of the machines: one `GET /v1/voices` per enabled server, in parallel, per
 * call. NOT cached — the answer changes when a server is switched on, when a voice is pulled and
 * when a machine wakes, and a stale list is the defect this replaces.
 */
export async function narrationVoicePicker(): Promise<VoicePickerDto> {
  const inventory = await readVoiceInventory();
  return buildVoicePicker(inventory, new Date().toISOString());
}
