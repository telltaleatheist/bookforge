#!/usr/bin/env node
/**
 * A VOICE THE PICKER OFFERS IS A VOICE THE VALIDATOR ACCEPTS — and the servers' list is the only list.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-narration-voice-choice.js
 *
 * ── What this pins ──────────────────────────────────────────────────────────
 *
 * The narration modal once drew its dropdown from the SERVERS' picker and validated against the
 * flat LOCAL catalog, so a voice could be offered and then refused about a machine that was never
 * going to render it. Since BF-16 (Owen, 2026-12-11: *"crucible … just report the voices that are
 * available and bookforge … just list those voices"*) there is no local catalog at all:
 * `shared/tts/voice-choice.ts` builds the offer from the servers' answer and validates against the
 * same object.
 *
 * A row's value is `voiceChoiceKey(id, identity)` (`shared/crucible/voice-identity.ts`). A saved
 * default or a render's provenance carries only the Crucible id, and Owen's ruling 7 says such an id
 * just works when the servers list it, and is refused BY NAME when they do not — never substituted.
 *
 * Pure: no Angular, no IPC. The modal's one source-level shape is pinned at the end.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const MOD = path.join(REPO, 'dist', 'shared', 'tts', 'voice-choice.js');
const ID = path.join(REPO, 'dist', 'shared', 'crucible', 'voice-identity.js');
if (!fs.existsSync(MOD) || !fs.existsSync(ID)) {
  console.error('Compile first: npx tsc -p tsconfig.electron.json');
  process.exit(1);
}
const vc = require(MOD);
const vi = require(ID);

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err && err.message}`);
  }
}

/** A picker answer, as `buildVoicePicker` builds it. */
function picker(sections, { missing = [], complete = true, engines = ['higgs'] } = {}) {
  return { sections, engines, missing, complete, askedAt: new Date().toISOString() };
}
/** One picker row. Identity defaults to a revision of its own. */
function pv(voice, {
  label = voice, unavailable = null, servers = ['pc'], engine = 'higgs',
  identity = { adapter: null, revision: `rev-${voice}` }, chosenLabel,
} = {}) {
  return {
    value: vi.voiceChoiceKey(voice, identity), voice, identity, label, servers, unavailable, engine,
    ...(chosenLabel ? { chosenLabel } : {}),
  };
}
const section = (label, voices, { locks = false, servers = ['pc'] } = {}) => ({ label, servers, locks, voices });
const offerFor = (p, engine = 'higgs') => vc.voiceOffer(p, engine);

// ─────────────────────────────────────────────────────────────────────────────
console.log('offered ⇒ accepted');
// ─────────────────────────────────────────────────────────────────────────────

check('a row\'s own value is accepted, in every section', () => {
  const rows = [pv('deathstalker', { servers: ['pc', 'mac'] }), pv('mistborn', { servers: ['mac'] })];
  const offer = offerFor(picker([
    section('Every server', [rows[0]], { servers: ['pc', 'mac'] }),
    section('mac', [rows[1]], { locks: true, servers: ['mac'] }),
  ]));
  assert.strictEqual(offer.source, 'servers');
  for (const r of rows) {
    assert.ok(vc.offerCarries(offer, r.value), `${r.voice}: the offer does not carry the row it drew`);
    assert.strictEqual(vc.refuseVoiceChoice(offer, r.value, 'Higgs'), null, `${r.voice} was refused`);
  }
});

check('a BARE Crucible id (a saved default, a provenance) resolves to the one voice listed under it', () => {
  const ds = pv('deathstalker');
  const offer = offerFor(picker([section('pc', [ds])]));
  assert.strictEqual(vc.refuseVoiceChoice(offer, 'deathstalker', 'Higgs'), null);
  const resolved = vc.resolveVoiceChoice(offer, 'deathstalker');
  assert.strictEqual(resolved.kind, 'voice');
  assert.deepStrictEqual(resolved.row.identity, ds.identity, 'the bare id must resolve to the row\'s identity');
  assert.strictEqual(vc.shownVoiceValue(offer, 'deathstalker'), ds.value,
    'the dropdown must show the row, not an unmatched bare id');
});

check('a bare id the servers list as TWO different voices is not guessed — the person picks', () => {
  const offer = offerFor(picker([
    section('pc', [pv('mistborn-drama3', { identity: { adapter: 'aaaaaaaaaaaa', revision: null }, chosenLabel: 'Mistborn (pc)' })]),
    section('mac', [pv('mistborn-drama3', { identity: { adapter: 'bbbbbbbbbbbb', revision: null }, chosenLabel: 'Mistborn (mac)' })]),
  ]));
  const why = vc.refuseVoiceChoice(offer, 'mistborn-drama3', 'Drama 3');
  assert.ok(why, 'an ambiguous bare id was resolved by guessing');
  assert.match(why, /2 different voices/);
  assert.match(why, /Mistborn \(pc\)/);
  assert.match(why, /Mistborn \(mac\)/);
});

