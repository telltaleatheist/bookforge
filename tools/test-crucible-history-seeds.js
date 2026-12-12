#!/usr/bin/env node
/**
 * Keeper: a Drama 3 resume seeds each hole's history; a fresh render sends no seeds (BF-15).
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-crucible-history-seeds.js
 *
 * Crucible 3.11.64's wire (crucible pc 1, 2026-12-10): params.previous = [{role:"anchor", text,
 * input:"seed-anchor"}, {role:"previous", before:<gap start>, text, input:"seed-<before>"}...], the
 * audio as job inputs. Modeled on Ghostworld: 841 chunks, 305 rendered, holes from 51.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { skipLine } = require('./keeper-skip.js');

const DIST = path.join(__dirname, '..', 'dist', 'electron', 'crucible');
if (!fs.existsSync(path.join(DIST, 'history-seeds.js'))) {
  console.log(skipLine('dist/electron/crucible/history-seeds.js is not built — run npx tsc -p tsconfig.electron.json'));
  process.exit(0);
}
const seedsMod = require(path.join(DIST, 'history-seeds.js'));
// render.js reaches modules that resolve a userData dir at load; give them a temp one of our own.
process.env.BOOKFORGE_USERDATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'history-seeds-ud-'));
const render = require(path.join(DIST, 'render.js'));

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok  ${name}`); } catch (err) { console.log(`FAIL  ${name}\n      ${err.message}`); process.exitCode = 1; }
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-seeds-'));
  const text = (i) => `Chunk ${i} text.`;
  const renderedSet = [];
  for (const [a, b] of [[0, 50], [160, 212], [245, 295]]) for (let i = a; i <= b; i++) renderedSet.push(i);
  for (const i of renderedSet) fs.writeFileSync(path.join(dir, `${i}.flac`), Buffer.alloc(2048, i % 251));
  const job = [];
  for (let i = 0; i < 320; i++) if (!renderedSet.includes(i)) job.push(i); // holes 51-159, 213-244, 296-319
  try {
    await check('a resume seeds the anchor (chunk 0) and the take before each gap start', async () => {
      const seeds = await seedsMod.planHistorySeeds(job, text, dir, 'anchor+previous');
      assert.deepStrictEqual(seeds.map((s) => [s.role, s.before, s.from]),
        [['anchor', undefined, 0], ['previous', 51, 50], ['previous', 213, 212], ['previous', 296, 295]]);
      assert.strictEqual(seeds[1].text, 'Chunk 50 text.');
    });

    await check('a fresh render (the job starts the book, no gaps) has no seeds', async () => {
      assert.deepStrictEqual(await seedsMod.planHistorySeeds([0, 1, 2, 3], text, dir, 'anchor+previous'), []);
    });

    await check('a gap whose preceding chunk has no audio or no text is not seeded', async () => {
      fs.writeFileSync(path.join(dir, '600.flac'), Buffer.alloc(10)); // truncated
      const seeds = await seedsMod.planHistorySeeds([601, 701], (i) => (i === 700 ? '' : text(i)), dir, 'anchor+previous');
      assert.deepStrictEqual(seeds.map((s) => s.role), ['anchor'], JSON.stringify(seeds));
    });

    await check('the chaptered submit sends params.previous and the audio inline; a fresh one sends neither', async () => {
      let sent = null;
      const client = { submit: async (req) => { sent = req; return 'job-1'; } };
      const chunks = [51, 52, 213].map((index) => ({ index, text: text(index), chapter: 1 }));
      const seeds = await seedsMod.planHistorySeeds(chunks.map((c) => c.index), text, dir, 'anchor+previous');
      await render.submitChapteredRender(client, { voice: 'v', language: 'en', take: 0, history: 'anchor+previous', chunks, seeds });
      assert.deepStrictEqual(sent.params.previous, [
        { role: 'anchor', text: 'Chunk 0 text.', input: 'seed-anchor' },
        { role: 'previous', before: 51, text: 'Chunk 50 text.', input: 'seed-51' },
        { role: 'previous', before: 213, text: 'Chunk 212 text.', input: 'seed-213' },
      ]);
      assert.deepStrictEqual(Object.keys(sent.inputs).sort(), ['seed-213', 'seed-51', 'seed-anchor']);
      assert.ok(sent.inputs['seed-51'].inline.length === 2048 && sent.inputs['seed-51'].inline[0] === 50 % 251);
      assert.ok(sent.params.chunks.every((c) => c.chapter === 1), 'chapter stays on every chunk');
      assert.ok(!('width' in sent.params), 'no width is sent');
      await render.submitChapteredRender(client, { voice: 'v', language: 'en', take: 0, history: 'anchor+previous', chunks });
      assert.ok(!('previous' in sent.params), 'a fresh render must not send previous');
      assert.deepStrictEqual(sent.inputs, {});
    });

    await check('history decides the seeds: "previous" seeds no anchor, "none" seeds nothing (BF-17)', async () => {
      const previous = await seedsMod.planHistorySeeds(job, text, dir, 'previous');
      assert.deepStrictEqual(previous.map((s) => [s.role, s.before]), [['previous', 51], ['previous', 213], ['previous', 296]]);
      assert.deepStrictEqual(await seedsMod.planHistorySeeds(job, text, dir, 'none'), []);
      // "anchor" hears the voice's stored clip on the server: a resume is just the missing chunks.
      assert.deepStrictEqual(await seedsMod.planHistorySeeds(job, text, dir, 'anchor'), []);
    });

    await check('Automatic is the anchor clip when the voice has one, else Off; a stated mode is kept (BF-17)', async () => {
      const h = require(path.join(__dirname, '..', 'dist', 'shared', 'tts', 'drama3-history.js'));
      assert.strictEqual(h.resolveDrama3History('auto', true), 'anchor');
      assert.strictEqual(h.resolveDrama3History('auto', false), 'none');
      for (const mode of h.DRAMA3_HISTORIES) {
        assert.strictEqual(h.resolveDrama3History(mode, true), mode);
        assert.strictEqual(h.resolveDrama3History(mode, false), mode);
      }
      assert.strictEqual(h.DEFAULT_DRAMA3_HISTORY_CHOICE, 'auto');
    });

    await check('the chosen history is sent as stated, "none" included; an unstated one is refused (BF-17)', async () => {
      let sent = null;
      const client = { submit: async (req) => { sent = req; return 'job-2'; } };
      const chunks = [{ index: 1, text: text(1), chapter: 0 }];
      for (const history of ['none', 'anchor', 'previous', 'anchor+previous']) {
        await render.submitChapteredRender(client, { voice: 'v', language: 'en', take: 0, history, chunks });
        assert.strictEqual(sent.params.history, history);
      }
      await assert.rejects(render.submitChapteredRender(client, { voice: 'v', language: 'en', take: 0, chunks }),
        /crucible_history_unstated/);
      // Automatic is resolved before the wire: a job never carries "auto".
      await assert.rejects(render.submitChapteredRender(client, { voice: 'v', language: 'en', take: 0, history: 'auto', chunks }),
        /crucible_history_unstated/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(process.env.BOOKFORGE_USERDATA_DIR, { recursive: true, force: true });
  }
  console.log(`test-crucible-history-seeds: ${passed}/7 passed`);
})();
