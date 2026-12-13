#!/usr/bin/env node
/**
 * Tests for THE HIGGS ENGINE OPTION — the engine-id model, and the wiring that keeps a retired
 * engine or a second voice door from reaching a render.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-higgs-engine.js
 *
 * Since BF-16 (2026-12-13) BookForge keeps NO voice catalog: `electron/higgs-models.ts` and
 * `electron/data/higgs-models.json` are gone, and a voice is a Crucible id the servers report on
 * GET /v1/voices. Every check that was about that catalog (its kinds, per-arm checkpoint paths,
 * reference clips, sampling mirror, licence fields, the render override) went with it; the voice
 * rules now live in `tools/test-voice-picker-sections.js` and `tools/test-voice-venue-filter.js`.
 *
 * What is left is pure functions and source agreements: no GPU, no WSL, no Electron main loop.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const DIST = path.join(REPO, 'dist', 'electron');

if (!fs.existsSync(path.join(REPO, 'dist', 'shared', 'tts', 'engine-caps.js'))) {
  console.error('Compile first: npx tsc -p tsconfig.electron.json');
  process.exit(1);
}

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}\n      ${err && err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. The engine-id model
// ─────────────────────────────────────────────────────────────────────────────
const caps = require(path.join(REPO, 'dist', 'shared', 'tts', 'engine-caps.js'));

console.log('engine ids');

check('higgs and drama3 are the runnable set — the whole of it', () => {
  // Was `['orpheus', 'higgs']` until 2026-09-14. Owen ruled Orpheus deprecated on
  // that date ("higgs is the frontier") and this is the line the ruling had to
  // reach: `SELECTABLE_ORDER` IS the narration picker, so for as long as it said
  // `orpheus` first, the narrate modal went on offering Orpheus ahead of Higgs
  // whatever the docs said.
  // Fish Audio Drama 3 joined on 2026-12-08, beside Higgs.
  assert.deepStrictEqual([...caps.narrationEngineOrder()], ['higgs', 'drama3']);
});

check('every runnable engine has retired === null', () => {
  for (const id of caps.narrationEngineOrder()) {
    assert.strictEqual(caps.TTS_ENGINES[id].retired, null, `${id} is in the order but marked retired`);
  }
});

check('xtts still LOADS — a legacy record must not become unknown', () => {
  // The whole point of keeping the id in TTS_ENGINES. A record written before
  // the retirement has to resolve to something displayable.
  assert.strictEqual(caps.isTtsEngine('xtts'), true);
  assert.ok(caps.engineCaps('xtts'));
});

check('xtts is NOT runnable', () => {
  assert.strictEqual(caps.isRunnableTtsEngine('xtts'), false);
});

check('xtts displays as "XTTS (retired)"', () => {
  assert.strictEqual(caps.engineDisplayName('xtts'), 'XTTS (retired)');
});

check('a runnable engine displays without a suffix', () => {
  assert.strictEqual(caps.engineDisplayName('higgs'), 'Higgs');
});

check('orpheus displays as "Orpheus (retired)" and still LOADS', () => {
  // Retired 2026-09-14, and the one whose CODE is still here: unlike XTTS, the
  // Orpheus spawn layer, component and voice roster are all intact and run. So
  // this is the case where "loads and displays but never renders" is doing real
  // work rather than describing an absence.
  assert.strictEqual(caps.isTtsEngine('orpheus'), true);
  assert.ok(caps.engineCaps('orpheus'));
  assert.strictEqual(caps.isRunnableTtsEngine('orpheus'), false);
  assert.strictEqual(caps.engineDisplayName('orpheus'), 'Orpheus (retired)');
  // Its capability row survives whole — the fine-tune roster a legacy record's
  // voice name is displayed against is still there to display it.
  assert.ok(caps.TTS_ENGINES.orpheus.voices.presets.length > 0,
    'the Orpheus voice roster was deleted with the picker entry');
});

check('an unknown id displays rather than throwing', () => {
  // Called while rendering a list; one bad row must not take the page down.
  assert.match(caps.engineDisplayName('bark'), /Unknown engine/);
});

check('assertRunnableTtsEngine REFUSES xtts by name, and never coerces', () => {
  let threw = null;
  try { caps.assertRunnableTtsEngine('xtts'); } catch (err) { threw = err; }
  assert.ok(threw, 'a retired engine was accepted');
  assert.match(threw.message, /XTTS/, 'the refusal does not name the engine');
  assert.match(threw.message, /retired/i);
});

check('assertRunnableTtsEngine passes a runnable engine through unchanged', () => {
  assert.strictEqual(caps.assertRunnableTtsEngine('higgs'), 'higgs');
});

check('assertRunnableTtsEngine REFUSES orpheus by name — never coerces to Higgs', () => {
  // The coercion got MORE tempting on 2026-09-14, not less: with one runnable
  // engine left there is an obvious thing to substitute. It is wrong for the
  // same reason it always was — a book rendered in a voice nobody chose, and
  // reported as success.
  let threw = null;
  try { caps.assertRunnableTtsEngine('orpheus'); } catch (err) { threw = err; }
  assert.ok(threw, 'orpheus was accepted by the render door');
  assert.match(threw.message, /Orpheus/, 'the refusal does not name the engine');
  assert.match(threw.message, /2026-09-14/, 'the refusal does not carry the retirement date');
});

check('an unknown engine is refused and the message says what IS renderable', () => {
  let threw = null;
  try { caps.assertRunnableTtsEngine('nope'); } catch (err) { threw = err; }
  assert.ok(threw);
  assert.match(threw.message, /higgs/);
  assert.ok(!/orpheus/.test(threw.message),
    'the refusal still advertises orpheus as something this build renders');
});


console.log('the retired-engine refusal is wired');

const mainSrc = fs.readFileSync(path.join(REPO, 'electron', 'main.ts'), 'utf-8');
const bridgeSrc = fs.readFileSync(path.join(REPO, 'electron', 'parallel-tts-bridge.ts'), 'utf-8');

check('main imports the engine table — it is in shared/ so that main CAN', () => {
  assert.match(mainSrc, /import \{[^}]*assertRunnableTtsEngine[^}]*\} from '\.\.\/shared\/tts\/engine-caps'/);
});

check('no COMPILED main-process module requires an @shared alias', () => {
  // Caught for real on 2026-09-05: tsconfig.electron.json defines `@shared/*`
  // for TYPE resolution and tsc emits the specifier VERBATIM, so
  // `import ... from '@shared/tts/engine-caps'` compiled clean, passed both tsc
  // configs and ng build, and then threw MODULE_NOT_FOUND the instant Node
  // loaded parallel-tts-bridge.js — which main requires, so the whole main
  // process was broken. Every other electron/ file reaches shared/ relatively.
  const dir = path.join(REPO, 'dist', 'electron');
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.name.endsWith('.js')) continue;
      if (/require\("@shared\//.test(fs.readFileSync(full, 'utf-8'))) {
        offenders.push(path.relative(REPO, full));
      }
    }
  };
  walk(dir);
  assert.deepStrictEqual(offenders, [],
    'these compiled modules require an unresolvable alias: ' + offenders.join(', '));
});

check('the queue boundary refuses a retired engine before anything spawns', () => {
  // narrationInputRefusal is the main-process door every narration run goes
  // through, and it runs BEFORE the queue reports "running".
  const at = mainSrc.indexOf('const narrationInputRefusal');
  assert.ok(at > 0, 'narrationInputRefusal is gone — the gate moved');
  const body = mainSrc.slice(at, at + 2500);
  assert.match(body, /assertRunnableTtsEngine/,
    'the queue boundary does not check the engine');
  assert.match(body, /settings\?\.ttsEngine/,
    'the check does not read the engine off the job config');
});

/*
 * THE TWO RETAKE-DOOR CHECKS STOOD HERE. `regenerateSentenceIndices` is deleted
 * (docs/LEGACY-REMOVAL.md) — a retake is a Crucible `reroll` job now
 * (`electron/crucible/reroll.ts`), which has no local spawn and therefore no
 * engine routing of its own to get wrong. The engine refusal they checked still
 * exists and is still checked, one door along, in this section's other cases.
 */

