#!/usr/bin/env node
/**
 * test-voice-inventory.js — silence is not an answer.
 *
 * `electron/crucible/voice-inventory.ts` asks every enabled Crucible server what it can speak. Since
 * BF-16 its rows ARE the narration voice list (BookForge keeps no catalog), and its grouping into
 * sections lives in `voice-picker.ts` (`tools/test-voice-picker-sections.js`). What this keeper
 * holds is the inventory's own rule: a server that did not answer is NOT a server without the voice.
 * If an unreachable Mac counted as "the Mac does not have this voice", a voice both machines serve
 * would present as one-server-only the moment the Mac slept, and a book would be pinned to the PC
 * with nobody choosing it.
 *
 * Every server here is SCRIPTED — no tailnet, no tokens, no Crucible. That is
 * possible because `readVoiceInventory` takes its server set and its client
 * factory as parameters, the same discipline `Routing` states about itself.
 *
 * Build first: `npx tsc -p tsconfig.electron.json`.
 * Run:  node tools/test-voice-inventory.js
 */
'use strict';
require('../cli/electron-stub.js');

const assert = require('assert');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const inv = require(path.join(REPO, 'dist', 'electron', 'crucible', 'voice-inventory.js'));
const sdk = require('@crucible/client');

let ran = 0;
const pending = [];
function check(name, fn) {
  ran += 1;
  pending.push(Promise.resolve().then(fn).then(
    () => console.log(`ok   ${name}`),
    (err) => {
      console.log(`FAIL ${name}\n     ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n     ') : err}`);
      process.exitCode = 1;
    },
  ));
}

/**
 * A voice row as a server would send it.
 *
 * `narratorEngine` defaults to `higgs-v3` because every voice a Crucible serves
 * declares exactly that (`crucible/voices/*.toml`, and `crucibleVoiceFor`
 * refuses anything else by name). It is on the row because the narration
 * modal's ENGINE strip is built from it — see `narratorEnginesServed`.
 */
function voice(id, {
  display = id, loadable = true, reason = null, needsReference = false,
  narratorEngine = 'higgs-v3', installed = true, backendSupported = true,
  adapter = null, revision = 'rev1', baseRevision = null, kind = 'checkpoint', anchor = null,
} = {}) {
  return { id, display, loadable, reason, needsReference, narratorEngine, installed, backendSupported, adapter, revision, baseRevision, kind, anchor };
}

/**
 * A transport failure in the SDK's own type — the one refusal kind the
 * inventory answers in its OWN words rather than the render's. A plain Error is
 * a DIFFERENT case and has its own check below.
 */
function unreachable(message) {
  return new sdk.CrucibleUnreachable('http://scripted:7100', message);
}

/** A scripted server set: `{ name: rows | Error | 'disabled' }`, in order. */
function scripted(spec) {
  const ranked = Object.keys(spec).map((name) => ({ name, enabled: spec[name] !== 'disabled' }));
  const clientFor = (name) => ({
    voices: async () => {
      const rows = spec[name];
      if (rows instanceof Error) throw rows;
      return rows;
    },
  });
  return inv.readVoiceInventory(ranked, clientFor);
}

const BOTH = { '3090 Ti': [voice('deathstalker'), voice('mistborn')], 'M1 Ultra': [voice('deathstalker'), voice('mistborn')] };

// ── The rule that protects routing ──────────────────────────────────────────

check('an unreachable server is NOT read as a server without the voice', async () => {
  const inventory = await scripted({
    '3090 Ti': [voice('deathstalker')],
    'M1 Ultra': unreachable('connect ECONNREFUSED 192.0.2.79:7100'),
  });
  const pc = inventory.servers.find((s) => s.server === '3090 Ti');
  assert.strictEqual(pc.state, 'answered');
  assert.deepStrictEqual(pc.voices.map((v) => v.id), ['deathstalker'],
    'only the answering server has rows — that part is right');
  assert.strictEqual(inventory.complete, false,
    'and THIS is what stops the caller reading that one-server set as a lock');
  const mac = inventory.servers.find((s) => s.server === 'M1 Ultra');
  assert.strictEqual(mac.state, 'unreachable');
  // The reason does NOT open with the server's name: its one reader draws
  // `{{ m.server }} — {{ m.why }}`, so a name in the reason prints twice
  // (voice-inventory.ts, "IT DOES NOT SAY THE NAME", b398c253). The name is
  // the row's own `server` field — this check used to assert the opposite.
  assert.ok(!/M1 Ultra/.test(mac.reason),
    'the reason must not repeat the name the modal already draws beside it: ' + mac.reason);
});

