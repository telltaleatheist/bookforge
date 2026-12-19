/**
 * test-cli-pin-voice.js — the CLI pins its voice to one model, as the app's picker does (BF-31).
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-cli-pin-voice.js
 */
'use strict';
const assert = require('assert');
const path = require('path');
const { pinVoice } = require(path.join(__dirname, '..', 'cli', 'pin-voice.js'));

const NEW = { adapter: 'a6f588691a13+lora-9e7e30928750', revision: null };
const OLD = { adapter: 'lora-7263487b0793', revision: null };
const row = (identity, unavailable = null, server = 'pc') => ({
  engine: 'drama3', voice: 'thirdreich-drama3', identity, unavailable,
  value: `thirdreich-drama3#a:${identity.adapter}`, label: `thirdreich-drama3 · ${server}`,
});
const picker = (...voices) => async () => ({ sections: [{ label: 'Every server', locks: null, voices }] });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('a bare id the servers agree on is pinned to that model', async () => {
  const pinned = await pinVoice('thirdreich-drama3', 'drama3', picker(row(NEW), row(NEW, null, 'mac')));
  assert.strictEqual(pinned.voice, 'thirdreich-drama3');
  assert.deepStrictEqual(pinned.identity, NEW);
});

test('a bare id held as two models is refused, naming the key for each (the 2026-12-19 PC/Mac case)', async () => {
  await assert.rejects(
    () => pinVoice('thirdreich-drama3', 'drama3', picker(row(NEW, 'still loading'), row(OLD, null, 'mac'))),
    (err) => /2 different models/.test(err.message)
      && err.message.includes(`--voice thirdreich-drama3#a:${NEW.adapter}`)
      && err.message.includes(`--voice thirdreich-drama3#a:${OLD.adapter}`));
});

test('a picker key is that model, never another under the same id', async () => {
  const pinned = await pinVoice(`thirdreich-drama3#a:${NEW.adapter}`, 'drama3', picker(row(NEW), row(OLD, null, 'mac')));
  assert.deepStrictEqual(pinned.identity, NEW);
  await assert.rejects(
    () => pinVoice(`thirdreich-drama3#a:${NEW.adapter}`, 'drama3', picker(row(OLD, null, 'mac'))),
    /No answering server holds "thirdreich-drama3"/);
});

test('a model no server can load yet is refused with the server\'s reason', async () => {
  await assert.rejects(() => pinVoice('thirdreich-drama3', 'drama3', picker(row(NEW, 'still loading'))), /cannot render yet: still loading/);
});

test('an id no server lists, or no voices of the engine at all, is refused by name', async () => {
  await assert.rejects(() => pinVoice('nobody', 'drama3', picker(row(NEW))), /"nobody" is not a drama3 voice/);
  await assert.rejects(() => pinVoice('thirdreich-drama3', 'higgs', picker(row(NEW))), /lists a higgs voice/);
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log(`  ok  ${name}`); }
    catch (err) { console.log(`  FAIL ${name}\n       ${err && err.stack}`); }
  }
  console.log(`\n${passed}/${tests.length} passed`);
  process.exit(passed === tests.length ? 0 : 1);
})();