check('a KEY the servers no longer list is refused — never re-matched by id to another voice', () => {
  const offer = offerFor(picker([section('pc', [pv('sigma', { identity: { adapter: null, revision: 'new' } })])]));
  const stale = vi.voiceChoiceKey('sigma', { adapter: null, revision: 'old' });
  const why = vc.refuseVoiceChoice(offer, stale, 'Higgs');
  assert.ok(why, 'a changed voice was accepted under its old identity');
  assert.match(why, /"sigma"/, 'the refusal names the voice by its id, not its key');
  assert.match(why, /never replaced/);
});

check('an id NO server lists is refused BY NAME (ruling 7), and the sentence names the servers', () => {
  const offer = offerFor(picker([section('pc', [pv('deathstalker')])]));
  for (const retired of ['default', 'zeroshot-mistborn', 'leah']) {
    const why = vc.refuseVoiceChoice(offer, retired, 'Higgs');
    assert.ok(why, `${retired}: a voice nothing serves was accepted`);
    assert.match(why, new RegExp(`"${retired}"`), 'the refusal does not name the voice');
    assert.match(why, /Crucible server/);
    assert.match(why, /never replaced/);
  }
});

check('a voice the picker greys out is refused IN THE SERVER\'S WORDS', () => {
  const offer = offerFor(picker([section('pc', [pv('mistborn', {
    label: 'Mistborn', servers: [],
    unavailable: 'pc: the weights are not pulled. Pull them on that host.',
  })])]));
  const why = vc.refuseVoiceChoice(offer, 'mistborn', 'Higgs');
  assert.ok(why, 'an unavailable voice was accepted');
  assert.match(why, /pc: the weights are not pulled/, 'the refusal is not the server\'s sentence');
});

check('a voice greyed on one server and live on another resolves to the LIVE row', () => {
  const identity = { adapter: null, revision: 'same' };
  const offer = offerFor(picker([
    section('pc', [pv('sigma', { identity, unavailable: 'pc: not installed', servers: ['mac'] })]),
    section('mac', [pv('sigma', { identity, servers: ['mac'] })]),
  ]));
  assert.strictEqual(vc.refuseVoiceChoice(offer, vi.voiceChoiceKey('sigma', identity), 'Higgs'), null);
  assert.strictEqual(vc.refuseVoiceChoice(offer, 'sigma', 'Higgs'), null);
});

check('the offer carries only the selected engine\'s voices', () => {
  const p = picker([section('mac', [pv('deathstalker'), pv('deathstalker-drama3', { engine: 'drama3' })])],
    { engines: ['drama3', 'higgs'] });
  assert.deepStrictEqual(vc.offeredVoices(offerFor(p, 'higgs')).map((v) => v.voice), ['deathstalker']);
  assert.deepStrictEqual(vc.offeredVoices(offerFor(p, 'drama3')).map((v) => v.voice), ['deathstalker-drama3']);
  assert.ok(vc.refuseVoiceChoice(offerFor(p, 'drama3'), 'deathstalker', 'Drama 3'),
    'a Higgs voice was accepted for a Drama 3 run');
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('while the answer is still arriving');
// ─────────────────────────────────────────────────────────────────────────────

check('before the servers answer there is nothing to offer, and nothing is refused on it', () => {
  const unasked = offerFor(null);
  assert.strictEqual(unasked.source, 'unasked');
  assert.deepStrictEqual(unasked.sections, [], 'a list appeared from somewhere other than the servers');
  assert.strictEqual(vc.refuseVoiceChoice(unasked, 'deathstalker', 'Higgs'), null);
  assert.strictEqual(vc.refuseVoiceChoice(offerFor(picker([])), 'deathstalker', 'Higgs'), null);
});

check('NO voice at all is always refused, whoever is answering', () => {
  for (const offer of [offerFor(null), offerFor(picker([section('pc', [pv('deathstalker')])]))]) {
    const why = vc.refuseVoiceChoice(offer, '', 'Higgs');
    assert.ok(why, 'an empty choice was accepted');
    assert.match(why, /No Higgs voice is chosen/);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('the modal');
// ─────────────────────────────────────────────────────────────────────────────

check('the dropdown and the validator read the same computed, and no catalog is read', () => {
  const src = fs.readFileSync(path.join(REPO, 'src', 'app', 'features', 'studio', 'components',
    'narration-modal', 'narration-modal.component.ts'), 'utf-8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  assert.ok(!/voicesFor\(|higgsVoices|voices\.load\(\)/.test(code), 'the modal reads a local voice list again');
  assert.ok(/voiceOffer\(this\.voices\.voicePicker\(\), this\.engine\(\)\)/.test(code),
    'the modal does not build its offer from the servers\' picker');
  assert.ok(/refuseVoiceChoice\(this\.offer\(\)/.test(code), 'the modal does not validate against the offer it drew');
  assert.ok(/loadVoicePicker\(\)/.test(code), 'the modal does not ask the servers when it opens');
  assert.ok(!/picker\.sections\.map/.test(code), 'the dropdown reads the picker directly again, beside the offer');
});

console.log(
  failed === 0
    ? `\nALL OK  narration voice choice: ${passed} passed, 0 failed`
    : `\nFAILED  narration voice choice: ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
