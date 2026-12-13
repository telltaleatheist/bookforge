/**
 * DOES THIS VOICE HAVE A STORED ANCHOR CLIP ON THIS SERVER: the question History "Automatic"
 * asks of the server that renders (BF-17).
 *
 * The voice's GET /v1/voices row carries `anchor` (seconds, sha256, transcript preview) when a clip
 * is stored (`crucible voices set-anchor`, PUT /v1/voices/{id}/anchor), and null when none is.
 * Read through the SDK's `VoiceInfo.anchor` since BookForge adopted @crucible/client 3.11.84.
 */

import { crucibleClientFor, CRUCIBLE_CLIENT_NAME } from './servers';

/** The stored anchor clip's summary as the server states it. */
export interface VoiceAnchor {
  readonly seconds: number | null;
  readonly sha256: string | null;
}

/** `null` when the voice has no stored anchor clip on `server`. Throws when the server cannot say. */
export async function voiceAnchorOn(server: string, voice: string): Promise<VoiceAnchor | null> {
  const client = await crucibleClientFor(server, CRUCIBLE_CLIENT_NAME);
  const row = (await client.voices()).find((v) => v.id === voice);
  if (!row) throw new Error(`crucible "${server}" has no voice "${voice}".`);
  return row.anchor === null ? null : { seconds: row.anchor.seconds, sha256: row.anchor.sha256 };
}
