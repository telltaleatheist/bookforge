#!/usr/bin/env node
/**
 * test-narration-clean-text-door — the FAILSAFE door onto `foundry clean-text`.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-narration-clean-text-door.js
 *
 * ── What this holds ─────────────────────────────────────────────────────────
 *
 * Owen ruled on 2026-09-05 that the narration text cleanup lives in the Foundry
 * engine and that BookForge's own "Clean text" action is a FAILSAFE that cleans
 * a finished EPUB and replaces it. `electron/narration-clean-text.ts` is the
 * whole of BookForge's side of that: resolve the binary, refuse one that is too
 * old, spawn `clean-text --epub … --out …`, parse its counter, read back its
 * receipt and its stamp.
 *
 * That is a WIRE between two repositories that do not compile against each
 * other, so most of what is below drives the REAL binary rather than a mock:
 *
 *  1. the pure parts — the progress pattern, the sidecar names, the settings the
 *     hosted Clean text press uses, the self-overwrite refusal, the version
 *     floor and the one notice both offer surfaces show;
 *  2. THE REAL ENGINE, NO MODEL — `foundry epub-stamp` makes a stamped fixture,
 *     and an UNSTAMPED book is refused by the engine before a model is opened.
 *     That exercises the entire spawn path (the floor, the argv, a nonzero exit,
 *     the engine's own sentence carried out to the user) for free;
 *  3. THE REAL ENGINE, WITH A MODEL — when ollama is up and holds one, a real
 *     cleanup runs over a one-block fixture and the result is read back with
 *     BookForge's own stamp parser and file gate. Skipped BY NAME when ollama is
 *     not answering, which is the honest answer on a machine that cannot run it.
 *
 * ── When there is no foundry ────────────────────────────────────────────────
 *
 * SKIPS BY NAME and exits 0, on `test-foundry-narration-stamp`'s rule: a machine
 * with no engine cannot answer the question, and a keeper that failed there
 * would be red everywhere but on the machines that build foundry.
 */
'use strict';

const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const REPO = path.resolve(__dirname, '..');
const DIST = path.join(REPO, 'dist', 'electron');
if (!fs.existsSync(path.join(DIST, 'narration-clean-text.js'))) {
  console.error('Compile first: npx tsc -p tsconfig.electron.json');
  process.exit(1);
}

/**
 * THE ENGINE is the one vendored with foundry-app (2026-09-24): the bundle the
 * app's own door resolves (electron/foundry-bridge.ts `foundryEngineCommand`),
 * run by this node. There is no binary to look for and nothing to skip on —
 * a checkout without the bundle is a broken checkout, and this keeper says so.
 */
