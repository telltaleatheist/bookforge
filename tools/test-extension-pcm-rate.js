#!/usr/bin/env node
/**
 * THE READER EXTENSION PLAYS EACH VOICE AT ITS OWN SAMPLE RATE.
 *
 *   node tools/test-extension-pcm-rate.js
 *
 * ── The defect this exists for ──────────────────────────────────────────────
 *
 * Owen, 2026-12-13: "i picked deathstalker drama 3 and hit start. looks like it
 * loaded into memory, but then left memory almost immediately, and wont play."
 * The Mac Crucible's log showed the stream open, the voice load, three warm-up
 * chunks — and then the extension DELETE the stream, and the voice unload. The
 * player was built around `SAMPLE_RATE = 24000` (Higgs), Drama 3 streams at
 * 44100 Hz, and `offscreen.ts` refused every session at another rate.
 *
 * The rate travels with the audio now: `extension/src/pcm.ts` does the player's
 * byte↔seconds arithmetic and writes its WAV header at the rate it is handed,
 * and `offscreen.ts` hands it the rate of the session, cache entry or chunk in
 * hand. This EXECUTES `pcm.ts` (bundled to CJS, the pattern
 * `tools/test-extension-voice-band.js` uses) and checks that no 24 kHz constant
 * is left in the player for the arithmetic to drift back to.
 *
 * The player's `Session` class (the gap and boundary math at 44.1 kHz) is run
 * by `tools/test-listen-gap-realized.js`, which already lifts it out of
 * `offscreen.ts`.
 *
 * NO GPU, NO SERVER, NO NETWORK.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const EXT = path.join(REPO, 'extension');

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${err.message.split('\n').join('\n        ')}`);
  }
}

/** Bundle pcm.ts to CJS so this runs it, rather than a copy of its logic. */
async function loadPcm() {
  const esbuild = require(path.join(EXT, 'node_modules/esbuild'));
  const out = path.join(os.tmpdir(), `bfr-pcm-${process.pid}.cjs`);
  await esbuild.build({
    entryPoints: [path.join(EXT, 'src/pcm.ts')],
    outfile: out,
    bundle: true,
    format: 'cjs',
    platform: 'node',
  });
  const loaded = require(out);
  fs.unlinkSync(out);
  return loaded;
}

/** Source with comments removed: the absence checks are about code. */
function code(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

async function main() {
  console.log('extension player: each voice at its own sample rate');
  const pcm = await loadPcm();

  // ── 1. The WAV header carries the rate it is given ────────────────────────

  for (const [who, rate] of [['Higgs', 24000], ['Drama 3', 44100]]) {
    check(`a ${who} block's WAV header says ${rate} Hz, and its byte rate follows`, () => {
      const dataBytes = rate * 2 * 3;   // 3 s
      const view = new DataView(pcm.wavHeader(dataBytes, rate));
      assert.strictEqual(view.byteLength, 44);
      assert.strictEqual(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), 'RIFF');
      assert.strictEqual(view.getUint32(4, true), 36 + dataBytes);
      assert.strictEqual(view.getUint16(20, true), 1, 'PCM');
      assert.strictEqual(view.getUint16(22, true), 1, 'mono');
      assert.strictEqual(view.getUint32(24, true), rate, 'the sample rate field');
      assert.strictEqual(view.getUint32(28, true), rate * 2, 'the byte rate field');
      assert.strictEqual(view.getUint16(32, true), 2, 'block align');
      assert.strictEqual(view.getUint16(34, true), 16, 'bits per sample');
      assert.strictEqual(view.getUint32(40, true), dataBytes);
    });
  }

  // ── 2. Bytes and seconds, at the rate in hand ─────────────────────────────

  check('one second is 48,000 bytes of a 24 kHz voice and 88,200 of a 44.1 kHz one', () => {
    assert.strictEqual(pcm.pcmBytesPerSecond(24000), 48000);
    assert.strictEqual(pcm.pcmBytesPerSecond(44100), 88200);
  });

  check('the same bytes are a different length at a different rate', () => {
    assert.strictEqual(pcm.pcmSeconds(88200, 44100), 1);
    assert.strictEqual(pcm.pcmSeconds(88200, 24000), 1.8375);
  });

  check('fast-start and resume thresholds in seconds become bytes at the stream\'s rate', () => {
    // FAST_START_MIN_SECONDS = 1.0, RESUME_MIN_SECONDS = 4 in offscreen.ts.
    assert.strictEqual(1.0 * pcm.pcmBytesPerSecond(44100), 88200);
    assert.strictEqual(4 * pcm.pcmBytesPerSecond(44100), 352800);
  });

  // ── 3. What is still refused, and how ─────────────────────────────────────

  check('a positive whole rate is playable — 24 kHz, 44.1 kHz and anything else', () => {
    for (const rate of [8000, 16000, 22050, 24000, 44100, 48000]) {
      assert.strictEqual(pcm.playableRateRefusal(rate, 'v'), null, `${rate} Hz was refused`);
    }
  });

  check('a rate no WAV can carry is refused in a sentence naming who stated it', () => {
    for (const rate of [0, -24000, 44100.5, NaN, undefined, null, '44100']) {
      const why = pcm.playableRateRefusal(rate, 'Voice "deathstalker-drama3" on Crucible "mac"');
      assert.ok(why !== null, `${String(rate)} was accepted`);
      assert.ok(/deathstalker-drama3/.test(why) && /"mac"/.test(why), 'the refusal must name voice and server');
      assert.ok(/sample rate/.test(why));
    }
  });

  // ── 4. No 24 kHz constant left for the player to drift back to ────────────

  check('offscreen.ts has no SAMPLE_RATE / BYTES_PER_SECOND constant and no literal 24000', () => {
    const src = code(fs.readFileSync(path.join(EXT, 'src', 'offscreen.ts'), 'utf8'));
    for (const [what, re] of [
      ['SAMPLE_RATE', /\bSAMPLE_RATE\b/],
      ['BYTES_PER_SECOND', /\bBYTES_PER_SECOND\b/],
      ['24000', /\b24000\b/],
      // (No 48000 check: `recSampleRate = 48000` is the TAB RECORDER's capture
      // rate before its AudioContext reports the real one — not speech.)
    ]) {
      assert.ok(!re.test(src), `offscreen.ts code still names ${what}: the player's rate is the `
        + 'rate of the audio in hand (session, cache entry or chunk), never a constant.');
    }
  });

  check('protocol.ts no longer exports a player sample rate', () => {
    const src = code(fs.readFileSync(path.join(EXT, 'src', 'protocol.ts'), 'utf8'));
    assert.ok(!/export const (SAMPLE_RATE|BYTES_PER_SECOND)\b/.test(src));
  });

  check('a cache entry records its rate and is looked up AT a rate', () => {
    const src = code(fs.readFileSync(path.join(EXT, 'src', 'offscreen.ts'), 'utf8'));
    assert.ok(/interface CacheEntry \{[^}]*\bsampleRate: number;/.test(src),
      'CacheEntry must record the rate its audio was rendered at');
    assert.ok(!/\bcacheGet\(/.test(src), 'a cache read that ignores the rate is back');
    assert.ok(/\bcacheGetAt\(key, sampleRate\)/.test(src));
  });

  console.log(failures === 0
    ? '\nEach voice plays at its own rate.'
    : `\n${failures} check(s) FAILED.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
