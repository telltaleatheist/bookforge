/**
 * WHICH MACHINES CAN SPEAK WHICH VOICE — asked of the machines, not of this disk.
 *
 * ── The defect this file is ────────────────────────────────────────────────
 *
 * `higgs-models.ts`'s `higgsVoiceUnavailableReason` is titled *"why this voice
 * cannot render on THIS MACHINE"*, and that was the right question exactly as
 * long as this machine was the one that rendered. It is not any more. A render
 * goes to a Crucible engine — the 3090 Ti inside WSL, the M1 Ultra across the
 * tailnet — and on Owen's PC the Windows process is an ORCHESTRATOR that speaks
 * no word of any book. So the picker was answering about a machine with no
 * stake in the answer, and it was wrong in BOTH directions:
 *
 *   - a voice staged on the engine but absent from this box's `userData` was
 *     greyed out as "not on this machine" though it would have rendered;
 *   - a voice on this box's disk that the engine lacks was offered, and refused
 *     mid-render — which is the "offered then refused" pair that function's own
 *     header says it exists to prevent.
 *
 * The zero-shot clones are where it bit hardest, because their reference clips
 * are the artifact being stat'd, but nothing about the defect is specific to
 * them.
 *
 * ── Why the server's answer is the only one worth having ───────────────────
 *
 * `GET /v1/voices` already carries `loadable` and, when it is false, `reason`
 * — the SDK's own contract is that *"a row that is not loadable and does not
 * say why is a protocol error, because the operator cannot tell whether to pull
 * weights, install an env, free the card, or go to the other host."* That is
 * strictly more than a local `stat` can know, it is in the words of the machine
 * that will refuse, and it is the same read `voice-band.ts` already makes for
 * chunk packing. One authority, asked once.
 *
 * ── The rule that makes an absent server safe ──────────────────────────────
 *
 * Owen's ruling, 2026-09-15: a voice only one server serves LOCKS the venue to
 * that server. That turns "did the Mac answer?" into a ROUTING decision, which
 * is why this module refuses to let silence look like an answer.
 *
 * A server that is asleep, unreachable or switched off contributes NO voices —
 * and if that counted as "it does not have this voice", a voice both machines
 * serve would present as 3090-only the moment the Mac slept, and the lock would
 * pin a book to the PC without anyone choosing that. So:
 *
 *   **Only servers that ANSWERED are in a voice's server set.** A server that
 *   did not answer is carried as its own state, named, and every consumer that
 *   derives a lock has to reckon with {@link VoiceInventory.complete} being
 *   false rather than reading a partial inventory as a whole one.
 *
 * A DISABLED server is not queried at all. The operator switched it off; a
 * network round trip to prove what they already said would be slower and no
 * more true. It is still REPORTED, because a machine the operator owns should
 * not vanish from the list they use to reason about their own hardware.
 */

import { CrucibleUnreachable } from '@crucible/client';
import type { CrucibleClient, VoiceInfo } from '@crucible/client';
import { crucibleClientFor, CRUCIBLE_CLIENT_NAME } from './servers';
import { readRouting } from './routing';
import { CrucibleRenderRefused, describeCrucibleRefusal } from './render';

/**
 * One voice as ONE server reports it. The server's words, not a translation.
 *
 * Since BF-16 these rows ARE the narration catalog: BookForge lists what the servers report and
 * nothing else (Owen, 2026-12-11). So the row carries every fact the picker groups on — the identity
 * (`adapter`, `revision`; `shared/crucible/voice-identity.ts`), availability (`backendSupported`,
 * `installed`, `loadable` and the server's `reason`) and whether it wants a clip from the request.
 */
export interface InventoryVoice {
  readonly id: string;
  /** Crucible's `display`: what the row is called in front of a person. */
  readonly display: string;
  /** Can this server render it right now, per the server. */
  readonly loadable: boolean;
  /** The server's own sentence when `loadable` is false; `null` when it is true. */
  readonly reason: string | null;
  /** Whether the voice is on this server's disk. */
  readonly installed: boolean;
  /**
   * WHICH OF NARRATOR'S ENGINES SERVES IT, in narrator's spelling (`higgs-v3`, `drama3`). A row
   * naming an engine BookForge does not narrate is not listed (`narratedEngineOf`).
   */
  readonly narratorEngine: string | null;
  /**
   * The voice clones from a clip the REQUEST carries (`zeroshot`, `drama3-zeroshot`). Not listed:
   * a "use my own clip" option is a later story (Owen's ruling 2).
   */
  readonly needsReference: boolean;
  /**
   * False when this MACHINE cannot run the voice's engine at all. Unlike `loadable`, this is about
   * the arm, not the artifact.
   */
  readonly backendSupported: boolean;
  /** The LoRA adapter (sha12) this voice runs, or null. Half of its identity. */
  readonly adapter: string | null;
  /** The voice's revision. Its identity when there is no adapter and no hosted clip. */
  readonly revision: string | null;
  /** Crucible's kind (checkpoint, token, zeroshot). A hosted zero-shot's identity is its clip. */
  readonly kind: string | null;
  /** The stored anchor / zero-shot clip, or null. */
  readonly anchor: { readonly sha256: string } | null;
}

/**
 * What one server contributed.
 *
 * Three states and not two, because "no voices" has three different causes and
 * collapsing them is how a sleeping Mac reroutes a book (see the header).
 */
export type ServerVoices =
  | { readonly server: string; readonly state: 'answered'; readonly voices: readonly InventoryVoice[] }
  | { readonly server: string; readonly state: 'unreachable'; readonly reason: string }
  | { readonly server: string; readonly state: 'disabled' };

