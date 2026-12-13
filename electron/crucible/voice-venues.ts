/**
 * WHERE A JOB'S VOICE IS — every enabled server's answer about one voice, and what that means for a
 * book that needs it.
 *
 * Owen, 2026-12-13 (BF-16): *"if the user picks a model that isnt available in another crucible
 * server, the queue shouldnt allow the user to start the job on the crucible slot in the queue that
 * doesnt have what it needs to run."* His ruling 5 makes that three answers:
 *
 *  - SERVES — a server whose live row for the id is the job's voice (`sameVoiceIdentity`) and is
 *    available (`voiceRowAvailable`). Only these are candidates for the job.
 *  - WAIT — none serves it right now, but one has it (not loadable yet) or a server that might have
 *    it did not answer. The step waits, with a sentence naming which servers have the voice.
 *  - NOWHERE — every enabled server answered and not one has that voice. That is a misconfiguration
 *    (a voice that left, a saved id no server lists), and the job fails by name.
 *
 * Pure over an inventory, so the venue decision (`venue-decision.ts`), prep's band
 * (`prep-band.ts`) and the queue's admission (`shared/queue/wait-for.ts`) read ONE rule, and a
 * keeper drives it with scripted servers.
 */

import {
  describeVoiceAtServer,
  describeVoiceIdentity,
  voiceAtServer,
  type VoiceAtServer,
  type VoiceIdentity,
} from '../../shared/crucible/voice-identity';
import { readVoiceInventory, type VoiceInventory } from './voice-inventory';

/** What one registered server says about one voice. */
export type VoiceVenueEntry =
  | { readonly server: string; readonly state: 'disabled' }
  | { readonly server: string; readonly state: 'unreachable'; readonly reason: string }
  | { readonly server: string; readonly state: 'answered'; readonly at: VoiceAtServer };

/** The three answers of ruling 5. */
export type VoiceVenueVerdict =
  | { readonly kind: 'serves'; readonly servers: readonly string[] }
  | { readonly kind: 'wait'; readonly line: string }
  | { readonly kind: 'nowhere'; readonly sentence: string };

/** Each registered server's answer about `voice`, read off an inventory already taken. */
export function voiceVenuesFrom(
  inventory: VoiceInventory,
  voice: string,
  identity: VoiceIdentity | undefined,
): VoiceVenueEntry[] {
  return inventory.servers.map((entry): VoiceVenueEntry => {
    if (entry.state === 'disabled') return { server: entry.server, state: 'disabled' };
    if (entry.state === 'unreachable') return { server: entry.server, state: 'unreachable', reason: entry.reason };
    return { server: entry.server, state: 'answered', at: voiceAtServer(entry.voices, voice, identity) };
  });
}

/** Ask every enabled server (one `GET /v1/voices` each, in parallel) where `voice` is. */
export async function readVoiceVenues(
  voice: string,
  identity: VoiceIdentity | undefined,
): Promise<VoiceVenueEntry[]> {
  return voiceVenuesFrom(await readVoiceInventory(), voice, identity);
}

/** "voice "mistborn-drama3" (adapter 071b5888f574)" — the voice as a sentence names it. */
export function describeJobVoice(voice: string, identity: VoiceIdentity | undefined): string {
  return identity === undefined ? `voice "${voice}"` : `voice "${voice}" (${describeVoiceIdentity(identity)})`;
}

/** Ruling 5's three answers for one voice. */
export function voiceVenueVerdict(
  entries: readonly VoiceVenueEntry[],
  voice: string,
  identity: VoiceIdentity | undefined,
): VoiceVenueVerdict {
  const named = describeJobVoice(voice, identity);
  const serving = entries.flatMap((e) => (e.state === 'answered' && e.at.kind === 'serves' ? [e.server] : []));
  if (serving.length > 0) return { kind: 'serves', servers: serving };

  const holders = entries.flatMap((e) => (e.state === 'answered' && e.at.kind === 'unavailable'
    ? [describeVoiceAtServer(e.server, e.at)] : []));
  const silent = entries.flatMap((e) => (e.state === 'unreachable' ? [`${e.server} is not answering`] : []));
  const off = entries.flatMap((e) => (e.state === 'disabled' ? [e.server] : []));
  const lacking = entries.flatMap((e) => (e.state === 'answered' && (e.at.kind === 'absent' || e.at.kind === 'differs')
    ? [describeVoiceAtServer(e.server, e.at)] : []));

  const answered = entries.filter((e) => e.state === 'answered').length;
  // NOWHERE needs evidence: at least one server answered, and nothing that might have it is silent.
  if (holders.length === 0 && silent.length === 0 && answered > 0) {
    return {
      kind: 'nowhere',
      sentence: `No enabled Crucible server has ${named}: ${lacking.join('; ')}`
        + (off.length > 0 ? `. Switched off, so not asked: ${off.join(', ')}` : '')
        + '. Pick a voice again in the narration dialog — the voice is never replaced with another.',
    };
  }
  const said = [...holders, ...silent, ...lacking, ...(off.length > 0 ? [`switched off: ${off.join(', ')}`] : [])];
  return {
    kind: 'wait',
    line: `no server can render ${named} right now${said.length > 0 ? ` — ${said.join('; ')}` : ''}. `
      + 'The book waits for a server that has it.',
  };
}