check('a down server is described by the INVENTORY, never in the render\'s words', async () => {
  /*
   * The defect, 2026-09-18. This row is drawn by the narration modal's
   * `voiceServersMissing` list — a picker, open before any book has been sent
   * anywhere — and it carried `describeCrucibleRefusal`'s render sentence:
   * "A render is not retried here - start the server and queue the book again,
   * or pick another one." Nothing was rendering, nothing had been retried, and
   * Owen read it as a render that had failed.
   *
   * What the sentence must say instead is the consequence AT THIS MOMENT: no
   * voices from that machine, and no book goes there until it answers.
   */
  const inventory = await scripted({
    '3090 Ti': [voice('deathstalker')],
    'M1 Ultra': unreachable('connect ECONNREFUSED 192.0.2.79:7100'),
  });
  const mac = inventory.servers.find((s) => s.server === 'M1 Ultra');
  assert.strictEqual(mac.state, 'unreachable');
  assert.ok(!/A render is not retried/.test(mac.reason),
    'the render\'s sentence must not be read out by a picker: ' + mac.reason);
  assert.ok(!/queue the book again/.test(mac.reason),
    'nor its instruction, which is about a book that has not been queued yet: ' + mac.reason);
  assert.strictEqual(mac.server, 'M1 Ultra', 'the row names the machine; the reason does not repeat it');
  assert.ok(!/M1 Ultra/.test(mac.reason), 'the reason must not repeat the name (see the check above)');
  assert.match(mac.reason, /ECONNREFUSED 192\.0\.2\.79:7100/,
    "and still carries the transport's own detail, which is the only actionable half");
  assert.match(mac.reason, /not answering/, 'and says what is actually true of it');
});

check('an AUTH refusal keeps the shared sentence — a token is broken for every door', async () => {
  // Only the unreachable kind gets the inventory's own words. A bad token, a
  // version mismatch or an address that is not a crucible are misconfigurations
  // the operator must fix before ANY door works, so there is nothing
  // picker-specific to add and a second wording would be a second thing to keep
  // in step with the SDK.
  const bad = new sdk.CrucibleAuthError('http://scripted:7100', 401, 'bad token');
  const inventory = await scripted({ '3090 Ti': [voice('deathstalker')], 'M1 Ultra': bad });
  const mac = inventory.servers.find((s) => s.server === 'M1 Ultra');
  assert.strictEqual(mac.state, 'unreachable');
  assert.match(mac.reason, /refused the token/,
    'the SDK vocabulary, unchanged, naming the repair: ' + mac.reason);
});

check('a NON-Crucible exception is rethrown, not filed as the server being down', async () => {
  // `describeCrucibleRefusal` returns anything that is not one of the SDK's
  // types UNCHANGED, on the stated grounds that "an unexpected exception is not
  // a refusal and dressing it as one loses where it came from". Recording our
  // own bug as "M1 Ultra - unreachable" would put it in front of the operator
  // wearing the Mac's name, which is the wrong cause named confidently.
  const boom = new TypeError('voices is not a function');
  await assert.rejects(
    scripted({ '3090 Ti': [voice('deathstalker')], 'M1 Ultra': boom }),
    (err) => err === boom,
    'the original error, with its stack, and not a tidied sentence',
  );
});

check('a disabled server is reported but never asked', async () => {
  let asked = 0;
  const ranked = [{ name: '3090 Ti', enabled: true }, { name: 'M1 Ultra', enabled: false }];
  const inventory = await inv.readVoiceInventory(ranked, (name) => ({
    voices: async () => { asked += 1; return name === '3090 Ti' ? [voice('deathstalker')] : []; },
  }));
  assert.strictEqual(asked, 1, 'the operator already said it is off; a round trip proves nothing');
  const mac = inventory.servers.find((s) => s.server === 'M1 Ultra');
  assert.strictEqual(mac.state, 'disabled');
  assert.strictEqual(inventory.complete, false, 'its voices are still unknown');
});

check('every server answering makes the inventory complete', async () => {
  const inventory = await scripted(BOTH);
  assert.strictEqual(inventory.complete, true);
});

check('each row carries what the picker and the venue filter read — verbatim, nothing derived', async () => {
  const inventory = await scripted({
    'M1 Ultra': [voice('mistborn-drama3', {
      narratorEngine: 'drama3', adapter: '071b5888f574', revision: 'r9', baseRevision: '060acc8e5d',
      installed: false, loadable: false, reason: 'weights not pulled', display: 'Mistborn (Drama 3)',
    })],
  });
  const row = inventory.servers[0].voices[0];
  assert.deepStrictEqual(
    { id: row.id, display: row.display, narratorEngine: row.narratorEngine, adapter: row.adapter,
      revision: row.revision, installed: row.installed, loadable: row.loadable,
      backendSupported: row.backendSupported, needsReference: row.needsReference, reason: row.reason },
    { id: 'mistborn-drama3', display: 'Mistborn (Drama 3)', narratorEngine: 'drama3', adapter: '071b5888f574',
      revision: 'r9', installed: false, loadable: false, backendSupported: true, needsReference: false,
      reason: 'weights not pulled' });
  assert.strictEqual('baseRevision' in row, false, 'baseRevision is ignored (ruling 3), so it is not carried');
  assert.strictEqual(row.kind, 'checkpoint');
  assert.strictEqual(row.anchor, null);
});

Promise.all(pending).then(() => {
  console.log(`\nvoice inventory: ${ran} check(s), exit ${process.exitCode || 0}`);
});