/*
 * TWO `pushVoiceArgs` CHECKS STOOD HERE AND THE FUNCTION IS DELETED.
 *
 * They pinned that an Orpheus render with NO voice was REFUSED rather than
 * defaulted, and that no Higgs door ever called the Orpheus-shaped voice
 * builder. Orpheus is retired and cannot render at all now
 * (`shared/tts/engine-caps.ts`), which is a stronger form of the first, and
 * there is exactly one voice flag left — `HIGGS_VOICE_FLAG` — which is a
 * stronger form of the second.
 *
 * The reason the first mattered is worth keeping: with no `--fine_tuned`,
 * `compat/app.py` never set `fine_tuned`, the engine took DEFAULT_VOICE,
 * validated 'leah' as a legal stock voice, and rendered THE WHOLE BOOK in it
 * with a log line and exit 0. A silent wrong-voice render, not a crash.
 */

check('the CLI runs higgs on EVERY door the app runs it on', () => {
  // The standing rule is that the CLI mirrors the app's code path (CLAUDE.md,
  // "CLI drives the app path"), so what is asserted here is an AGREEMENT between
  // two files and never a sentence in one of them.
  //
  // The STREAMING half of this check is deleted (Phase 16 step 8, 2026-09-15).
  // It compared the CLI's `--mode streaming` refusal against whether
  // `tts-api-server.handleSpeak` bound a Higgs voice, and neither side exists:
  // the speak relay is gone from BookForge and `--mode streaming` is gone from
  // the CLI with it. What is left is the RENDER door, where the agreement still
  // has two sides to compare.
  const cli = fs.readFileSync(path.join(REPO, 'cli', 'bookforge-tts.py'), 'utf-8');
  assert.match(cli, /args\.engine in \("orpheus", "higgs"\)/,
    'the CLI still refuses --engine higgs');
  const adapter = fs.readFileSync(path.join(REPO, 'cli', 'orpheus-batch-render.js'), 'utf-8');
  assert.match(adapter, /ttsEngine: engine/,
    'the batch adapter still hardcodes the engine');
});

