/**
 * The player's PCM arithmetic, at the rate of the audio being handled.
 *
 * ── Why the rate is an argument everywhere ──────────────────────────────────
 *
 * The player used to be built around one constant, `SAMPLE_RATE = 24000`, and
 * refused any session at another rate — correct while every voice in the
 * catalog was a Higgs voice at 24 kHz, and the reason a Drama 3 voice could not
 * be read at all (Owen, 2026-12-13: "i picked deathstalker drama 3 and hit
 * start. looks like it loaded into memory, but then left memory almost
 * immediately, and wont play"). Drama 3 renders at 44100 Hz
 * (`crucible_higgs/engine/drama3/served.py`), the session said so, and the
 * player closed the session and unloaded the voice rather than play it at 0.54x.
 *
 * Every Crucible session states its own rate (`TtsStreamSession.sampleRate`,
 * repeated on every chunk by `shared/listen-client/crucible-rows.ts`). So the
 * rate travels WITH the audio: a player `Session` is born at its stream's rate,
 * a cache entry records the rate it was rendered at, and every byte↔seconds
 * conversion and every WAV header reads the rate of the PCM in hand. There is
 * no default to fall back to, because a wrong rate is not a degraded read — it
 * is the wrong speed and the wrong pitch, heard as a broken model.
 *
 * Pure: no DOM, no `chrome.*`, so `tools/test-extension-pcm-rate.js` runs it.
 */

/** PCM16 mono: two bytes per sample, one channel. The player's only format. */
export const PCM_BYTES_PER_SAMPLE = 2;

/**
 * Why the player cannot play audio at `sampleRate`, or null when it can.
 *
 * The player can play any positive whole number of samples per second: the
 * rate goes into the WAV header and the browser's decoder does the rest. What
 * it cannot do is play a rate that is missing, fractional, zero or negative —
 * a header with one of those is either rejected by the decoder or plays at a
 * speed nobody chose. `who` names the voice and server for the sentence.
 */
export function playableRateRefusal(sampleRate: unknown, who: string): string | null {
  if (typeof sampleRate === 'number' && Number.isInteger(sampleRate) && sampleRate > 0) return null;
  return `${who} states a sample rate of ${String(sampleRate)}, which is not a positive whole `
    + 'number of samples per second. This player writes the rate into every WAV it plays and '
    + 'has no rate of its own to assume instead, so it refuses to read rather than play at a '
    + 'speed nobody chose.';
}

/** Bytes per second of PCM16 mono at `sampleRate`. */
export function pcmBytesPerSecond(sampleRate: number): number {
  return sampleRate * PCM_BYTES_PER_SAMPLE;
}

/** How long `bytes` of PCM16 mono at `sampleRate` plays for. */
export function pcmSeconds(bytes: number, sampleRate: number): number {
  return bytes / pcmBytesPerSecond(sampleRate);
}

/**
 * The 44-byte RIFF/WAVE header for `dataBytes` of PCM16 mono at `sampleRate`.
 *
 * The rate is written twice — the sample rate at offset 24 and the byte rate at
 * offset 28 — and both come from the argument. They used to be the literal
 * 24000 and the constant 48000, which is what made the player 24 kHz-only.
 */
export function wavHeader(dataBytes: number, sampleRate: number): ArrayBuffer {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true);
  w(8, 'WAVE'); w(12, 'fmt ');
  view.setUint32(16, 16, true);                          // fmt chunk size
  view.setUint16(20, 1, true);                           // PCM
  view.setUint16(22, 1, true);                           // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, pcmBytesPerSecond(sampleRate), true);
  view.setUint16(32, PCM_BYTES_PER_SAMPLE, true);        // block align
  view.setUint16(34, 16, true);                          // bits per sample
  w(36, 'data'); view.setUint32(40, dataBytes, true);
  return header;
}
