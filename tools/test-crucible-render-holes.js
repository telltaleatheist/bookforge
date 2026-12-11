#!/usr/bin/env node
/**
 * Keeper: a Crucible render that ends with chunks unrendered fails its step, by the files on disk.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-crucible-render-holes.js
 *
 * Owen, 2026-12-10 (Ghostworld: the job lost its GPU at 305 of 841 chunks and the row went on to
 * align): "bookforge wont just go to the next step, itll show the failure at the top as it does now".
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { skipLine } = require('./keeper-skip.js');

const MOD = path.join(__dirname, '..', 'dist', 'electron', 'crucible', 'render-holes.js');
if (!fs.existsSync(MOD)) {
  console.log(skipLine('dist/electron/crucible/render-holes.js is not built — run npx tsc -p tsconfig.electron.json'));
  process.exit(0);
}
const holes = require(MOD);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-holes-'));
  try {
    for (const i of [0, 1, 2, 5]) fs.writeFileSync(path.join(dir, `${i}.flac`), Buffer.alloc(4096));
    fs.writeFileSync(path.join(dir, '3.flac'), Buffer.alloc(100)); // truncated: not rendered
    const missing = await holes.unrenderedChunks(dir, [5, 4, 3, 2, 1, 0, 6]);
    assert.deepStrictEqual(missing, [3, 4, 6], 'absent and truncated chunks are holes, rendered ones are not');
    assert.deepStrictEqual(await holes.unrenderedChunks(dir, [0, 1, 2, 5]), [], 'a whole set has no holes');

    const error = holes.renderHolesError('crucible@pc', 'job1', 536, 841,
      [{ index: 51, message: 'HTTP 500' }, { index: 52, message: 'HTTP 500' }, { index: 53, message: 'x' }, { index: 54, message: 'y' }]);
    assert.ok(error.includes('536 of 841 chunk(s) unrendered'), error);
    assert.ok(error.includes('(51: HTTP 500; 52: HTTP 500; 53: x)'), 'the first three server reasons, no more');
    assert.ok(error.includes('The 305 rendered chunk(s) are kept') && error.includes('Continue renders only the missing ones'), error);
    console.log('test-crucible-render-holes: 3/3 passed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => { console.error(`FAIL ${err.message}`); process.exitCode = 1; });