check('the render doors name the voice through ONE function, and nothing reads a catalog', () => {
  // Every door in the bridge that names the run's voice — the prep band, the parked prep's
  // sentence, prep itself, the venue decision and the Crucible render — reads `jobVoiceOf`, so
  // the voice the band was fetched for is the voice the render asks for (BF-16: a Crucible id and
  // its identity). The catalog door that used to do this (`higgsModelForJob`) is gone everywhere.
  assert.match(bridgeSrc, /function jobVoiceOf\(settings: ParallelTtsSettings\)/,
    'the bridge has lost its one voice door');
  const sites = bridgeSrc.match(/jobVoiceOf\(/g) || [];
  assert.ok(sites.length >= 5, `expected the door plus its call sites in the bridge, saw ${sites.length}`);
  for (const rel of [
    ['electron', 'parallel-tts-bridge.ts'], ['electron', 'reader-stream-bridge.ts'],
    ['electron', 'crucible', 'stream.ts'], ['electron', 'crucible', 'render.ts'],
    ['electron', 'correct-sentences-bridge.ts'],
  ]) {
    const src = fs.readFileSync(path.join(REPO, ...rel), 'utf-8');
    assert.strictEqual(/higgsModelForJob\(|from '[^']*higgs-models(\.js)?'|import\('[^']*higgs-models|\{[^}]*CRUCIBLE_VOICE_BY_BOOKFORGE_VOICE[^}]*\} from/.test(src), false,
      `${rel.join('/')} still reaches for the retired voice catalog`);
  }
  assert.strictEqual(fs.existsSync(path.join(REPO, 'electron', 'higgs-models.ts')), false,
    'electron/higgs-models.ts is back; BookForge keeps no voice catalog (BF-16)');
});

check('TEST MODE is capped by ONE helper, in both render doors', () => {
  // It was four lines in startParallelConversion only, so `--test-sentences`
  // through the queue capped the run and the same setting through the CLI
  // rendered the whole book — a two-hour answer to a two-minute question, with
  // nothing in the log to say the cap had been dropped.
  const calls = bridgeSrc.match(/applyTestSentenceCap\(/g) || [];
  assert.strictEqual(calls.length, 3, // one definition, two call sites
    `expected the helper plus 2 call sites, saw ${calls.length} mentions`);
  assert.match(bridgeSrc, /applyTestSentenceCap\(prepInfo, config\.settings, 'PARALLEL-TTS'\)/);
  assert.match(bridgeSrc, /applyTestSentenceCap\(prepInfo, settings, 'renderRangeHeadless'\)/);
});

console.log(failures === 0 ? '\nALL OK' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