const ENGINE_BUNDLE = require('./foundry-core-lib.js').ENGINE_BUNDLE;
if (!fs.existsSync(ENGINE_BUNDLE)) {
  throw new Error(`The Foundry engine is missing: ${ENGINE_BUNDLE}. It ships in @owen/foundry-core.`);
}
/** Run the vendored engine directly, the way the app spawns it. */
function runEngine(args, options) {
  return execFileSync(process.execPath, [ENGINE_BUNDLE, ...args],
    { ...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
}

// EVERY root this keeper writes to is under one temp dir, set BEFORE the stub is
// loaded: `app.getPath('userData')` is derived from APPDATA/XDG_CONFIG_HOME
// there, and the settings this door reads live under it. Pointing it here is
// what keeps the keeper off the machine's real BookForge settings — and what
// makes the settings assertions about THIS run's file.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-clean-door-'));
const FAKE_APPDATA = path.join(ROOT, 'appdata');
fs.mkdirSync(path.join(FAKE_APPDATA, 'BookForge'), { recursive: true });
if (process.platform === 'win32') process.env.APPDATA = FAKE_APPDATA;
else if (process.platform === 'darwin') process.env.HOME = FAKE_APPDATA;
else process.env.XDG_CONFIG_HOME = FAKE_APPDATA;
process.env.BOOKFORGE_USERDATA_DIR = path.join(ROOT, 'userdata');
/*
 * THE VENUE IS STATED, once, for this whole keeper.
 *
 * Since 2.6 every text act asks where it runs, and this file is about what the
 * ENGINE does — what the binary refuses, what it admits, and what this app does
 * with either answer. It used to state its venue by turning the legacy
 * local-render switch on. That switch and the local text-engine arm behind it
 * are DELETED (docs/LEGACY-REMOVAL.md), so the act goes to a Crucible server or
 * is refused by name — and a temp userData has none, which would make every
 * check below meet "no Crucible server is available to the queue": a true
 * sentence about a machine nobody configured, and not the question asked here.
 *
 * So the keeper brings its OWN server: a fake Crucible on loopback, written
 * into a REGISTRY of ours under an ordinary name.
 *
 * It used to be named through the pairing file, because a loopback address had
 * nowhere else to go: the registry refused one by name, since the server on
 * this machine was a reserved name read from its own config. Owen's ruling of
 * 2026-09-15 deleted that — a Crucible on `127.0.0.1` is registered exactly
 * like one across the tailnet — so the fixture takes the door the app takes.
 * `$CRUCIBLE_HOME` still points anything that looks for a connect code at a
 * directory of ours, so nothing here touches whatever Crucible is running on
 * this box.
 *
 * The VENUE DECISION itself is `tools/test-crucible-text-acts.js`'s subject;
 * what this file needs from it is only that it answers.
 */
const CRUCIBLE_HOME = path.join(ROOT, 'crucible-home');
fs.mkdirSync(CRUCIBLE_HOME, { recursive: true });
process.env.CRUCIBLE_HOME = CRUCIBLE_HOME;
/** What THIS fixture calls its fake. An ordinary registry name, nothing reserved. */
const VENUE = 'clean-door-fake';
fs.writeFileSync(
  path.join(FAKE_APPDATA, 'BookForge', 'crucible-routing.json'),
  JSON.stringify({ order: [VENUE], disabled: [], newJobsWaitFor: 'top-ranked' }, null, 2),
  'utf8');

require(path.join(REPO, 'cli', 'electron-stub.js'));

const door = require(path.join(DIST, 'narration-clean-text.js'));
const epub = require(path.join(DIST, 'epub-processor.js'));
const hostQueue = require(path.join(DIST, 'foundry-host-queue.js'));
const { NARRATION_TEXT_FAILSAFE_NOTICE } =
  require(path.join(REPO, 'dist', 'shared', 'processing', 'narration-text-notice.js'));

const { startFakeCrucible, settingsRoutes, sessionRoutes, ENGINE_INFO_FIELDS } =
  require(path.join(REPO, 'tools', 'fake-crucible.js'));

/** What the fake names for the `clean` class — `settingsRoutes`' own default. */
const CRUCIBLE_CLEAN_MODEL = 'qwen3.5-9b';

/** One `GET /v1/models` row in the shape the SDK's `readModelInfo` requires. */
function modelRow(id, resident) {
  return {
    id, family: 'qwen3.5', params_b: 9, revision: 'abc1234', fingerprint: `${id}@abc1234`,
    modalities: ['text'], backend_supported: true, installed: true, weights_of: null, resident,
    loadable: true, reason: null, memory_bytes_estimate: 19000000000,
    context_default: 32768, max_model_len: 32768, form: null, form_reason: null, forms: null,
  };
}

/**
 * Start the keeper's own Crucible and write the pairing line that names it.
 *
 * Called from the runner, before the first check: the port is only known once
 * the socket is listening, and the registry is read at CALL time, so the file
 * can be written after the door module has been required.
 */
async function startVenue() {
  // The server resolves the act to what it serves: this fake serves one model.
  const settings = settingsRoutes({ resolveModelFor: () => CRUCIBLE_CLEAN_MODEL });
  const sessions = sessionRoutes();
  const fake = await startFakeCrucible(async (req, res, ctx) => {
    if (ctx.url.pathname === '/v1/models' && req.method === 'GET') {
      // A BARE ARRAY — `models()` asks `asArray` of the body itself.
      ctx.send(res, 200, [modelRow(CRUCIBLE_CLEAN_MODEL, true)]);
      return true;
    }
    /*
     * `GET /v1/info`, BECAUSE THE ENDPOINT IS THE ENGINE'S AND NOT THE
     * REGISTERED ADDRESS (crucible PHASE17 §6, `crucible/engine-resolve.ts`).
     * A registered address can be an ORCHESTRATOR — zero job types, one engine
     * managed — and a chat sent to one ends in `job_type_not_served`, so the
     * door reads the role and follows at most one hop. This fake IS the engine,
     * which is what `role: engine` says; the answer is cached for a minute, so
     * this is one read for the whole run and not one per act.
     */
    if (ctx.url.pathname === '/v1/info' && req.method === 'GET') {
      ctx.send(res, 200, {
        // Every field the SDK's strict reader demands of a current server (`features`, …).
        ...ENGINE_INFO_FIELDS,
        server: { name: 'clean-door-fake', version: '0.6.0', api_version: 1 },
        host: {
          platform: 'linux', arch: 'x86_64', backend: 'cuda-linux',
          gpu: { vendor: 'nvidia', name: 'fake', vram_bytes: 25757220864 },
        },
        job_types: ['llm'],
        capabilities: [{ job_type: 'llm', models: [] }],
        role: 'engine',
        managed_by: null,
      });
      return true;
    }
    if (await sessions.handler(req, res, ctx)) return true;
    return settings.handle(req, res, ctx);
  });
  const { port } = new URL(fake.url);
  fs.writeFileSync(
    path.join(FAKE_APPDATA, 'BookForge', 'crucible-servers.json'),
    JSON.stringify({ servers: [{
      name: VENUE,
      url: `http://127.0.0.1:${port}`,
      token: 'test-token-abcd',
      added: '2026-09-15T00:00:00.000Z',
    }] }, null, 2),
    'utf8');
  return fake;
}

let passed = 0;
const failures = [];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ─────────────────────────────────────────────────────────────────────────────
// A tiny EPUB, written by hand
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A minimal STORED (uncompressed) zip — `test-foundry-narration-stamp`'s writer,
 * for its reason: this keeper must not depend on a zip tool being on the
 * machine, and `mimetype` must be first and stored or every reader downstream
 * refuses the file.
 */
function writeZip(outPath, entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = zlib.crc32 ? zlib.crc32(entry.data) : crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + entry.data.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  fs.writeFileSync(outPath, Buffer.concat([...locals, centralBytes, end]));
}

/** CRC-32, for the node builds whose zlib has none. */
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

/** A one-chapter publisher's EPUB. Carries NO `data-bf-*` stamps of its own. */
function writeFixtureEpub(outPath, sentence) {
  const opf = Buffer.from(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">\n'
    + '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
    + '    <dc:identifier id="bookid">urn:uuid:bf-clean-door-fixture</dc:identifier>\n'
    + '    <dc:title>A Failsafe Fixture</dc:title>\n'
    + '    <dc:language>en</dc:language>\n'
    + '  </metadata>\n'
    + '  <manifest>\n'
    + '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n'
    + '    <item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>\n'
    + '  </manifest>\n'
    + '  <spine><itemref idref="c1"/></spine>\n'
    + '</package>\n', 'utf8');
  const nav = Buffer.from(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en">\n'
    + '<head><title>Contents</title></head><body><nav epub:type="toc"><ol>\n'
    + '<li><a href="chapter1.xhtml">Chapter One</a></li>\n'
    + '</ol></nav></body></html>\n', 'utf8');
  const chapter = Buffer.from(
    '<?xml version="1.0" encoding="utf-8"?>\n'
    + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en">\n'
    + '<head><title>Chapter One</title></head>\n<body>\n'
    + '<section id="chapter1"><h1 id="ch1-title">Chapter One</h1>\n'
    + `<p id="ch1-p1">${sentence}</p>\n</section>\n</body></html>\n`, 'utf8');
  writeZip(outPath, [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8') },
    {
      name: 'META-INF/container.xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
        + '<rootfiles><rootfile full-path="OEBPS/content.opf" '
        + 'media-type="application/oebps-package+xml"/></rootfiles></container>\n', 'utf8'),
    },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/chapter1.xhtml', data: chapter },
  ]);
}

function writeAppSettings(settings) {
  const userData = process.platform === 'darwin'
    ? path.join(FAKE_APPDATA, 'Library', 'Application Support', 'BookForge')
    : path.join(FAKE_APPDATA, 'BookForge');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(
    path.join(userData, 'app-settings.json'), JSON.stringify(settings, null, 2), 'utf8');
  return userData;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. The pure parts
// ─────────────────────────────────────────────────────────────────────────────

test('the progress pattern reads the engine\'s counter and NOTHING else on that prefix', () => {
  assert.deepStrictEqual(door.parseCleanTextProgress('clean-text: 412/2081'),
    { done: 412, total: 2081 });
  assert.deepStrictEqual(door.parseCleanTextProgress('  clean-text: 1/1  '), { done: 1, total: 1 });
  // The engine writes many other lines on this prefix. Matching a count out of
  // one of them would draw a progress bar off a sentence.
  for (const line of [
    'clean-text: 456 blocks, 87 changed, 3 edits refused in 91s',
    'clean-text: 12 answer(s) are banked in C:\\x\\out.epub.clean-bank.jsonl; 3 of 4 block(s)',
    'clean-text: REFUSED a punctuation span in OEBPS/c1.xhtml#2 — "  " would have become " "',
    'clean-text: LEFT AS PRINTED — OEBPS/c1.xhtml#7: it holds an entity this program does not decode',
    'clean-text: punctuation (s1) rewrote 4 span(s) across 2 block(s); 0 refused.',
  ]) {
    assert.strictEqual(door.parseCleanTextProgress(line), null, line);
  }
});

test('the sidecars are named where the engine writes them', () => {
  const out = path.join(ROOT, 'names', 'book.epub');
  assert.strictEqual(door.cleanTextStampSidecar(out), `${path.resolve(out)}.stamp.json`);
  assert.strictEqual(door.cleanTextReceiptPath(out), `${path.resolve(out)}.receipt.json`);
  assert.strictEqual(door.cleanTextBankPath(out), `${path.resolve(out)}.clean-bank.jsonl`);
});

test('the argv names the Crucible endpoint and model, and nothing from app-settings', () => {
  /*
   * The door used to read Foundry's app-settings (`cleanTextModel`, `ollamaUrl`,
   * `vllmUrl`, `llmServer`) and report them as what ran, though every run since
   * 2026-09-15 went to a Crucible that overrode both. Owen, 2026-12-05: a model
   * named by default is a bug. So the argv takes the venue's endpoint and model,
   * `--model` is always on the line, and there is no `--server` (foundry 646e8a1).
   */
  assert.deepStrictEqual(
    door.cleanTextArgs('/in.epub', '/out.epub', { endpoint: 'http://pc:7100/v1/openai', model: 'qwen4-35b-a3b' }),
    [
      'clean-text', '--epub', '/in.epub', '--out', '/out.epub',
      '--endpoint', 'http://pc:7100/v1/openai', '--model', 'qwen4-35b-a3b',
      // The Clean text box as it opens (Owen, 2026-09-29), spelled on the line.
      '--remove-references', 'on',
    ]);
  assert.strictEqual(typeof door.cleanTextEngineSettingsIn, 'undefined',
    'the app-settings reader is gone; a run names what Crucible resolved');
});

test('--out equal to --epub is refused HERE, before any spawn', async () => {
  const book = path.join(ROOT, 'same.epub');
  writeFixtureEpub(book, 'Nothing happens.');
  await assert.rejects(
    () => door.cleanTextEpub({ epubPath: book, outPath: book }),
    (err) => /write its result over the book it is reading/.test(err.message));
});

test('no version floor stands in front of the failsafe door any more', () => {
  // `FOUNDRY_VERSION_FOR_CLEAN_TEXT_EPUB` (1.2.0) refused an engine without the
  // `--epub` door. The engine is vendored with foundry-app now, so it has the
  // door by construction — asked below by running it — and the floors went with
  // the downloaded engine.
  for (const name of [
    'FOUNDRY_VERSION_FOR_CLEAN_TEXT', 'FOUNDRY_VERSION_FOR_CLEAN_TEXT_EPUB',
    'foundryTooOldForCleanText', 'foundryTooOldForCleanTextEpub',
  ]) {
    assert.strictEqual(hostQueue[name], undefined, `${name} is back`);
  }
  const help = runEngine(['clean-text', '--help'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(help.includes('--epub'), 'the vendored engine has no `clean-text --epub` door');
});

test('the failsafe notice is ONE constant, and it says the three things it must', () => {
  const notice = NARRATION_TEXT_FAILSAFE_NOTICE;
  assert.ok(/in place/.test(notice), 'that it cleans the exported EPUB in place');
  assert.ok(/re-export/.test(notice), 'that a re-export loses it');
  assert.ok(/Foundry/.test(notice), 'and that the hosted step is the standard method');
  // Both offer surfaces use the constant rather than a paraphrase of it.
  for (const file of [
    path.join(REPO, 'src', 'app', 'features', 'studio', 'components', 'narration-modal',
      'narration-modal.component.ts'),
    path.join(REPO, 'src', 'app', 'features', 'studio', 'components', 'studio-versions',
      'studio-versions.component.ts'),
  ]) {
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(source.includes('NARRATION_TEXT_FAILSAFE_NOTICE'),
      `${path.basename(file)} shows the shared notice`);
    assert.ok(source.includes("from '@shared/processing/narration-text-notice'"),
      `${path.basename(file)} imports it rather than writing its own`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The real engine, no model
// ─────────────────────────────────────────────────────────────────────────────

test('the engine REFUSES a book with none of its stamps, and the door says so verbatim', async () => {
  const book = path.join(ROOT, 'unstamped.epub');
  writeFixtureEpub(book, 'On 23/3/1933 the committee approved $5,000.');
  await assert.rejects(
    () => door.cleanTextEpub({ epubPath: book, outPath: path.join(ROOT, 'unstamped.out.epub') }),
    (err) => {
      // The whole spawn path ran: the floor passed, the argv was accepted, the
      // engine read the file and refused it, and its own sentence — which names
      // the remedy — reached the caller instead of a paraphrase. Since the book's
      // context is measured before the model loads (2026-11-12), the engine's
      // first look at the file is that measuring run, so that is where it refuses.
      assert.ok(/not a foundry-converted book/.test(err.message), err.message);
      assert.ok(/epub-stamp/.test(err.message),
        `the engine's remedy must survive to the user: ${err.message}`);
      return true;
    });
});

test('`foundry epub-stamp` makes a book this door can clean', () => {
  const printed = path.join(ROOT, 'printed.epub');
  writeFixtureEpub(printed, 'On 23/3/1933 the committee approved $5,000.');
  const stamped = path.join(ROOT, 'stamped.epub');
  runEngine(['epub-stamp', '--epub', printed, '--out', stamped],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(fs.existsSync(stamped), 'epub-stamp wrote nothing');
  const bytes = fs.readFileSync(stamped).toString('binary');
  assert.ok(bytes.includes('data-bf-cat'),
    'the stamped book carries the categories clean-text admits a book by');
});

test('a STAMPED book is ADMITTED, and the run dials the VENUE\'s endpoint', async () => {
  /*
   * THE WHOLE RUN, OVER A REAL STAMPED BOOK, WITH NO MODEL BEHIND THE ENDPOINT
   * — the fake Crucible serves capability and residency but not the OpenAI
   * door, so the engine admits the book, walks its stamped blocks, runs the
   * punctuation stage, and then cannot reach a model. Everything this app is
   * responsible for has happened by then: the floor, the venue, the argv, the
   * spawn, the progress plumbing, and the engine's own sentence carried back
   * out.
   *
   * Deterministic, and that is why it is the gate rather than the live leg
   * below: a 404 from a socket we own takes milliseconds and depends on nothing
   * that is running on the machine.
   *
   * ── WHAT THE APP-SETTINGS WRITE IS FOR NOW ───────────────────────────────
   *
   * It used to NAME the endpoint and the model this run would use, because the
   * act ran on the local text engines. That arm is deleted
   * (docs/LEGACY-REMOVAL.md) and the answer belongs to the SERVER — crucible
   * `docs/PHASE15-HOST.md` §5.3, *"the cleanup door sends `capability.selected`
   * … and nothing else"*. So the same write is kept for the opposite reason: a
   * dead port and a model that does not exist are set HERE, and neither may
   * appear on the line. If app-settings ever reached the spawn again, this is
   * the check that says so.
   */
  writeAppSettings({ cleanTextModel: 'nothing-is-here:0b', ollamaUrl: 'http://127.0.0.1:1' });
  const printed = path.join(ROOT, 'admitted.epub');
  writeFixtureEpub(printed, 'On 23/3/1933 the committee approved $5,000.');
  const stamped = path.join(ROOT, 'admitted.stamped.epub');
  runEngine(['epub-stamp', '--epub', printed, '--out', stamped],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  await assert.rejects(
    () => door.cleanTextEpub({
      epubPath: stamped, outPath: path.join(ROOT, 'admitted.cleaned.epub'),
    }),
    (err) => {
      assert.ok(!/epub-stamp/.test(err.message),
        `a stamped book must be ADMITTED, not refused: ${err.message}`);
      assert.ok(/punctuation \(s1\)/.test(err.message),
        `stage 1 must have run over the book's blocks: ${err.message}`);
      /*
       * THE ENDPOINT, AND NOT THE MODEL, and that is the engine's shape rather
       * than a gap here: it probes the listing before it ever names a tag, so
       * an unusable endpoint is reported without one. What model a run asks for
       * is proved by the live leg below.
       *
       * It must be the VENUE's OpenAI base — `<url>/openai` on the server the
       * routing record chose — and it must NOT be the app-settings URL written
       * above, which is the shape the deleted local arm had.
       */
      assert.ok(/\/openai\/v1\/models/.test(err.message),
        `the venue's OpenAI base must be the one it dialled: ${err.message}`);
      assert.ok(!/127\.0\.0\.1:1\//.test(err.message),
        `app-settings' ollamaUrl reached the spawn: ${err.message}`);
      assert.ok(!/nothing-is-here/.test(err.message),
        `app-settings' cleanTextModel reached the spawn: ${err.message}`);
      /*
       * THE ENGINE'S OWN SENTENCE, and it has moved TWICE — each time because
       * the condition underneath it changed, never to loosen the check.
       *
       * Through foundry 1.2.0 an unreachable endpoint said `ollama serve`;
       * `646e8a1` (v1.3.0) deleted the Ollama transport and it became *"uses an
       * OpenAI-compatible inference server and never starts one"*. Both were
       * the diagnosis for a port with NOTHING on it, which is what this run had
       * while the endpoint came from app-settings.
       *
       * It no longer does: the endpoint is the VENUE's, and the venue is a
       * server that IS listening — it serves capability and residency and does
       * not serve the OpenAI door. So the engine's diagnosis for this run is
       * its OTHER one, *"Something is listening there, but it is not an
       * OpenAI-compatible server"*, and it is the more informative of the two.
       *
       * What is held is unchanged and is the whole point: the ENGINE's own
       * words reach the user instead of being swallowed into a generic failure.
       * It now also proves the endpoint was REACHED rather than merely composed.
       */
      assert.ok(/not an OpenAI-compatible server/.test(err.message),
        `the engine's own diagnosis must survive to the user: ${err.message}`);
      return true;
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. The real engine, with a model
// ─────────────────────────────────────────────────────────────────────────────

test('a REAL cleanup stamps the book, and this app\'s own gate reads it', async () => {
  /*
   * ── OPT-IN, AND THE REASON IS MEASURED ────────────────────────────────────
   *
   * This leg is not a gate, because what it depends on is not this repository.
   * Run twice on the same machine on 2026-09-05 it took 175s and then TIMED OUT
   * at the engine's own 300s inactivity ceiling — same book, same model
   * (`cogito:8b`, which thinks), different VRAM weather. A keeper that goes red
   * because a shared ollama was loading somebody else's model is a keeper people
   * learn to ignore, and retrying it would be a band-aid over a real answer.
   *
   * So it runs when it is ASKED for: `BOOKFORGE_CLEAN_TEXT_LIVE=1`, on the
   * Crucible the routing record answers with, and the model that server resolves
   * for the `clean` act — or `BOOKFORGE_CLEAN_TEXT_MODEL` naming a Crucible id
   * to measure a candidate. The deterministic half of the same wire — a stamped
   * book admitted, walked and carried to the model — is the case above, and it
   * is what the gate rests on.
   */
  if (process.env.BOOKFORGE_CLEAN_TEXT_LIVE !== '1') {
    console.log(
      '      SKIPPED BY NAME — the live leg loads a real model and its runtime is the machine\'s, '
      + 'not this repo\'s. Run it with BOOKFORGE_CLEAN_TEXT_LIVE=1 (and optionally '
      + 'BOOKFORGE_CLEAN_TEXT_MODEL=<crucible model id>).');
    return;
  }
  const named = process.env.BOOKFORGE_CLEAN_TEXT_MODEL?.trim();

  const printed = path.join(ROOT, 'live.epub');
  writeFixtureEpub(printed, 'On 23/3/1933 the committee approved $5,000.');
  const stamped = path.join(ROOT, 'live.stamped.epub');
  runEngine(['epub-stamp', '--epub', printed, '--out', stamped],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  const cleaned = path.join(ROOT, 'live.cleaned.epub');
  const seen = [];
  // A ceiling, so a wedged model is a named failure rather than a keeper that
  // never returns. Two blocks of one short sentence each.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 420_000);
  let outcome;
  try {
    outcome = await door.cleanTextEpub({
      epubPath: stamped,
      outPath: cleaned,
      signal: stop.signal,
      onProgress: (done, total) => seen.push(`${done}/${total}`),
      ...(named ? { chosenModel: named } : {}),
    });
  } finally {
    clearTimeout(timer);
  }

  assert.ok(seen.length > 0, 'the door saw no `clean-text: N/M` line to draw a bar from');
  if (named) assert.strictEqual(outcome.ran.model, named, 'it ran the model the job named');
  else assert.ok(outcome.ran.model.length > 0, 'it reports the model the server resolved');
  assert.ok(/\/v1\/openai$/.test(outcome.ran.endpoint), outcome.ran.endpoint);

  // The receipt: the shape the ledger row is written from.
  assert.strictEqual(outcome.receipt.punctuationSpec, outcome.stamp.punctuationSpec);
  assert.strictEqual(outcome.receipt.normalizerVersion, outcome.stamp.normalizerVersion);
  assert.ok(Array.isArray(outcome.receipt.units) && outcome.receipt.units.length > 0,
    'the receipt names the blocks it cleaned');
  assert.ok(fs.existsSync(door.cleanTextStampSidecar(cleaned)), 'the stamp sidecar is beside --out');

  // THE STAMP, THROUGH BOOKFORGE'S OWN PARSER — the wire this keeper exists for.
  const stamp = await epub.readNarrationTextStamp(cleaned);
  assert.notStrictEqual(stamp, null, 'no bookforge:narration-text meta in the cleaned OPF');
  assert.strictEqual(stamp.stampVersion, epub.NARRATION_TEXT_STAMP_VERSION);
  assert.strictEqual(stamp.model, model);
  assert.strictEqual(typeof stamp.punctuationRefused, 'number');

  // AND THE FILE GATE, which is what the render door asks.
  const gate = await door.narrationTextGate(cleaned);
  assert.strictEqual(gate.ok, true, gate.ok ? '' : `${gate.state}: ${gate.reason}`);
  // The book it READ is untouched: the engine writes a new one, always.
  const before = await door.narrationTextGate(stamped);
  assert.strictEqual(before.ok, false, 'the input must not have been stamped in place');
  assert.strictEqual(before.state, 'missing');
});

// ─────────────────────────────────────────────────────────────────────────────

(async () => {
  const venue = await startVenue();
  try {
    for (const t of tests) {
      try {
        await t.fn();
        passed += 1;
        console.log(`  ok  ${t.name}`);
      } catch (err) {
        failures.push(t.name);
        console.error(`  FAIL  ${t.name}\n        ${err && err.message}`);
      }
    }
  } finally {
    await venue.close();
  }
  console.log(`\nclean-text door: ${passed}/${tests.length} passed`);
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* temp */ }
  process.exit(failures.length === 0 ? 0 : 1);
})();
