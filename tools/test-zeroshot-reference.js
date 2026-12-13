/**
 * THE ZERO-SHOT REFERENCE CLIP, THROUGH BOTH CLIENTS.
 *
 * crucible `docs/PHASE3-TTS.md` §5's 2026-09-14 amendment,
 * docs/EXTENSION-TO-CRUCIBLE-PLAN.md §4b. A `zeroshot` voice is the base
 * weights plus somebody's recording: the weights are the server's, the CLIP is
 * the client's, and it travels with `load-voice` as
 * `params.reference {data, transcript, name}`.
 *
 * Two clients keep two clip stores against ONE voice subject — BookForge's
 * four `zeroshot-*` catalog rows out of
 * `<userData>/runtime/higgs-models/refs/`, and the browser extension's
 * IndexedDB store — so this suite covers both, plus the one module they share.
 *
 *  1. `shared/crucible/voice-reference.ts`, EXECUTED. The checks whose answer
 *     is already in the bytes, refused with the SERVER'S OWN CODES before a
 *     megabyte crosses a tailnet.
 *  2. The EXTENSION, as SOURCE PINS. Its code is a browser bundle (IndexedDB,
 *     `chrome.*`, an offscreen document) and cannot be required from node, so
 *     what is pinned is the same thing `test-extension-option-columns.js`
 *     pins: that the refusal, the picker and the resident-clip read are IN the
 *     source, by name. The behaviour they wrap is section 1's, executed.
 *  3. The APP, against a REAL FAKE CRUCIBLE over a real socket: the four
 *     catalog rows load as `zeroshot` with the catalog's own BOOK-EXACT
 *     transcript on the wire, a checkpoint sends none, and both mismatches are
 *     refused by name before the job is submitted.
 *  4. A TRIPWIRE on the SDK. Both clients read `resident.reference` off
 *     `/v1/activity` with their own `fetch`, because the SDK's activity
 *     shaper builds `resident` out of four named fields and DROPS the rest.
 *     The day it carries the field, this check goes red and says to delete
 *     both readers — the same discipline `test-crucible-settings-seam.js`
 *     applied to the capability route, which expired exactly that way.
 *
 * NO GPU, NO SERVER, NO NETWORK beyond 127.0.0.1.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { skipLine } = require('./keeper-skip.js');

const { REPO, installElectronStub, makeChecker, startFakeCrucible, fakeNamer } =
  require('./fake-crucible.js');

const SHARED = path.join(REPO, 'dist', 'shared', 'crucible', 'voice-reference.js');
if (!fs.existsSync(SHARED)) {
  console.log(skipLine('dist/shared/crucible/voice-reference.js is not built — run npx tsc -p tsconfig.electron.json'));
  process.exit(0);
}

const { userData } = installElectronStub('bf-zeroshot-reference-');

const ref = require(SHARED);
const { check, summary } = makeChecker();

console.log('the zero-shot reference clip');

// ─────────────────────────────────────────────────────────────────────────────
// A WAV, built rather than fixtured — 16-bit mono PCM of the requested length.
// ─────────────────────────────────────────────────────────────────────────────

function wavOf(seconds, sampleRate = 24000) {
  const samples = Math.round(seconds * sampleRate);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);          // PCM fmt chunk size
  buf.writeUInt16LE(1, 20);           // PCM
  buf.writeUInt16LE(1, 22);           // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32);           // block align
  buf.writeUInt16LE(16, 34);          // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples; i += 1) buf.writeInt16LE(((i * 37) % 30000) - 15000, 44 + i * 2);
  return buf;
}

function bytesOf(buf) {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function refusal(fn) {
  try { fn(); } catch (err) { return err; }
  throw new assert.AssertionError({ message: 'nothing was refused' });
}

(async () => {
  // ───────────────────────────────────────────────────────────────────────────
  // 1. The checks a client can make from the bytes — the server's own names
  // ───────────────────────────────────────────────────────────────────────────

  await check('a fifteen-second wav reads its own duration out of the header', () => {
    const facts = ref.readWavFacts(bytesOf(wavOf(15.09)), 'the clip');
    assert.ok(Math.abs(facts.seconds - 15.09) < 0.001, `read ${facts.seconds}s`);
    assert.strictEqual(facts.sampleRate, 24000);
    assert.strictEqual(facts.channels, 1);
    assert.strictEqual(facts.bitsPerSample, 16);
  });

  await check('an mp3 renamed .wav is reference_malformed, not uploaded and refused there', () => {
    const notAWav = Buffer.alloc(2048);
    notAWav.write('ID3', 0, 'ascii');
    const err = refusal(() => ref.refuseUnusableClip(bytesOf(notAWav), 'anything', 'the clip'));
    assert.strictEqual(err.code, 'reference_malformed');
    assert.match(err.message, /RIFF\/WAVE/);
  });

  await check('over narrator\'s 30-second budget is refused, and NOTHING trims it', () => {
    const err = refusal(() => ref.refuseUnusableClip(bytesOf(wavOf(30.5)), 'words', 'the clip'));
    assert.strictEqual(err.code, 'reference_malformed');
    assert.match(err.message, /30/);
    assert.match(err.message, /nothing here trims it/i);
    // The boundary itself is fine: 30.0 s is the cap, not the first refusal.
    assert.doesNotThrow(() => ref.refuseUnusableClip(bytesOf(wavOf(30)), 'words', 'the clip'));
  });

  await check('over 32 MiB is refused BEFORE the header is walked — a gigabyte is never parsed', () => {
    // Not a wav at all: if the size check did not come first this would be
    // refused as "not RIFF/WAVE", which is the wrong sentence for the problem.
    const huge = new Uint8Array(ref.REFERENCE_MAX_BYTES + 1);
    const err = refusal(() => ref.refuseUnusableClip(huge, 'words', 'the clip'));
    assert.strictEqual(err.code, 'reference_malformed');
    assert.match(err.message, /MiB/);
    assert.strictEqual(ref.REFERENCE_MAX_BYTES, 32 * 1024 * 1024);
    assert.strictEqual(ref.REFERENCE_MAX_SECONDS, 30.0);
  });

  await check('a blank transcript is refused, and the refusal says WHY it matters', () => {
    const err = refusal(() => ref.refuseUnusableClip(bytesOf(wavOf(15)), '   \n', 'the clip'));
    assert.strictEqual(err.code, 'reference_malformed');
    assert.match(err.message, /book-exact/);
    assert.match(err.message, /never an ASR guess/);
    assert.match(err.message, /reported as success/);
  });

  await check('the encoding is strict base64 — no data: prefix, no whitespace, byte-exact', () => {
    const wav = wavOf(0.01);
    const encoded = ref.encodeReferenceData(bytesOf(wav));
    assert.ok(!encoded.startsWith('data:'), 'a data: prefix is a refusal on the wire, not a habit');
    assert.ok(!/\s/.test(encoded), 'a pasted newline is `reference_malformed`');
    assert.match(encoded, /^[A-Za-z0-9+/]+={0,2}$/);
    // The server hashes the DECODED audio, so this has to agree with every
    // other base64 in the world byte for byte — including the three padding
    // cases, which is where a hand-rolled encoder goes wrong.
    for (const len of [1, 2, 3, 4, 5, 6, 7, 255, 1024]) {
      const slice = wav.subarray(0, len);
      assert.strictEqual(ref.encodeReferenceData(bytesOf(slice)), slice.toString('base64'),
        `base64 of ${len} bytes disagrees with Node's`);
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. The extension — source pins, because its code is a browser bundle
  // ───────────────────────────────────────────────────────────────────────────

  const src = (file) => fs.readFileSync(path.join(REPO, 'extension', file), 'utf-8');
  const offscreenTs = src(path.join('src', 'offscreen.ts'));
  const clipsTs = src(path.join('src', 'clips.ts'));
  const crucibleTs = src(path.join('src', 'crucible.ts'));
  const popupTs = src(path.join('src', 'popup.ts'));
  const optionsTs = src(path.join('src', 'options.ts'));
  const optionsHtml = src(path.join('static', 'options.html'));
  const popupHtml = src(path.join('static', 'popup.html'));

  await check('EXTENSION: a reference-needing voice with no clip is refused reference_required', () => {
    assert.match(offscreenTs, /row\?\.needsReference === true/,
      'the decision is the ROW\'s `needsReference`, never guessed from the voice id');
    assert.match(offscreenTs, /reference_required: "\$\{voice\}" is cloned from a recording/,
      'the refusal does not use the server\'s own word for it');
    // And it refuses BEFORE the job: the load call must not be reachable with
    // a needed-but-missing reference.
    const refuseAt = offscreenTs.indexOf('reference_required: "${voice}"');
    const loadAt = offscreenTs.indexOf('await loadVoiceJob(');
    assert.ok(refuseAt > 0 && loadAt > refuseAt,
      'the reference_required refusal does not precede the load-voice job');
  });

  await check('EXTENSION: the clip store runs the shared checks before a byte is stored', () => {
    assert.match(clipsTs, /from '\.\.\/\.\.\/shared\/crucible\/voice-reference'/,
      'the extension has its own copy of the checks instead of the shared module');
    assert.match(clipsTs, /refuseUnusableClip\(input\.bytes/, 'addClip stores without checking');
    // And on the way OUT as well: a clip stored by an older build, or one
    // edited into blankness, is refused here rather than on the wire.
    assert.match(clipsTs, /export async function referenceFor[\s\S]*?refuseUnusableClip\(/,
      'referenceFor trusts whatever is in the store');
  });

  await check('EXTENSION: the clip travels in loadVoice(voice, {reference}), and null is a real answer', () => {
    assert.match(crucibleTs, /client\.loadVoice\(voice, \{ reference \}\)/);
    assert.match(crucibleTs, /reference === null[\s\S]{0,80}client\.loadVoice\(voice\)/,
      'a checkpoint load sends something instead of nothing');
  });

  await check('EXTENSION: the server\'s reference_malformed is surfaced VERBATIM', () => {
    const at = crucibleTs.indexOf("err.code === 'reference_malformed'");
    assert.ok(at > 0, 'the extension does not name reference_malformed at all');
    const body = crucibleTs.slice(at, at + 600);
    assert.match(body, /VERBATIM/, 'the intent is not stated where the next reader will see it');
    assert.match(body, /return `\$\{at\}: \$\{err\.serverMessage\}`/,
      'the server\'s own sentence is reworded instead of passed through');
    for (const code of ['reference_required', 'reference_not_allowed']) {
      assert.ok(crucibleTs.includes(`err.code === '${code}'`), `${code} has no sentence`);
    }
  });

  await check('EXTENSION: the popup picks a clip under the voice, and shows the RESIDENT one', () => {
    assert.match(popupHtml, /id="clipRow"/, 'there is no clip row in the popup markup');
    assert.match(popupTs, /row\?\.needsReference === true/,
      'the picker is shown by something other than the row\'s own fact');
    assert.match(popupTs, /cmd: 'set-clip'/, 'picking a clip reaches nothing');
    assert.match(popupTs, /cloned from "\$\{engine\.residentClip\}"/,
      'the popup does not say WHICH clip is on the card');
    assert.match(popupTs, /residentClipNote/,
      'a server that could not be asked reads as "no clip", which would be a lie');
  });

  await check('EXTENSION: Options takes a WAV, a name and a REQUIRED transcript', () => {
    assert.match(optionsHtml, /Zero-shot clips/);
    assert.match(optionsHtml, /id="clipFile"[^>]*accept="audio\/wav,\.wav"/);
    assert.match(optionsHtml, /id="clipTranscript"/);
    assert.match(optionsHtml, /book-exact text it says/,
      'the page does not say the transcript must be the book\'s own words');
    assert.match(optionsTs, /addClip\(\{[\s\S]{0,200}transcript: clipTranscriptEl\.value/,
      'the transcript textarea is not what is stored');
    // The transcript is TYPED, never derived: no ASR call, no recogniser, no
    // "guess it for me" button anywhere in the page that takes the clip.
    assert.ok(!/whisper|SpeechRecognition|transcribe\(/i.test(optionsTs),
      'something in the Options page derives a transcript — it is never derived');
  });

  /*
   * 3. THE APP'S HALF STOOD HERE: the four catalog zero-shots (`zeroshot-*`), their clips under
   * `<userData>/runtime/higgs-models/refs/`, and `probe.ts`'s `loadHiggsVoiceOn` / `residentClipOn`.
   * All gone with BookForge's voice catalog (BF-16, 2026-12-13): the app lists no voice that needs a
   * reference from the request, and a "use my own clip" option is a later story.
   */

  // ───────────────────────────────────────────────────────────────────────────
  // 4. THE SDK TRIPWIRE — delete both raw readers the day this goes red
  // ───────────────────────────────────────────────────────────────────────────

  await check('TRIPWIRE: the SDK still drops resident.reference from /v1/activity', () => {
    /*
     * THIS ASSERTS A GAP, DELIBERATELY, AND IT EXPIRES.
     *
     * PHASE3-TTS.md §5's amendment puts `reference: {name, sha256, seconds}`
     * on `/v1/activity`'s `resident` block. The SDK's activity reader
     * builds `resident` out of four named fields and drops everything else, so
     * the extension reads that one field with its own `fetch`:
     * `extension/src/crucible.ts`'s `residentClipOf`. (The app's twin,
     * `probe.ts`'s `residentClipOn`, went with the catalog zero-shots in BF-16.)
     *
     * It is not a second opinion — it reads ONE field the SDK does not model
     * and takes everything else from `activity()`.
     *
     * WHEN THIS GOES RED, NOTHING HAS REGRESSED — IT IS THE FIX ARRIVING.
     * Delete the reader, take the clip from `activity().resident.reference`,
     * and delete this check. (`test-crucible-settings-seam.js`'s capability
     * tripwire expired exactly this way on 2026-09-14.)
     */
    const sdk = fs.readFileSync(
      path.join(REPO, 'node_modules', '@crucible', 'client', 'dist', 'esm', 'client.js'), 'utf-8');
    const at = sdk.indexOf("nullableObject(body, 'resident', 'activity')");
    assert.ok(at > 0, 'the SDK\'s activity reader has moved — re-read it before trusting this');
    const shaper = sdk.slice(at, at + 1400);
    assert.ok(!/reference/.test(shaper),
      'THE SDK NOW CARRIES resident.reference — which is what this check was waiting for.\n'
      + '        Delete extension/src/crucible.ts\'s `residentClipOf`, read the clip from\n'
      + '        `activity().resident.reference`, and delete this check.');

    // The other half of the gap, stated so a reader of one is not surprised by
    // the other: the load job's `done` DOES reach us through the SDK, in
    // `DoneData.extra`, which carries every unmodelled key verbatim.
    const types = fs.readFileSync(
      path.join(REPO, 'node_modules', '@crucible', 'client', 'dist', 'esm', 'types.d.ts'), 'utf-8');
    assert.match(types, /readonly needsReference: boolean;/,
      'VoiceInfo lost needsReference — the pickers have nothing to ask');
    assert.match(types, /export interface VoiceReference/,
      'the SDK no longer models the reference clip at all');
    assert.match(types, /readonly extra: Readonly<Record<string, unknown>>;/,
      'DoneData lost `extra`, which is how the load\'s own resident clip reaches us');
  });

  summary('zero-shot reference');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
