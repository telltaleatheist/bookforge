#!/usr/bin/env node
/**
 * Keeper: a narration prep packs to the band BookForge resolves from the rendering Crucible, and
 * imports no model code to learn it (docs/REORG-PLAN.md, B1).
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-higgs-prep-budget.js
 *
 * The rule has ONE owner — `narrationPrepBudget` in `electron/narration-prep-budget.ts` (BF-16; it
 * was `higgsPrepBudget` in the retired `electron/higgs-models.ts`, which read the voice's KIND off the
 * local catalog — the kind is now the venue's row's `kind`, carried on the band). This pins:
 *
 *  1. the rule, branch for branch (a band; a fine-tune with no floor refused by name; the model's
 *     own voice and a zero-shot clone at their target, else the placeholder; a floor above the cap
 *     refused; Drama 3 toward its target);
 *  3. prepareSession puts the budget on the prep argv, from the venue's band, with the row's join;
 *  4. prep in TypeScript imports no model code.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { skipLine } = require('./keeper-skip.js');

const REPO = path.resolve(__dirname, '..');
const BUDGET = path.join(REPO, 'dist', 'electron', 'narration-prep-budget.js');
if (!fs.existsSync(BUDGET)) {
  console.log(skipLine('dist/electron/narration-prep-budget.js is not built — run npx tsc -p tsconfig.electron.json'));
  process.exit(0);
}
const { narrationPrepBudget } = require(BUDGET);

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err && err.message}`);
    process.exitCode = 1;
  }
}

/** A `CrucibleStatedBand` as `statedBandForDocument` hands prep one. */
function band(over) {
  return Object.assign({
    server: 'fake', voice: 'v', maxChars: 1000, ceilingChars: 800, floorChars: null,
    targetChars: null, paceCharsPerSec: 16, maxCharsPerSec: 21, minCharsPerSec: 12,
    voiceKind: null, sentenceGapS: null,
  }, over);
}
/** The three kinds the rule distinguishes, in Crucible's words on the row (`kind`). */
const KINDS = ['checkpoint', 'token', 'zeroshot'];
const higgs = (kind, over) => narrationPrepBudget('higgs', band({ voiceKind: kind, ...over }));

console.log('1. the rule, branch for branch');

check('a floor and a ceiling are packed between, for every kind', () => {
  for (const kind of KINDS) {
    assert.deepStrictEqual(higgs(kind, { floorChars: 500, ceilingChars: 800 }),
      { floorChars: 500, capChars: 800 }, kind);
  }
});

check('the live bands of 2026-11-04 (mac and the PC, GET /v1/voices) pack as they did', () => {
  // floor-ceiling as each server stated them; narrator packed exactly these.
  const live = { deathstalker: [600, 900], mistborn: [300, 600], sigma: [400, 800], thirdreich: [500, 800] };
  for (const [id, [lo, hi]] of Object.entries(live)) {
    assert.deepStrictEqual(higgs('checkpoint', { voice: id, floorChars: lo, ceilingChars: hi }),
      { floorChars: lo, capChars: hi }, id);
  }
});

check('a fine-tune with no floor is refused BY NAME, never packed at the placeholder', () => {
  assert.throws(() => higgs('checkpoint', { voice: 'deathstalker', ceilingChars: 800, targetChars: 700 }),
    (e) => /fine-tune/.test(e.message) && /states no safe band/.test(e.message)
      && /deathstalker/.test(e.message) && /600-char placeholder/.test(e.message));
});

check('the model\'s own voice and a zero-shot clone with no floor pack at their TARGET, not the ceiling', () => {
  for (const kind of ['token', 'zeroshot', null]) {
    assert.deepStrictEqual(higgs(kind, { ceilingChars: 900, targetChars: 450 }),
      { floorChars: 450, capChars: 450 }, String(kind));
  }
});

check('…and with no target either, at the placeholder', () => {
  // The PC and the Mac both state higgs-default as null-600 today: 600 either way.
  for (const kind of ['token', 'zeroshot']) {
    assert.deepStrictEqual(higgs(kind, { ceilingChars: 900 }),
      { floorChars: 600, capChars: 600 }, kind);
  }
});

