#!/usr/bin/env node
/**
 * THE NARRATION VOICE LIST IS WHAT THE CRUCIBLE SERVERS REPORT, GROUPED BY OWEN'S RULES (BF-16).
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-voice-picker-sections.js
 *
 * Owen, 2026-12-13: *"if two servers have identical model cards then it shows up in one section and
 * the job can run on either crucible server. if the crucible servers deviate and have different
 * models … it can have a wsl crucible section for the pc in the dropdown, and it can have a mac
 * section."* His rulings, as `electron/crucible/voice-picker.ts` (`buildVoicePicker`) holds them:
 *
 *  1. every enabled server's rows on an engine BookForge narrates (`higgs-v3` → higgs, `drama3` →
 *     drama3), by Crucible id and `display`; available = backendSupported && installed && loadable,
 *     otherwise greyed with the server's `reason`;
 *  2. no `needsReference` row is listed;
 *  3. the SAME voice = same id and same adapter when there is one, else the same revision;
 *     baseRevision ignored;
 *  4. the same voice available on every answering server → one "Every server" section; otherwise
 *     a section per server, headed by its name; a server that did not answer is a line, not a block;
 *  5. zero-shot voices get the same sections again, after every trained one, headed "Zero-shot · …".
 *
 * Every server is scripted: the inventory is built here in the shape `readVoiceInventory` answers,
 * so each rule is driven on its own. `tools/test-voice-venue-filter.js` reads real rows off fake
 * Crucibles over a socket.
 */
'use strict';
require('../cli/electron-stub.js');

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const PICKER = path.join(REPO, 'dist', 'electron', 'crucible', 'voice-picker.js');
if (!fs.existsSync(PICKER)) {
  console.error('Compile first: npx tsc -p tsconfig.electron.json');
  process.exit(1);
}
const vp = require(PICKER);
const vi = require(path.join(REPO, 'dist', 'shared', 'crucible', 'voice-identity.js'));

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n      ') : err}`);
  }
}

/** One `GET /v1/voices` row, as the inventory carries it. */
function row(id, over = {}) {
  return {
    id, display: over.display ?? id, narratorEngine: 'higgs-v3',
    backendSupported: true, installed: true, loadable: true, reason: null,
    needsReference: false, adapter: null, revision: `rev-${id}`,
    ...over,
  };
}
const answered = (server, voices) => ({ server, state: 'answered', voices });
const inventory = (...servers) => ({ servers, complete: servers.every((s) => s.state === 'answered') });
const build = (inv) => vp.buildVoicePicker(inv, '2026-12-13T00:00:00Z');
const sectionOf = (picker, label) => picker.sections.find((s) => s.label === label);
const labels = (picker) => picker.sections.map((s) => s.label);

// ─────────────────────────────────────────────────────────────────────────────
console.log('ruling 4: one section for the same voice everywhere, a section per server otherwise');
// ─────────────────────────────────────────────────────────────────────────────

check('identical cards on both servers → ONE row under "Every server", runnable on either', () => {
  const ds = row('deathstalker', { revision: 'r1', display: 'Deathstalker' });
  const p = build(inventory(answered('mac', [ds]), answered('pc', [{ ...ds }])));
  assert.deepStrictEqual(labels(p), [vp.EVERY_SERVER_HEADING]);
  const [v] = sectionOf(p, vp.EVERY_SERVER_HEADING).voices;
  assert.strictEqual(v.voice, 'deathstalker', 'the value is Crucible\'s id');
  assert.strictEqual(v.label, 'Deathstalker', 'the label is Crucible\'s display');
  assert.deepStrictEqual(v.servers, ['mac', 'pc'], 'the job may run on either');
  assert.strictEqual(v.unavailable, null);
  assert.deepStrictEqual(v.identity, { adapter: null, revision: 'r1' }, 'the row carries the identity the job will record');
  assert.strictEqual(v.value, vi.voiceChoiceKey('deathstalker', v.identity));
  assert.strictEqual(sectionOf(p, vp.EVERY_SERVER_HEADING).locks, false);
});

