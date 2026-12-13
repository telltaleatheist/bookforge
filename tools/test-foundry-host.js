#!/usr/bin/env node
/**
 * Tests for the hosted Foundry's manifest record in
 * electron/manifest-service.ts — against a REAL project directory on disk, in a
 * temp library.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-foundry-host.js
 *
 * The record is a REFERENCE into `<library>/foundry`, which BookForge does not
 * own the contents of, and it is worded so it survives the library moving to
 * another drive. That is what these tests pin:
 *
 *  - `recordFoundryProject` stores a KEY per VERSION (BF-18: each version of a
 *    book has its own Foundry project). A path — absolute or nested — is refused
 *    by name rather than trimmed into one, because a stored path names a volume
 *    and every one of them is wrong after a move. Recording one version's
 *    project never touches another's; a key already held by another version
 *    (identical bytes) is refused and nothing is written.
 *  - THE MIGRATION: the old single `foundryProject` folds into the list on read,
 *    and the first write drops it from disk.
 *
 * The EXPORT LIST that stood beside it (`appendFoundryExport`,
 * `forgetFoundryExport`, `readFoundryExports`) was retired on 2026-08-17 and
 * deleted in the wave after it — an export lands as a version now, see
 * test-foundry-landing.js — so its tests went with it rather than going on
 * pinning code nothing can call.
 *
 * And the legacy rule that bounds all of it: a project carrying no key answers
 * "no project" — a real state, never a refusal.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const MODULE = path.join(REPO, 'dist', 'electron', 'manifest-service.js');
if (!fs.existsSync(MODULE)) {
  console.error('Compile first: npx tsc -p tsconfig.electron.json');
  process.exit(1);
}
const manifestService = require(MODULE);

let passed = 0;
const failures = [];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const PROJECT_ID = 'Test_Book_-_A_Author_-_1999';

/** A bare project — no foundry keys at all, which is what every book on disk is. */
function makeProject(over = {}) {
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-foundry-host-'));
  const projectDir = path.join(library, 'projects', PROJECT_ID);
  fs.mkdirSync(projectDir, { recursive: true });
  const manifest = {
    version: 2,
    projectId: PROJECT_ID,
    type: 'book',
    metadata: { title: 'Test Book' },
    ...over,
  };
  fs.writeFileSync(path.join(projectDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  manifestService.setLibraryBasePath(library);
  return {
    library,
    projectDir,
    read: () => JSON.parse(fs.readFileSync(path.join(projectDir, 'manifest.json'), 'utf-8')),
    cleanup: () => fs.rmSync(library, { recursive: true, force: true }),
  };
}

const run = (fn, over) => async () => {
  const p = makeProject(over);
  try { await fn(p); } finally { p.cleanup(); }
};

// ── The per-version project list (BF-18) ───────────────────────────────────

test('a project with no list has no Foundry projects — empty, not a refusal', run(async (p) => {
  assert.deepStrictEqual(await manifestService.readFoundryProjects(p.projectDir), []);
}));

test('a project round-trips as a KEY, with a null source version', run(async (p) => {
  const outcome = await manifestService.recordFoundryProject(p.projectDir, 'test-book', null);
  assert.deepStrictEqual(outcome, { kind: 'added' });
  assert.deepStrictEqual(p.read().foundryProjects, [{ dir: 'test-book', sourceVariantId: null }]);
}));

test('two versions get two projects, and recording one never overwrites the other', run(async (p) => {
  await manifestService.recordFoundryProject(p.projectDir, 'book-pdf-aaaa', 'arch:archive/book.pdf');
  await manifestService.recordFoundryProject(p.projectDir, 'book-epub-bbbb', 'var-epub');
  assert.deepStrictEqual(await manifestService.readFoundryProjects(p.projectDir), [
    { dir: 'book-pdf-aaaa', sourceVariantId: 'arch:archive/book.pdf' },
    { dir: 'book-epub-bbbb', sourceVariantId: 'var-epub' },
  ]);
  // The same announcement again is nothing to write.
  assert.deepStrictEqual(
    await manifestService.recordFoundryProject(p.projectDir, 'book-epub-bbbb', 'var-epub'), { kind: 'unchanged' });
}));

test('a version re-imported as a DIFFERENT project is re-pointed; other versions stay', run(async (p) => {
  await manifestService.recordFoundryProject(p.projectDir, 'book-pdf-aaaa', 'v-pdf');
  await manifestService.recordFoundryProject(p.projectDir, 'book-epub-bbbb', 'v-epub');
  const outcome = await manifestService.recordFoundryProject(p.projectDir, 'book-epub-cccc', 'v-epub');
  assert.deepStrictEqual(outcome, { kind: 'repointed', previousKey: 'book-epub-bbbb' });
  assert.deepStrictEqual(await manifestService.readFoundryProjects(p.projectDir), [
    { dir: 'book-pdf-aaaa', sourceVariantId: 'v-pdf' },
    { dir: 'book-epub-cccc', sourceVariantId: 'v-epub' },
  ]);
}));

test('a key held by ANOTHER version (identical bytes) is refused and nothing is written', run(async (p) => {
  await manifestService.recordFoundryProject(p.projectDir, 'same-bytes-dddd', 'v-original');
  const before = fs.readFileSync(path.join(p.projectDir, 'manifest.json'), 'utf-8');
  const outcome = await manifestService.recordFoundryProject(p.projectDir, 'same-bytes-dddd', 'v-copy');
  assert.deepStrictEqual(outcome, { kind: 'held', holder: 'v-original' });
  assert.strictEqual(fs.readFileSync(path.join(p.projectDir, 'manifest.json'), 'utf-8'), before,
    'a refused record wrote the manifest');
}));

test('a project made from no version is NAMED when a version is found to be its file', run(async (p) => {
  await manifestService.recordFoundryProject(p.projectDir, 'stray-eeee', null);
  assert.deepStrictEqual(
    await manifestService.recordFoundryProject(p.projectDir, 'stray-eeee', 'v-1'), { kind: 'named' });
  assert.deepStrictEqual(p.read().foundryProjects, [{ dir: 'stray-eeee', sourceVariantId: 'v-1' }]);
}));

test('forgetting a project drops only its entry', run(async (p) => {
  await manifestService.recordFoundryProject(p.projectDir, 'a-1111', 'v-a');
  await manifestService.recordFoundryProject(p.projectDir, 'b-2222', 'v-b');
  await manifestService.forgetFoundryProjects(p.projectDir, ['a-1111']);
  assert.deepStrictEqual(p.read().foundryProjects, [{ dir: 'b-2222', sourceVariantId: 'v-b' }]);
  await manifestService.forgetFoundryProjects(p.projectDir, ['b-2222']);
  assert.strictEqual(p.read().foundryProjects, undefined, 'an empty list is no list');
}));

test('an absolute path is refused by name and nothing is written', run(async (p) => {
  await assert.rejects(
    () => manifestService.recordFoundryProject(p.projectDir, path.join(p.library, 'foundry', 'projects', 'x'), null),
    /not a Foundry project key/);
  assert.strictEqual(p.read().foundryProjects, undefined);
}));

test('a nested path is refused too — a key is one folder name', run(async (p) => {
  await assert.rejects(
    () => manifestService.recordFoundryProject(p.projectDir, 'projects/test-book', null),
    /not a Foundry project key/);
}));

test('an empty key is refused', run(async (p) => {
  await assert.rejects(() => manifestService.recordFoundryProject(p.projectDir, '   ', null), /no project key/);
}));

// ── The migration: the old single mapping becomes the list ─────────────────

test('the old single foundryProject reads as a one-entry list', run(async (p) => {
  assert.deepStrictEqual(await manifestService.readFoundryProjects(p.projectDir), [
    { dir: 'old-book-ffff', sourceVariantId: 'v-old' },
  ]);
  const got = await manifestService.getManifest(PROJECT_ID);
  assert.strictEqual(got.manifest.foundryProject, undefined, 'the old key is still visible to readers');
  assert.deepStrictEqual(got.manifest.foundryProjects, [{ dir: 'old-book-ffff', sourceVariantId: 'v-old' }]);
  const listed = await manifestService.listProjects();
  assert.deepStrictEqual(listed.projects[0].foundryProjects, [{ dir: 'old-book-ffff', sourceVariantId: 'v-old' }]);
  assert.strictEqual(listed.projects[0].foundryProject, undefined);
}, { foundryProject: { dir: 'old-book-ffff', sourceVariantId: 'v-old' } }));

test('an old mapping with no source version folds to a null-source entry', run(async (p) => {
  assert.deepStrictEqual(await manifestService.readFoundryProjects(p.projectDir), [
    { dir: 'old-book-ffff', sourceVariantId: null },
  ]);
}, { foundryProject: { dir: 'old-book-ffff' } }));

test('the first write converts the file on disk, once, and the old key is gone', run(async (p) => {
  await manifestService.recordFoundryProject(p.projectDir, 'new-epub-9999', 'v-new');
  const onDisk = p.read();
  assert.strictEqual('foundryProject' in onDisk, false, 'the old key survived a write');
  assert.deepStrictEqual(onDisk.foundryProjects, [
    { dir: 'old-book-ffff', sourceVariantId: 'v-old' },
    { dir: 'new-epub-9999', sourceVariantId: 'v-new' },
  ]);
}, { foundryProject: { dir: 'old-book-ffff', sourceVariantId: 'v-old' } }));

test('an old record written beside a list (a synced older build) folds in by the same rules', run(async (p) => {
  assert.deepStrictEqual(await manifestService.readFoundryProjects(p.projectDir), [
    { dir: 'pdf-1111', sourceVariantId: 'v-pdf' },
    { dir: 'epub-2222', sourceVariantId: 'v-epub' },
  ]);
}, {
  foundryProjects: [{ dir: 'pdf-1111', sourceVariantId: 'v-pdf' }],
  foundryProject: { dir: 'epub-2222', sourceVariantId: 'v-epub' },
}));

// ── Legacy safety ───────────────────────────────────────────────────────────

test('the record is not written to a project that never asked for one', run(async (p) => {
  await manifestService.readFoundryProjects(p.projectDir);
  assert.strictEqual(p.read().foundryProjects, undefined, 'reading must not mint a mapping');
}));

(async () => {
  for (const { name, fn } of tests) {
    try { await fn(); passed++; }
    catch (err) { failures.push({ name, err }); }
  }
  console.log(`\nfoundry host records: ${passed}/${tests.length} passed`);
  for (const f of failures) {
    console.error(`\n  FAIL  ${f.name}\n        ${f.err.message}`);
  }
  process.exit(failures.length === 0 ? 0 : 1);
})();