check('a stated floor at or above the ceiling is refused as not a band', () => {
  for (const floorChars of [800, 900]) {
    assert.throws(() => higgs('token', { floorChars, ceilingChars: 800 }),
      /which is not a band/, String(floorChars));
  }
});

console.log('1b. Drama 3 packs toward its target (Owen, decision #585; "these are totally different engines")');

check('a Drama 3 voice packs TOWARD the venue\'s target, capped at its ceiling, and no floor', () => {
  // deathstalker-drama3 on the Mac, 2026-12-08: max_chars 1000, target_chars 550, no safe band.
  assert.deepStrictEqual(narrationPrepBudget('drama3', band({ voice: 'deathstalker-drama3', ceilingChars: 1000, targetChars: 550 })),
    { floorChars: 0, capChars: 1000, targetChars: 550 });
});

check('a Drama 3 voice ignores a stated band: the Higgs floor-and-cap rule is not its rule', () => {
  assert.deepStrictEqual(
    narrationPrepBudget('drama3', band({ voice: 'deathstalker-drama3', floorChars: 300, ceilingChars: 1000, targetChars: 550 })),
    { floorChars: 0, capChars: 1000, targetChars: 550 });
});

check('a Drama 3 voice whose server states no target is refused by name, never packed by a Higgs rule', () => {
  assert.throws(() => narrationPrepBudget('drama3', band({ voice: 'deathstalker-drama3', floorChars: 300, ceilingChars: 1000 })),
    (e) => /Drama 3 voice "deathstalker-drama3"/.test(e.message) && /target_chars/.test(e.message));
});

console.log('2. the placeholder has one value');

// "HIGGS_PREP_PLACEHOLDER_CHARS equals narrator v3_served.MAX_CHARS" LEFT IN STEP 8 (2026-11-05) with
// `python/narrator/engine`: the TypeScript constant is the only copy now.

console.log('3. prepareSession hands prep the budget');

check('the prep door packs to narrationPrepBudget of the VENUE\'s band, and states the row\'s join gap', () => {
  const src = fs.readFileSync(path.join(REPO, 'electron', 'parallel-tts-bridge.ts'), 'utf8');
  const at = src.indexOf('export async function prepareSession(');
  const body = src.slice(at, src.indexOf('const prepInfo: PrepInfo', at));
  assert.ok(at >= 0 && body.length > 0, 'prepareSession not found');
  assert.ok(/const budget = narrationPrepBudget\(job\.engine, packed\.band\)/.test(body), 'prepareSession no longer reads the venue band');
  assert.ok(/maxChars: budget\.capChars/.test(body) && /floorChars: budget\.floorChars/.test(body), 'the band does not reach the door');
  assert.ok(/targetChars: budget\.targetChars/.test(body), 'a Drama 3 target does not reach the door, so prep would pack it between a floor it does not have');
  // The Python read this from NARRATOR_SENTENCE_GAP on its own spawn. A worker thread has no spawn, so the door must state it.
  // BF-16: the join is the venue row's `chunkGap.injectS`, and a row that states none is not zero.
  assert.ok(/packed\.band\.sentenceGapS !== null \? \{ sentenceGap: packed\.band\.sentenceGapS \}/.test(body),
    'the row\'s join gap does not reach the door, or an unmeasured one is sent as a number');
});

console.log('4. prep imports no model code');

// "the host-prep probe imports no narrator.engine module" and "narrator's prep route and the packer name no
// engine module" LEFT IN STEP 8 (2026-11-05): the probe and the route are deleted, and so is narrator.engine.
check('prep in TypeScript imports no model code', () => {
  const dir = path.join(REPO, 'electron', 'narrator', 'text');
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(!/from '[^']*(higgs-models|crucible\/|parallel-tts-bridge)/.test(source), `${name} imports model or venue code`);
  }
});

console.log(`\n${passed} passed, ${failures.length} failed`);