check('a voice only one server has → that server\'s own section, headed by its name, and it locks', () => {
  const p = build(inventory(
    answered('mac', [row('sigma', { revision: 's' }), row('mistborn')]),
    answered('pc', [row('sigma', { revision: 's' })]),
  ));
  assert.deepStrictEqual(labels(p), [vp.EVERY_SERVER_HEADING, 'mac']);
  const mac = sectionOf(p, 'mac');
  assert.deepStrictEqual(mac.voices.map((v) => v.voice), ['mistborn']);
  assert.deepStrictEqual(mac.voices[0].servers, ['mac']);
  assert.strictEqual(mac.locks, true, 'a voice only this server renders pins the book to it');
  assert.strictEqual(mac.voices[0].chosenLabel, 'mistborn (mac)', 'outside the list the server is named');
});

check('one server answering: its own section, no "Every server", and nothing locks', () => {
  const p = build(inventory(answered('mac', [row('deathstalker')]), { server: 'pc', state: 'disabled' }));
  assert.deepStrictEqual(labels(p), ['mac']);
  assert.strictEqual(sectionOf(p, 'mac').locks, false, 'nothing else could have taken the work');
  assert.strictEqual(sectionOf(p, 'mac').voices[0].chosenLabel, undefined);
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('ruling 3: the same voice is the same id AND the same adapter, else the same revision');
// ─────────────────────────────────────────────────────────────────────────────

check('same adapter, different revision and baseRevision → the SAME voice (one row)', () => {
  const p = build(inventory(
    answered('mac', [row('mistborn-drama3', { narratorEngine: 'drama3', adapter: '071b5888f574', revision: 'a', baseRevision: '060acc8e5d' })]),
    answered('pc', [row('mistborn-drama3', { narratorEngine: 'drama3', adapter: '071b5888f574', revision: 'b', baseRevision: 'a6f588691a' })]),
  ));
  assert.deepStrictEqual(labels(p), [vp.EVERY_SERVER_HEADING]);
  const [v] = p.sections[0].voices;
  assert.strictEqual(v.engine, 'drama3');
  assert.deepStrictEqual(v.identity, { adapter: '071b5888f574', revision: 'a' });
});

check('same id, DIFFERENT adapter → two voices, one under each server', () => {
  const p = build(inventory(
    answered('mac', [row('mistborn-drama3', { narratorEngine: 'drama3', adapter: 'aaaaaaaaaaaa' })]),
    answered('pc', [row('mistborn-drama3', { narratorEngine: 'drama3', adapter: 'bbbbbbbbbbbb' })]),
  ));
  assert.deepStrictEqual(labels(p), ['mac', 'pc']);
  const [m, c] = [sectionOf(p, 'mac').voices[0], sectionOf(p, 'pc').voices[0]];
  assert.notStrictEqual(m.value, c.value, 'two voices under one id must be two options');
  assert.deepStrictEqual(m.servers, ['mac']);
  assert.deepStrictEqual(c.servers, ['pc']);
});

check('no adapter: same revision → one voice; different revision → split', () => {
  const same = build(inventory(answered('mac', [row('sigma', { revision: 'r' })]), answered('pc', [row('sigma', { revision: 'r' })])));
  assert.deepStrictEqual(labels(same), [vp.EVERY_SERVER_HEADING]);
  const split = build(inventory(answered('mac', [row('sigma', { revision: 'r1' })]), answered('pc', [row('sigma', { revision: 'r2' })])));
  assert.deepStrictEqual(labels(split), ['mac', 'pc']);
});

check('anchors are never compared: a row\'s anchor does not split a voice', () => {
  const p = build(inventory(
    answered('mac', [row('sigma', { revision: 'r', anchor: { name: 'a.wav' } })]),
    answered('pc', [row('sigma', { revision: 'r', anchor: { name: 'b.wav' } })]),
  ));
  assert.deepStrictEqual(labels(p), [vp.EVERY_SERVER_HEADING]);
});

check('a hosted zero-shot is its clip: different base revisions, same clip → ONE voice; another clip → split', () => {
  const zs = (rev, sha) => row('owen-drama3-zeroshot', {
    narratorEngine: 'drama3', kind: 'zeroshot', revision: rev, anchor: { sha256: sha, seconds: 24.24 },
  });
  const same = build(inventory(answered('mac', [zs('060acc8e5d9e', 'c1')]), answered('pc', [zs('a6f588691a13', 'c1')])));
  const ZS_EVERY = vp.ZERO_SHOT_PREFIX + vp.EVERY_SERVER_HEADING;
  assert.deepStrictEqual(labels(same), [ZS_EVERY], 'the base differs per machine by design');
  const [v] = sectionOf(same, ZS_EVERY).voices;
  assert.deepStrictEqual(v.servers, ['mac', 'pc']);
  assert.strictEqual(v.identity.clip, 'c1');
  assert.deepStrictEqual(vi.readVoiceChoice(v.value), { voice: 'owen-drama3-zeroshot', identity: { adapter: null, clip: 'c1', revision: null } });
  const split = build(inventory(answered('mac', [zs('r', 'c1')]), answered('pc', [zs('r', 'c2')])));
  assert.ok(!labels(split).includes(ZS_EVERY), 'two clips are two speakers, even on one base');
  // A checkpoint voice's anchor is still never compared (the check above), and its identity has no clip.
  assert.ok(!('clip' in vi.voiceIdentityOf(row('x', { kind: 'checkpoint', anchor: { sha256: 'c9' } }))));
});

check('ruling 5: zero-shots are their own sections, after every trained one', () => {
  const zs = (id, sha) => row(id, { narratorEngine: 'drama3', kind: 'zeroshot', anchor: { sha256: sha, seconds: 20 } });
  const p = build(inventory(
    answered('mac', [zs('owen-drama3-zeroshot', 'c1'), zs('mac-only-zeroshot', 'c3'),
      row('mistborn', { kind: 'checkpoint', revision: 'r' }), row('higgs-default', { kind: 'token', revision: 't' })]),
    answered('pc', [zs('owen-drama3-zeroshot', 'c1'), row('mistborn', { kind: 'checkpoint', revision: 'r' })]),
  ));
  assert.deepStrictEqual(labels(p), [
    vp.EVERY_SERVER_HEADING, 'mac', vp.ZERO_SHOT_PREFIX + vp.EVERY_SERVER_HEADING, vp.ZERO_SHOT_PREFIX + 'mac',
  ]);
  assert.deepStrictEqual(p.sections.map((s) => s.zeroShot), [false, false, true, true]);
  assert.deepStrictEqual(sectionOf(p, vp.EVERY_SERVER_HEADING).voices.map((v) => v.voice), ['mistborn']);
  assert.deepStrictEqual(sectionOf(p, 'mac').voices.map((v) => v.voice), ['higgs-default'], 'a token voice is not a zero-shot');
  assert.deepStrictEqual(sectionOf(p, vp.ZERO_SHOT_PREFIX + 'mac').voices.map((v) => v.voice), ['mac-only-zeroshot']);
  assert.strictEqual(sectionOf(p, vp.ZERO_SHOT_PREFIX + 'mac').locks, true);
  // One server: its trained section, then its zero-shot section.
  const one = build(inventory(answered('mac', [zs('owen-drama3-zeroshot', 'c1'), row('mistborn', { kind: 'checkpoint' })])));
  assert.deepStrictEqual(labels(one), ['mac', vp.ZERO_SHOT_PREFIX + 'mac']);
});

check('a row stating neither adapter nor revision is shown greyed on its server and matches nothing', () => {
  const p = build(inventory(answered('mac', [row('ghost', { revision: null })]), answered('pc', [row('ghost', { revision: null })])));
  assert.deepStrictEqual(labels(p), ['mac', 'pc']);
  for (const s of p.sections) {
    assert.ok(s.voices[0].unavailable && /neither an adapter nor a revision/.test(s.voices[0].unavailable));
    assert.deepStrictEqual(s.voices[0].servers, []);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('ruling 1: available, or greyed with the server\'s reason');
// ─────────────────────────────────────────────────────────────────────────────

check('available on one server and not on the other → per-server rows; the greyed one says why', () => {
  const p = build(inventory(
    answered('mac', [row('owen-audiobook', { revision: 'r' })]),
    answered('pc', [row('owen-audiobook', { revision: 'r', installed: false, loadable: false, reason: 'weights not pulled' })]),
  ));
  assert.deepStrictEqual(labels(p), ['mac', 'pc']);
  const mac = sectionOf(p, 'mac').voices[0];
  const pc = sectionOf(p, 'pc').voices[0];
  assert.strictEqual(mac.unavailable, null);
  assert.deepStrictEqual(mac.servers, ['mac']);
  assert.strictEqual(pc.unavailable, 'pc: weights not pulled', 'the server\'s own words, naming the server');
  assert.strictEqual(pc.value, mac.value, 'it is the SAME voice, greyed where it cannot load');
  assert.strictEqual(sectionOf(p, 'pc').locks, false, 'a section with nothing to choose cannot lock anything');
});

check('backendSupported false greys a row even when it is installed and loadable', () => {
  const p = build(inventory(answered('pc', [row('higgs-default', { kind: 'token', backendSupported: false, reason: null })])));
  const v = p.sections[0].voices[0];
  assert.ok(v.unavailable && /backend/.test(v.unavailable), v.unavailable);
  assert.deepStrictEqual(p.engines, [], 'a backend that cannot run the engine does not put it on the strip');
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('rulings 1–2: only engines BookForge narrates, and no voice that wants a clip');
// ─────────────────────────────────────────────────────────────────────────────

check('needsReference rows (zeroshot, drama3-zeroshot) are not listed', () => {
  const p = build(inventory(answered('mac', [
    row('zeroshot', { needsReference: true }),
    row('drama3-zeroshot', { narratorEngine: 'drama3', needsReference: true }),
    row('sigma'),
  ])));
  assert.deepStrictEqual(p.sections.flatMap((s) => s.voices.map((v) => v.voice)), ['sigma']);
});

check('a row on an engine BookForge does not narrate is not listed; drama3 is listed as drama3', () => {
  const p = build(inventory(answered('mac', [
    row('kokoro-af', { narratorEngine: 'kokoro' }),
    row('deathstalker-drama3', { narratorEngine: 'drama3' }),
    row('deathstalker'),
  ])));
  const listed = p.sections.flatMap((s) => s.voices.map((v) => `${v.voice}:${v.engine}`));
  assert.deepStrictEqual(listed.sort(), ['deathstalker-drama3:drama3', 'deathstalker:higgs']);
  assert.deepStrictEqual(p.engines, ['drama3', 'higgs']);
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('a server that did not answer is a line, never a blocker');
// ─────────────────────────────────────────────────────────────────────────────

check('an unreachable server gets a line; the answering one\'s voices are still listed', () => {
  const p = build(inventory(
    answered('mac', [row('deathstalker')]),
    { server: 'pc', state: 'unreachable', reason: 'is not answering (ECONNREFUSED).' },
  ));
  assert.deepStrictEqual(labels(p), ['mac']);
  assert.deepStrictEqual(p.missing, [{ server: 'pc', why: 'is not answering (ECONNREFUSED).' }]);
  assert.strictEqual(p.complete, false);
});

check('a switched-off server is a line saying so', () => {
  const p = build(inventory(answered('mac', [row('deathstalker')]), { server: 'pc', state: 'disabled' }));
  assert.match(p.missing[0].why, /switched off/);
});

check('"Every server" counts the servers that ANSWERED, never the registered ones', () => {
  const p = build(inventory(
    answered('mac', [row('sigma', { revision: 'r' })]),
    answered('pc', [row('sigma', { revision: 'r' })]),
    { server: 'cloud', state: 'unreachable', reason: 'is not answering.' },
  ));
  assert.deepStrictEqual(sectionOf(p, vp.EVERY_SERVER_HEADING).servers, ['mac', 'pc']);
});

console.log(failed === 0
  ? `\nALL OK  voice picker sections: ${passed} passed, 0 failed`
  : `\nFAILED  voice picker sections: ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