/** Every registered server's answer, taken together. */
export interface VoiceInventory {
  readonly servers: readonly ServerVoices[];
  /**
   * TRUE ONLY WHEN EVERY REGISTERED SERVER ANSWERED.
   *
   * The flag a lock has to respect. False means some machine's voices are
   * unknown, so a voice that looks unique here may not be — and a UI that draws
   * a lock from an incomplete inventory must say so rather than presenting a
   * guess as a constraint.
   */
  readonly complete: boolean;
}

/**
 * Ask every registered server what it can speak.
 *
 * In parallel, because these are independent machines and asking them in turn
 * makes the picker as slow as the slowest one. One `GET /v1/voices` each — the
 * same call `voice-band.ts` makes per render — and no retries: a server that
 * did not answer this question is reported as not having answered it, which is
 * the fact the caller needs, rather than being asked again until it agrees.
 *
 * A SERVER THAT DID NOT ANSWER IS DESCRIBED IN THIS MODULE'S VOCABULARY and not
 * in the render's — see the catch below. Nothing is rendering when this is
 * asked, so a sentence about a render that will not be retried names a failure
 * that has not happened.
 *
 * BOTH INPUTS ARE PARAMETERS WITH THE REAL DOORS AS THEIR DEFAULTS, which is
 * the discipline `Routing` already states about itself: *"This class never asks
 * the registry itself, so a keeper drives it with a scripted server set and the
 * module-level doors below bind it to the real one."* The rule this module
 * exists to hold — that silence from a server is never read as an answer —
 * cannot be tested at all if reaching it requires a real tailnet.
 */
export async function readVoiceInventory(
  ranked: readonly { readonly name: string; readonly enabled: boolean }[] = readRouting().ranked,
  clientFor: (server: string) => Pick<CrucibleClient, 'voices'> | Promise<Pick<CrucibleClient, 'voices'>> =
    (server) => crucibleClientFor(server, CRUCIBLE_CLIENT_NAME),
): Promise<VoiceInventory> {
  const servers = await Promise.all(ranked.map(async (row): Promise<ServerVoices> => {
    if (!row.enabled) return { server: row.name, state: 'disabled' };
    let rows: readonly VoiceInfo[];
    try {
      rows = await (await clientFor(row.name)).voices();
    } catch (err) {
      /*
       * A SERVER'S REFUSAL BECOMES A STATE; OUR OWN BUG DOES NOT.
       *
       * `describeCrucibleRefusal` turns each of the SDK's error types into a
       * sentence naming the server and returns anything else UNCHANGED, on its
       * own stated grounds: *"an unexpected exception is not a refusal and
       * dressing it as one loses where it came from."*
       *
       * So the two are kept apart here. A `CrucibleRenderRefused` is a fact
       * about that machine and belongs in its row. Anything else is a defect in
       * this client, and recording it as "M1 Ultra — unreachable" would put our
       * bug in front of the operator wearing the Mac's name, which is the
       * name-the-wrong-cause shape this module exists to avoid. It is rethrown:
       * the picker fails loudly rather than quietly listing fewer machines.
       *
       * ── ...BUT THE INVENTORY SPEAKS IN ITS OWN WORDS ─────────────────────
       *
       * `describeCrucibleRefusal` is the RENDER's vocabulary, and for an
       * unreachable server it ends *"A render is not retried here — start the
       * server and queue the book again, or pick another one."* That sentence
       * is true of a render. Here it is read at a moment when nothing is
       * rendering — the narration modal listing which machines answered before
       * a book has been sent anywhere — and an operator who opened a picker was
       * told a render had failed. Owen read it as fatal, 2026-09-18.
       *
       * So the ONE kind this module has its own thing to say about is answered
       * from the SDK error's own fields instead: a machine that is not
       * answering contributes no voices and receives no book, which is the
       * whole consequence at this moment and is not a failure of anything. The
       * other kinds — auth, version, not-a-crucible, protocol — keep the shared
       * sentence: each of those is a real misconfiguration the operator has to
       * fix before ANY door works, and there is nothing picker-specific to add.
       */
      /*
       * IT DOES NOT SAY THE NAME. Its one reader is the picker's `missing[].why`,
       * and the modal draws that as `{{ m.server }} — {{ m.why }}` — so a reason
       * opening with the server's own name prints it twice. The shared sentence
       * does exactly that today (`"<name>" (<url>) could not be reached…`), which
       * is half of why the line read as a wall of error rather than a status.
       */
      if (err instanceof CrucibleUnreachable) {
        return {
          server: row.name,
          state: 'unreachable',
          reason: 'not answering, so its voices are not listed and no book is sent there until '
            + `it answers. ${err.message}`,
        };
      }
      const described = describeCrucibleRefusal(err, row.name);
      if (!(described instanceof CrucibleRenderRefused)) throw err;
      return { server: row.name, state: 'unreachable', reason: described.message };
    }
    return {
      server: row.name,
      state: 'answered',
      voices: rows.map((v) => ({
        id: v.id,
        display: v.display,
        loadable: v.loadable,
        reason: v.reason,
        installed: v.installed,
        narratorEngine: v.narratorEngine,
        needsReference: v.needsReference,
        backendSupported: v.backendSupported,
        adapter: v.adapter,
        revision: v.revision,
        kind: v.kind,
        anchor: v.anchor === null ? null : { sha256: v.anchor.sha256 },
      })),
    };
  }));
  return { servers, complete: servers.every((s) => s.state === 'answered') };
}

