/**
 * DOES THIS VOICE HAVE A STORED ANCHOR CLIP ON THIS SERVER — the question History "Automatic"
 * asks of the server that renders (BF-17).
 *
 * Crucible 3.11.79: `crucible voices set-anchor <voice> <wav> --text "..."` stores one real
 * recording of the narrator, and GET /v1/voices then carries an `anchor` object on that voice's
 * row (seconds, sha256, transcript_preview). A row with no stored clip carries `anchor: null` or
 * no key at all (a server before 3.11.79), and both are "no clip": Automatic renders it "none".
 *
 * The pinned SDK (@crucible/client 2.0.40) drops fields it does not model and has no `anchor`, so
 * this speaks the documented wire for that one field, the way `probe.ts residentClipOn` does. It
 * goes when BookForge adopts an SDK that models it (BF-11).
 */

import { crucibleClientFor, getServer, CRUCIBLE_CLIENT_NAME } from './servers';

/** The stored anchor clip's summary as the server states it. */
export interface VoiceAnchor {
  readonly seconds: number | null;
  readonly sha256: string | null;
}

/** `null` when the voice has no stored anchor clip on `server`. Throws when the server cannot say. */
export async function voiceAnchorOn(server: string, voice: string): Promise<VoiceAnchor | null> {
  const registered = getServer(server);
  const client = await crucibleClientFor(server, CRUCIBLE_CLIENT_NAME);
  const response = await fetch(`${client.url}/v1/voices`, {
    method: 'GET',
    headers: {
      ...(registered.token === null ? {} : { Authorization: `Bearer ${registered.token}` }),
      'X-Crucible-Api': '1',
    },
  });
  if (!response.ok) {
    throw new Error(`crucible "${server}" answered HTTP ${response.status} for /v1/voices, so whether `
      + `voice "${voice}" has an anchor clip (History: Automatic) cannot be read.`);
  }
  const body = await response.json() as unknown;
  const rows = Array.isArray(body) ? body
    : (body && typeof body === 'object' && Array.isArray((body as { voices?: unknown }).voices))
      ? (body as { voices: unknown[] }).voices : null;
  if (rows === null) {
    throw new Error(`crucible "${server}"'s /v1/voices is not a list of voices, so whether "${voice}" has an anchor clip cannot be read.`);
  }
  const row = rows.find((r) => r && typeof r === 'object' && (r as { id?: unknown }).id === voice) as
    { anchor?: unknown } | undefined;
  if (!row) throw new Error(`crucible "${server}" has no voice "${voice}".`);
  const anchor = row.anchor;
  if (anchor === null || anchor === undefined) return null;
  if (typeof anchor !== 'object') {
    throw new Error(`crucible "${server}" reported voice "${voice}"'s anchor as ${JSON.stringify(anchor)}, not an object.`);
  }
  const a = anchor as { seconds?: unknown; sha256?: unknown };
  return {
    seconds: typeof a.seconds === 'number' ? a.seconds : null,
    sha256: typeof a.sha256 === 'string' ? a.sha256 : null,
  };
}
