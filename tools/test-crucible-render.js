#!/usr/bin/env node
/**
 * THE GENERATION STEP ON SOMEBODY ELSE'S CARD, AND THE FIVE WAYS IT GOES WRONG SILENTLY.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-crucible-render.js
 *
 * `electron/crucible/render.ts` is the seam item 2.4 adds: when a parallel TTS
 * job names a Crucible server, the chunks the prep packed are submitted as ONE
 * `tts` job, the engine's guard verdicts come back on the `chunk` events, and
 * the FLACs are downloaded into the session's sentences directory so assembly
 * cannot tell which machine rendered the book.
 *
 * It drives a FAKE Crucible — an in-process HTTP server speaking the same
 * routes — because the real one needs a card and the card is fine-tuning. What
 * a fake can prove is exactly the set of things that would otherwise be found
 * on a real book, at 3 a.m., after two hours of GPU:
 *
 *  1. **Every chunk is in the submit.** The whole book goes up in one job, on
 *     purpose: it is what gives the server a denominator and therefore the
 *     progress bar a real percentage. A caller that submitted a chapter at a
 *     time would look identical until you watched the bar.
 *  2. **The server's fraction reaches the caller.** BookForge must not re-derive
 *     a percentage from files on disk while the server is reporting its own.
 *  3. **One ledger record per chunk, carrying the SERVER's verdict.** The guard
 *     belongs to the model (Owen, 2026-09-13). A render that recorded nothing,
 *     or recorded `unknown`, would report a book as flawless by saying nothing
 *     about it — which is the failure `chunk-guard-ledger.ts` exists to refuse.
 *  4. **`<index>.flac` lands under the LOCAL naming**, in the directory a local
 *     render writes to, because every consumer downstream — resume, the coverage
 *     audit, RVC, assembly — reads exactly that.
 *  5. **A 409 `server_busy` fails the render, naming the holder.** NO FALLBACK
 *     to the local card: rendering the book here instead would take a GPU
 *     somebody else is using and finish the book in whatever voice this machine
 *     happened to have.
 *  6. **Cancel reaches the server.** Dropping the event stream would leave that
 *     server rendering the rest of the book, holding its exclusive lane, and the
 *     next thing BookForge submitted would be refused by a job the user thinks
 *     they stopped.
 *
 * No GPU, no model, no network beyond 127.0.0.1.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Module = require('module');
const { skipLine } = require('./keeper-skip.js');
// The render door's own two refusals and the three provenance fields a `done`
// carries since 2026-09-19, declared once in the shared fake so three keepers do
// not carry three copies of one server's contract.
const { refuseRenderParams, renderDoneProvenance } = require('./fake-crucible');

const REPO = path.resolve(__dirname, '..');
const RENDER = path.join(REPO, 'dist', 'electron', 'crucible', 'render.js');

if (!fs.existsSync(RENDER)) {
  console.log(skipLine('dist/electron/crucible/render.js is not built — run '
    + 'npx tsc -p tsconfig.electron.json'));
  process.exit(0);
}

// ─────────────────────────────────────────────────────────────────────────────
// A userData of our own, and an electron that answers for it
//
// `electron/crucible/servers.ts` reads the registry out of
// `app.getPath('userData')` at CALL time. The same interception cli/electron-
// stub.js uses, pointed at a temp directory, so this suite reads and writes its
// OWN registry and can never see (or clobber) the real one.
// ─────────────────────────────────────────────────────────────────────────────

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-crucible-render-'));
const USER_DATA = path.join(WORK, 'userData');
fs.mkdirSync(USER_DATA, { recursive: true });

const electronStub = {
  app: {
    getPath(name) {
      if (name === 'userData') return USER_DATA;
      if (name === 'temp') return os.tmpdir();
      throw new Error(`test electron stub: app.getPath('${name}') is not stubbed`);
    },
    getAppPath: () => REPO,
    isPackaged: false,
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => [] },
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.apply(this, arguments);
};

const render = require(RENDER);
const ledger = require(path.join(REPO, 'dist', 'electron', 'chunk-guard-ledger.js'));
const servers = require(path.join(REPO, 'dist', 'electron', 'crucible', 'servers.js'));

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err && err.message}`);
    process.exitCode = 1;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The fake Crucible
//
// It speaks the routes the SDK actually calls, in the shapes the SDK actually
// parses — a fake that answered a looser shape would pass this suite and fail
// against a real server, which is worse than no suite. Every frame below is
// built from crucible/jobs/tts/render.py and the SDK's own readers.
// ─────────────────────────────────────────────────────────────────────────────

/** The `pace` block every voice row carries. Shape from readVoicePace(). */
const FAKE_PACE = {
  pace_chars_per_sec: 17.28,
  max_chars_per_sec: 22.46,
  min_chars_per_sec: 13.29,
  target_chars: null,
  safe_min_chars: 400,
  safe_max_chars: 800,
};

function voiceRow(id, over) {
  return Object.assign({
    id,
    display: id, orphan: false,
    kind: 'checkpoint',
    language: 'en',
    narrator_engine: 'higgs-v3',
    backend_supported: true,
    installed: true,
    resident: false,
    loadable: true,
    reason: null,
    revision: 'abc1234',
    fingerprint: `${id}@abc1234`,
    memory_bytes_estimate: 19000000000,
    estimate_basis: 'declared',
    max_chars: 800,
    sample_rate: 24000,
    takes: 1,
    // Required on every row since the 0.6.0 SDK (PHASE3-TTS.md §5's amendment):
    // false for a checkpoint, whose voice is in its weights, true for the
    // `zeroshot` row, which is the base weights plus somebody's clip.
    needs_reference: false,
    edges: { pads: false, fade_in_ms: 10, fade_out_ms: 25 },
    // `[voice.serving]` — what the server under narrator is sized by. Required
    // on every row since 2026-09-19 (crucible docs/PHASE18-UNCERTIFIED.md 4.0):
    // `max_num_seqs` is the ceiling a render's `width` must not exceed, and the
    // SDK refuses a row without the block rather than inventing one.
    serving: {
      max_num_seqs: 4, max_num_seqs_note: 'measured 2026-09-19 on a 24 GB card',
      mem_fraction: 0.6, mem_fraction_note: 'measured beside it',
      context_length: 4096, context_length_note: 'the engine was started at it',
    },
    pace: FAKE_PACE,
  }, over || {});
}

/** A real `GuardPlan.verdict()` object, shaped from PHASE6-REMOTE-RENDER.md §3. */
function verdictObject(word) {
  return {
    verdict: word,
    clean: word === 'clean',
    parts: 1,
    band: {
      max_chars_per_sec: 22.46, min_chars_per_sec: 13.29,
      reference: 17.28, observed: 4, warm: false,
    },
    takes: word === 'clean' ? [] : [{ index: 0, action: word, chars: 120, seconds: 7.1 }],
  };
}

/** The provenance sidecar, in the shape the SDK's readProvenance() demands. */
function provenanceFor(name, voice) {
  return {
    server: { name: 'fake-crucible', version: '0.5.0' },
    backend: 'cuda-linux',
    job_type: 'tts',
    model: { id: voice, revision: 'abc1234', fingerprint: `${voice}@abc1234` },
    params: { language: 'en', take: 0 },
    started: '2026-09-13T20:00:00Z',
    finished: '2026-09-13T20:04:00Z',
    artifact: name,
  };
}

/**
 * One fake server. `behaviour` decides what it does with a submit:
 *   'render' — the happy path, one chunk/artifact/progress triple per chunk
 *   'busy'   — 409 server_busy with the holder named
 *   'held'   — 409 session_open: another client's queue SESSION holds the machine
 *   'cancel' — streams two chunks, then waits for DELETE and ends `cancelled`
 */
function startFakeCrucible(behaviour, rows) {
  const state = {
    submitted: [],          // every POST /v1/jobs body
    cancelled: [],          // every DELETE /v1/jobs/<id>
    voicesAsked: 0,
    jobs: new Map(),        // id -> {voice, chunks}
    // PK11: what a reconnect asked for, and what was fetched — the two things
    // "the stream was re-opened at the right place" is read from.
    eventsRequests: [],     // {jobId, lastEventId}
    artifactsAsked: [],     // every GET /v1/jobs/<id>/artifacts/<name>
  };
  let nextJob = 1;
  /** How many times the event stream has been opened, across reconnects. */
  let eventOpens = 0;

  const send = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(text);
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname;

    if (route === '/v1/voices' && req.method === 'GET') {
      state.voicesAsked += 1;
      // `rows` lets a check serve a row this fake does not otherwise produce —
      // an UNMEASURED voice, whose pace rates are null. Since 2026-09-19 that is
      // a real row a real server sends (a screening checkpoint: absence
      // propagates as absence, never as an inherited number).
      return send(res, 200, rows || [voiceRow('mistborn'), voiceRow('deathstalker')]);
    }

    if (route === '/v1/jobs' && req.method === 'POST') {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        state.submitted.push(body);
        // THE DOOR REFUSES WHAT THE REAL DOOR REFUSES. A fake that swallowed
        // `retake: true` with no band would let the claim below ("a book render
        // is always guarded, against the row's own rates") pass as a comment.
        const badParams = refuseRenderParams(body.params);
        if (badParams) {
          return send(res, badParams.status,
            { error: { code: badParams.code, message: badParams.message } });
        }
        if (behaviour === 'busy') {
          return send(res, 409, {
            error: {
              code: 'server_busy',
              message: 'one job at a time, and it is not yours',
              details: {
                holder: 'foundry',
                job_id: 'j-held',
                type: 'tts',
                model: 'deathstalker',
                status: 'running',
                since: '2026-09-13T19:00:00Z',
                progress: 0.62,
                message: '640 of 1030 chunk(s) rendered',
              },
            },
          });
        }
        if (behaviour === 'held') {
          // Crucible 1.0.76: while another client's queue session is open,
          // a job sent without `queue` is refused `409 server_busy` with
          // `details.door: "session"` — the SDK's `CrucibleSessionHeld`.
          return send(res, 409, {
            error: {
              code: 'server_busy',
              message: "session ses-held of 'foundry@my-pc' for 'translate' holds this server",
              details: {
                door: 'session', holder: 'foundry@my-pc', session_id: 'ses-held',
                act: 'translate', model: 'qwen3.8-27b-4bit', status: 'open',
                since: '2026-09-18T01:00:00+00:00',
              },
            },
          });
        }
        const id = `job-${nextJob++}`;
        state.jobs.set(id, { voice: body.model, chunks: body.params.chunks });
        return send(res, 200, { job_id: id });
      });
      return undefined;
    }

    const events = /^\/v1\/jobs\/([^/]+)\/events$/.exec(route);
    if (events && req.method === 'GET') {
      const jobId = decodeURIComponent(events[1]);
      const job = state.jobs.get(jobId);
      assert.ok(job, `the fake was asked for events of an unknown job: ${events[1]}`);
      eventOpens += 1;
      // A REAL CRUCIBLE REPLAYS ABOVE `Last-Event-ID` AND NO FURTHER, which is
      // the whole mechanism a reconnect rests on (PK11).
      const lastSeen = Number(req.headers['last-event-id'] || 0);
      state.eventsRequests.push({ jobId, lastEventId: lastSeen });
      if (behaviour === 'restarts' && eventOpens > 1) {
        // THE SERVER CAME BACK WITHOUT THE JOB. Nothing is running there.
        return send(res, 404, { error: { code: 'unknown_job', message: 'no such job here' } });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      let id = 0;
      const frame = (name, data) => {
        id += 1;
        if (id <= lastSeen) return;
        res.write(`id: ${id}\nevent: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      /**
       * The blip: the socket dies mid-book, on the FIRST open only.
       *
       * `drops-once` dies after the SECOND chunk so that the run before the
       * break has reported writes of its own — which is what makes the
       * render's `written` tally provably a sum across runs rather than
       * whatever the last one happened to write.
       */
      const dropsAfterChunk = eventOpens !== 1 ? null
        : behaviour === 'drops-once' ? 1
        : behaviour === 'restarts' ? 0
        : null;
      const total = job.chunks.length;
      frame('started', { waited_s: 0 });
      frame('progress', {
        fraction: 0, message: `rendering ${total} chunk(s) at take 0`,
        rendered: 0, failed: 0, total,
      });

      // How far this run gets before it is told to stop.
      const upTo = behaviour === 'cancel' ? Math.min(2, total) : total;
      const names = [];
      for (let n = 0; n < upTo; n++) {
        const chunk = job.chunks[n];
        const verdict = n === 1 ? 'rerolled' : 'clean';
        frame('chunk', {
          index: chunk.index,
          seconds: 7.1,
          chars: chunk.text.length,
          chars_per_sec: chunk.text.length / 7.1,
          tokens: null,
          capped: null,
          take: 0,
          guard: verdictObject(verdict),
        });
        const name = `${chunk.index}.flac`;
        names.push(name);
        frame('artifact', { name });
        frame('progress', {
          fraction: (n + 1) / total,
          message: `${n + 1} of ${total} chunk(s) rendered`,
          rendered: n + 1, failed: 0, total,
        });
        if (dropsAfterChunk !== null && n === dropsAfterChunk) {
          // A proxy reset, a restarted uvicorn, a tailnet blip. The render is
          // still going over here; only the socket died. The delay is long
          // enough that the downloads announced so far have certainly landed
          // and been reported — a file written but never yielded is on disk
          // and out of the tally, and this keeper is about the tally.
          setTimeout(() => res.destroy(), 120);
          return undefined;
        }
      }

      if (behaviour === 'goes-quiet') {
        /*
         * THE WEDGED SERVER (bug hunt C2). The socket stays OPEN and nothing
         * more is written — no terminal frame, no end() — which is what a live
         * uvicorn in front of a stuck worker looks like to a client. When the
         * DELETE arrives it answers the way a real one does.
         */
        const waitForQuietCancel = setInterval(() => {
          if (state.cancelled.length === 0) return;
          clearInterval(waitForQuietCancel);
          frame('cancelled', { status: 'cancelled' });
          res.end();
        }, 10);
        req.on('close', () => clearInterval(waitForQuietCancel));
        return undefined;
      }

      if (behaviour === 'cancelled-elsewhere') {
        /*
         * SOMEBODY ELSE'S DELETE. An operator's `crucible api … job cancel`,
         * another client taking the lane, the server settling its own card:
         * the job ends `cancelled` and this app never asked for it.
         */
        frame('cancelled', { status: 'cancelled' });
        res.end();
        return undefined;
      }

      if (behaviour === 'cancel') {
        // Hold the stream open until the DELETE arrives, then end `cancelled` —
        // which is exactly what a real Crucible does with a running job.
        const waitForCancel = setInterval(() => {
          if (state.cancelled.length === 0) return;
          clearInterval(waitForCancel);
          frame('cancelled', { status: 'cancelled' });
          res.end();
        }, 10);
        req.on('close', () => clearInterval(waitForCancel));
        return undefined;
      }

      frame('done', {
        artifacts: names,
        rendered: upTo,
        failed: [],
        take: 0,
        sample_rate: 24000,
        // WHAT RAN, asserted by the server (2026-09-19). The SDK reads
        // `sampling` and `voice` strictly and requires `width` to be present
        // even when it is null, so a fake that omitted them would be a fake of a
        // server nobody can build.
        ...renderDoneProvenance(job.voice, 0),
      });
      res.end();
      return undefined;
    }

    const artifact = /^\/v1\/jobs\/([^/]+)\/artifacts\/(.+)$/.exec(route);
    if (artifact && req.method === 'GET') {
      const job = state.jobs.get(decodeURIComponent(artifact[1]));
      const name = decodeURIComponent(artifact[2]);
      state.artifactsAsked.push(name);
      if (name.endsWith('.provenance.json')) {
        return send(res, 200, provenanceFor(name.replace(/\.provenance\.json$/, ''), job.voice));
      }
      // Not a real FLAC — the downloader checks that the bytes are non-empty and
      // that the sidecar parses, and nothing in this path decodes audio.
      const bytes = Buffer.from(`fLaC-fake-${name}`);
      res.writeHead(200, { 'Content-Type': 'audio/flac', 'Content-Length': bytes.length });
      res.end(bytes);
      return undefined;
    }

    const cancel = /^\/v1\/jobs\/([^/]+)$/.exec(route);
    if (cancel && req.method === 'DELETE') {
      const id = decodeURIComponent(cancel[1]);
      state.cancelled.push(id);
      return send(res, 200, { job_id: id, status: 'cancelling' });
    }

    return send(res, 404, { error: { code: 'not_found', message: route } });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        state,
        url: `http://127.0.0.1:${port}`,
        // `close()` alone waits out every keep-alive socket the SDK left open,
        // which is forever for a suite that never exits the agent. Drop them.
        close: () => new Promise((done) => {
          server.closeAllConnections();
          server.close(done);
        }),
      });
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Naming the fake
//
// `addServer` REFUSES a loopback URL, and `getServer` refuses a registry entry
// that has one — deliberately: the server on this machine has one owner, its
// own config.toml, and a registered copy of its token goes stale the moment
// `crucible init --force` runs. A fake on 127.0.0.1 is exactly the shape that
// rule exists to keep out of the registry, and weakening the rule so a test can
// pass is the wrong direction.
//
// So the fake is named through the ONE function `render.ts` uses to turn a
// server name into a client, and every byte still crosses a real socket to the
// real fake. The registry's own rules keep their own suite; what is under test
// here is what the render does with a client, which is untouched by this.
// ─────────────────────────────────────────────────────────────────────────────

const { CrucibleClient } = require('@crucible/client');
const fakesByName = new Map();
const realCrucibleClientFor = servers.crucibleClientFor;
servers.crucibleClientFor = function crucibleClientForWithFakes(name, clientName) {
  const fake = fakesByName.get(name);
  if (!fake) return realCrucibleClientFor(name, clientName);
  return new CrucibleClient({ url: fake.url, token: fake.token, clientName });
};

/** Name a fake so the code under test can reach it, and hand back that name. */
let registered = 0;
function registerFake(url) {
  const name = `fake${++registered}`;
  fakesByName.set(name, { url, token: 'test-token-abcd' });
  return name;
}

function freshSentencesDir() {
  const dir = path.join(WORK, `session-${Math.random().toString(36).slice(2)}`, 'chapters', 'sentences');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '..', '..', 'session-state.json'), JSON.stringify({ version: 2, total_sentences: 100 }));
  return dir;
}

const CHUNKS = [
  { index: 0, text: 'He had been walking for some time.' },
  { index: 1, text: 'The road turned north at the mill and did not turn again.' },
  { index: 2, text: 'By evening he could see the lights.' },
];

// ─────────────────────────────────────────────────────────────────────────────
// The voice map: an explicit table, and everything it will not guess
// ─────────────────────────────────────────────────────────────────────────────

async function voiceMapChecks() {
  await check('a voice IS its Crucible id: passed through as written, never mapped (BF-16)', () => {
    assert.strictEqual(render.crucibleVoiceFor('higgs', 'mistborn'), 'mistborn');
    assert.strictEqual(render.crucibleVoiceFor('higgs', 'higgs-default'), 'higgs-default');
    assert.strictEqual(render.crucibleVoiceFor('drama3', 'deathstalker-drama3'), 'deathstalker-drama3');
    // The retired catalog ids are not translated into anything: the server that does not list
    // them refuses them by name (`crucible_unknown_voice`), never a lookalike.
    assert.strictEqual(render.crucibleVoiceFor('higgs', 'default'), 'default');
    assert.throws(() => render.crucibleVoiceFor('higgs', '  '), (err) => err.code === 'crucible_voice_not_named');
  });

  await check('the row must be the job\'s voice: engine, and identity when the job recorded one', () => {
    const row = { narratorEngine: 'drama3', adapter: '071b5888f574', revision: 'aaaa' };
    // By id alone (a CLI run, a pre-BF-16 queue row): Owen's ruling 7, it just works.
    render.assertVoiceRowFitsJob(row, 'mac', 'mistborn-drama3', { engine: 'drama3' });
    // The same adapter: the same voice, whatever the revision says.
    render.assertVoiceRowFitsJob(row, 'mac', 'mistborn-drama3',
      { engine: 'drama3', identity: { adapter: '071b5888f574', revision: null } });
    assert.throws(() => render.assertVoiceRowFitsJob(row, 'mac', 'mistborn-drama3',
      { engine: 'drama3', identity: { adapter: 'ffffffffffff', revision: null } }),
    (err) => err.code === 'crucible_voice_differs' && /mac/.test(err.message) && /071b5888f574/.test(err.message));
    assert.throws(() => render.assertVoiceRowFitsJob(row, 'mac', 'mistborn-drama3', { engine: 'higgs' }),
      (err) => err.code === 'crucible_voice_engine_mismatch');
    assert.throws(() => render.assertVoiceRowFitsJob({ ...row, narratorEngine: 'kokoro' }, 'mac', 'x', { engine: 'higgs' }),
      (err) => err.code === 'crucible_voice_engine_unsupported');
    // No adapter: the revision decides.
    const plain = { narratorEngine: 'higgs-v3', adapter: null, revision: 'r1' };
    render.assertVoiceRowFitsJob(plain, 'pc', 'sigma', { engine: 'higgs', identity: { adapter: null, revision: 'r1' } });
    assert.throws(() => render.assertVoiceRowFitsJob(plain, 'pc', 'sigma',
      { engine: 'higgs', identity: { adapter: null, revision: 'r2' } }), (err) => err.code === 'crucible_voice_differs');
  });

  await check('an Orpheus job is refused: a Crucible serves Higgs and Drama 3 voices', () => {
    assert.throws(() => render.crucibleVoiceFor('orpheus', 'mistborn'), (err) => {
      assert.strictEqual(err.code, 'crucible_engine_unsupported');
      return true;
    });
  });

  await check('a checkpoint override is refused: those weights are on this machine', () => {
    assert.throws(() => render.crucibleVoiceFor('higgs', 'mistborn+mb_v7_616'), (err) => {
      assert.strictEqual(err.code, 'crucible_voice_is_an_override');
      return true;
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// The happy path
// ─────────────────────────────────────────────────────────────────────────────

async function happyPathChecks() {
  const fake = await startFakeCrucible('render');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  const progress = [];
  const written = [];
  let outcome;
  let started = null;

  try {
    outcome = await render.runCrucibleRender({
      server,
      renderId: 'test-render-1',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
      onStarted: (s) => {
        started = s;
        // Simulate a host moving its advertised engine after admission. The
        // running job and its artifacts still belong to the submitting client.
        fakesByName.set(server, { url: 'http://127.0.0.1:1', token: 'test-token-abcd' });
      },
      onProgress: (p) => progress.push(p),
      onChunkWritten: (index) => written.push(index),
    });
  } finally {
    await fake.close();
  }

  await check('every chunk is in ONE submitted job, with the voice as the model', () => {
    assert.strictEqual(fake.state.submitted.length, 1,
      'the whole book goes up in one job — that is what gives the server a denominator');
    const body = fake.state.submitted[0];
    assert.strictEqual(body.type, 'tts');
    assert.strictEqual(body.model, 'mistborn', 'for tts the model IS the voice id');
    assert.strictEqual(body.params.language, 'en');
    assert.strictEqual(body.params.take, 0,
      'take 0 is the engine\'s own sampling; the client no longer picks a rung');
    assert.deepStrictEqual(body.params.chunks, CHUNKS,
      'every chunk, with its own index and text, unchanged');
    assert.deepStrictEqual(body.inputs, {}, 'a render carries no uploaded inputs');
  });

  // ── A BOOK RENDER IS ALWAYS GUARDED, AND SAYS AGAINST WHAT ─────────────────
  //
  // Owen, 2026-09-19: BookForge renders audiobooks and always wants the guard.
  // Since the same day the server chooses the ARM by what the REQUEST says —
  // absent `retake` is the BARE arm, every chunk rendered once as sent, nothing
  // judged and nothing retaken — so a door that stopped sending this flag would
  // quietly stop guarding books and nothing would fail. That is precisely the
  // shape this file exists to catch, and it is invisible in the audio until
  // somebody listens to a runaway.
  //
  // The band is the one the server just stated for this voice, ECHOED BACK:
  // Crucible never looks one up, because a band with two owners is how
  // deathstalker inherited pace 16.64 onto weights that measured 15.91.
  await check('the book render asks to be GUARDED, against the voice row\'s own three rates', () => {
    const { params } = fake.state.submitted[0];
    assert.strictEqual(params.retake, true,
      'a book render sends retake: true — absent is the bare arm, which judges nothing');
    assert.deepStrictEqual(params.band, {
      pace_chars_per_sec: FAKE_PACE.pace_chars_per_sec,
      max_chars_per_sec: FAKE_PACE.max_chars_per_sec,
      min_chars_per_sec: FAKE_PACE.min_chars_per_sec,
    }, 'the band is the voice row\'s three rates verbatim, not a number from this machine');
    // `width` is deliberately NOT sent: absent means the resident voice's own
    // [voice.serving].max_num_seqs, which is the width the engine was actually
    // started at. Sending a guess would report a throughput nobody can reproduce.
    assert.ok(!('width' in params),
      'BookForge states no width — absence is the engine\'s own serving width, with an owner');
  });

  await check('the done frame\'s provenance — sampling, voice, width — reaches the outcome', () => {
    assert.deepStrictEqual(outcome.result.sampling, { temperature: 0.8, top_p: 0.95, top_k: 50 },
      'the FULL triple as applied, so two runs at "take 0" are comparable');
    assert.strictEqual(outcome.result.voice.id, 'mistborn');
    assert.strictEqual(outcome.result.voice.identityBasis, 'verified',
      'a directory somebody pointed at must not read like a commit somebody fetched');
    assert.strictEqual(outcome.result.width, 4, 'how many chunks were in flight, for throughput');
  });

  await check('a render keeps following the submitting engine after its registered address changes', () => {
    assert.strictEqual(outcome.written, CHUNKS.length);
    assert.strictEqual(fake.state.submitted.length, 1);
  });

  await check('the server is asked whether it has the voice BEFORE the book is sent', () => {
    assert.strictEqual(fake.state.voicesAsked, 1,
      'one GET /v1/voices per render — at job start, not per chunk');
  });

  await check('the SERVER\'s own progress fraction reaches the caller', () => {
    assert.ok(progress.length >= CHUNKS.length,
      `expected a progress frame per chunk, got ${progress.length}`);
    const fractions = progress.map((p) => p.fraction);
    assert.strictEqual(fractions[0], 0, 'the first frame is the server\'s own zero');
    assert.strictEqual(fractions[fractions.length - 1], 1, 'the last frame is the server\'s own one');
    for (let i = 1; i < fractions.length; i++) {
      assert.ok(fractions[i] >= fractions[i - 1], 'fractions never walk backwards');
    }
    const last = progress[progress.length - 1];
    assert.strictEqual(last.total, CHUNKS.length, 'the job type\'s own `total` is carried');
    assert.strictEqual(last.rendered, CHUNKS.length, 'and its own `rendered`');
    assert.strictEqual(last.failed, 0);
  });

  await check('each <index>.flac lands in sentencesDir under the LOCAL naming', () => {
    for (const chunk of CHUNKS) {
      const file = path.join(sentencesDir, `${chunk.index}.flac`);
      assert.ok(fs.existsSync(file), `${chunk.index}.flac is not in the sentences dir`);
      assert.ok(fs.statSync(file).size > 0, `${chunk.index}.flac is empty`);
      // DESIGN.md section 7: the sidecar is persisted beside the output, and the
      // writer lands it FIRST, so the FLAC's existence implies the sidecar's.
      assert.ok(fs.existsSync(`${file}.provenance.json`),
        `${chunk.index}.flac has no provenance sidecar`);
    }
    assert.strictEqual(outcome.written, CHUNKS.length);
    assert.deepStrictEqual(written.slice().sort((a, b) => a - b), CHUNKS.map((c) => c.index),
      'the caller is told which chunk each landed file is');
  });

  await check('the resume scan sees exactly the chunk files and no sidecar', () => {
    // `findMissingSentenceFiles` matches /^(\d+)\.flac$/ and the coverage audit
    // filters on `.flac`; a sidecar that matched either would read as a chunk.
    const asChunks = fs.readdirSync(sentencesDir).filter((f) => /^(\d+)\.flac$/.test(f));
    assert.strictEqual(asChunks.length, CHUNKS.length);
    const asAudio = fs.readdirSync(sentencesDir).filter((f) => f.endsWith('.flac'));
    assert.strictEqual(asAudio.length, CHUNKS.length,
      'a *.provenance.json must not read as audio');
  });

  await check('the ledger holds ONE record per chunk, carrying the server\'s verdict', () => {
    const guard = outcome.guard;
    assert.strictEqual(guard.chunks, CHUNKS.length, 'one record per chunk');
    assert.strictEqual(guard.unknown, 0,
      'a verdict that arrived must never be recorded as unknown — unknown is not clean');
    assert.deepStrictEqual(guard.unknownBy, {});
    assert.deepStrictEqual(guard.sources, ['crucible-chunk']);
    // The WORDS are narrator's, carried verbatim: this suite asserts the count
    // per word the fake sent, never a vocabulary of its own.
    assert.strictEqual(guard.byVerdict.clean, 2);
    assert.strictEqual(guard.byVerdict.rerolled, 1);
  });

  await check('the ledger POPS — a finished render leaves nothing behind', () => {
    assert.deepStrictEqual(ledger.chunkGuards('test-render-1'), [],
      'downloadRenderArtifacts takes the summary, the way GuardPlan.verdict() pops');
  });

  await check('the terminal news comes back: rendered, failed, take, sample rate', () => {
    assert.strictEqual(outcome.result.rendered, CHUNKS.length);
    assert.deepStrictEqual(outcome.result.failed, []);
    assert.strictEqual(outcome.result.take, 0);
    assert.strictEqual(outcome.result.sampleRate, 24000);
    assert.ok(outcome.lastEventId > 0, 'the last event id is reported, for a later attach');
    assert.ok(started && started.jobId === outcome.jobId,
      'onStarted hands over the job id and the cancel handle before the stream runs');
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// A busy server is a refusal, not a reason to use the local card
// ─────────────────────────────────────────────────────────────────────────────

async function busyChecks() {
  const fake = await startFakeCrucible('busy');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  let thrown = null;
  try {
    await render.runCrucibleRender({
      server,
      renderId: 'test-render-busy',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('409 server_busy fails the render and names the holder', () => {
    assert.ok(thrown, 'a busy server must not produce a render');
    assert.strictEqual(thrown.code, 'server_busy');
    assert.ok(/foundry/.test(thrown.message),
      `the holder must be named; got: ${thrown.message}`);
    assert.ok(/62% done/.test(thrown.message),
      'the SDK\'s busyLine carries how far along the holder is');
  });

  await check('a busy server renders NOTHING locally and writes no file', () => {
    assert.strictEqual(fs.readdirSync(sentencesDir).length, 0,
      'a refused render leaves an empty sentences dir — no silent downgrade');
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// A LEASED card is the same WAIT a busy lane is, with a longer clock
// ─────────────────────────────────────────────────────────────────────────────
//
// `CrucibleLeased` is a subclass of `CrucibleRefused` and NOT of `CrucibleBusy`
// (`crucible/sdk/ts/src/errors.ts`), so `describeCrucibleRefusal` used to fall
// straight through to its generic arm: the row went red and waited for somebody
// to press Retry. Foundry, on the identical refusal, parks with the holder's
// name and comes back on its own — so Foundry waited out BookForge's narrations
// while BookForge died on Foundry's translations.
//
// `busyLine` is what the park is made of: `parallel-tts-bridge.ts` keeps it on
// the session (`crucibleBusyLine`), it rides out on `parallel-tts:complete`,
// the narration step throws it through `stepFailure`, and `settleStep` puts the
// row back to `queued` carrying that line. Absent, the row FAILS.

async function leasedChecks() {
  const fake = await startFakeCrucible('held');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  let thrown = null;
  try {
    await render.runCrucibleRender({
      server,
      renderId: 'test-render-leased',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('a machine held by another client\'s session is a WAIT the queue can park on, not a red row', () => {
    assert.ok(thrown, 'a held machine must not produce a render');
    assert.strictEqual(thrown.code, 'server_busy');
    assert.strictEqual(thrown.busyLine, "held: foundry@my-pc's session for translate, since 2026-09-18T01:00:00+00:00",
      'without a busyLine nothing carries the wait to the seam and the row FAILS instead of holding');
    assert.ok(/foundry@my-pc/.test(thrown.message), `the holder must be named; got: ${thrown.message}`);
    assert.ok(/translate/.test(thrown.message),
      'and what they are doing, so a person can judge the wait');
  });

  await check('a held machine renders NOTHING locally and writes no file', () => {
    assert.strictEqual(fs.readdirSync(sentencesDir).length, 0,
      'a refused render leaves an empty sentences dir — no silent downgrade');
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Cancel reaches the server
// ─────────────────────────────────────────────────────────────────────────────

async function cancelChecks() {
  const fake = await startFakeCrucible('cancel');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  let thrown = null;
  let jobId = null;
  const landed = [];

  try {
    await render.runCrucibleRender({
      server,
      renderId: 'test-render-cancel',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
      onChunkWritten: (index) => landed.push(index),
      onStarted: (started) => {
        jobId = started.jobId;
        // Stop it once the stream is up, the way the app's Stop button does.
        setTimeout(() => { started.cancel().catch(() => undefined); }, 150);
      },
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('cancel reaches the server as DELETE /v1/jobs/<id>', () => {
    assert.strictEqual(fake.state.cancelled.length, 1,
      'abandoning the stream would leave that server rendering the rest of the book');
    assert.strictEqual(fake.state.cancelled[0], jobId,
      'the DELETE must name the job this render actually submitted');
  });

  await check('a cancelled render ends as a named failure, not as a short success', () => {
    assert.ok(thrown, 'a cancelled job must not resolve as a finished render');
    assert.ok(/cancelled/.test(String(thrown.message)),
      `the failure must say it was cancelled; got: ${thrown && thrown.message}`);
  });

  await check('the chunks already downloaded SURVIVE the cancel (R6)', () => {
    assert.ok(landed.length > 0, 'the fake sent two chunks before it was stopped');
    for (const index of landed) {
      assert.ok(fs.existsSync(path.join(sentencesDir, `${index}.flac`)),
        `${index}.flac was deleted by the cancel — partial work survives failure, always`);
    }
  });

  await check('a cancelled render leaves no ledger behind to pollute the next attempt', () => {
    assert.deepStrictEqual(ledger.chunkGuards('test-render-cancel'), []);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Refusals that never reach the wire
// ─────────────────────────────────────────────────────────────────────────────

async function refusalChecks() {
  await check('an unregistered server name is refused by name, not defaulted', async () => {
    await assert.rejects(() => render.runCrucibleRender({
      server: 'no-such-server',
      renderId: 'r',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir: freshSentencesDir(),
    }), (err) => {
      assert.ok(/no crucible server named "no-such-server"/.test(err.message),
        `expected the registry's refusal, got: ${err.message}`);
      return true;
    });
  });

  await check('a sentences dir that does not exist is refused, never created', async () => {
    const missing = path.join(WORK, 'not-a-real-session', 'sentences');
    await assert.rejects(() => render.runCrucibleRender({
      server: 'anything',
      renderId: 'r',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir: missing,
    }), (err) => {
      assert.strictEqual(err.code, 'crucible_sentences_dir_missing');
      return true;
    });
    assert.ok(!fs.existsSync(missing),
      'creating it would turn a typo into a directory that reads as a render with no output');
  });

  await check('an empty chunk list is refused: it is a caller bug, not an empty book', async () => {
    await assert.rejects(() => render.runCrucibleRender({
      server: 'anything',
      renderId: 'r',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: [],
      sentencesDir: freshSentencesDir(),
    }), (err) => {
      assert.strictEqual(err.code, 'crucible_no_chunks');
      return true;
    });
  });

  await check('a voice the server does not advertise is refused before the book is sent', async () => {
    const fake = await startFakeCrucible('render');
    const server = registerFake(fake.url);
    try {
      await assert.rejects(() => render.runCrucibleRender({
        server,
        renderId: 'r',
        voice: 'owen', jobVoice: { engine: 'higgs' },           // the fake advertises mistborn + deathstalker only
        language: 'en',
        chunks: CHUNKS,
        sentencesDir: freshSentencesDir(),
      }), (err) => {
        assert.strictEqual(err.code, 'crucible_unknown_voice');
        assert.ok(/mistborn/.test(err.message), 'the refusal names what the server DOES have');
        return true;
      });
      assert.strictEqual(fake.state.submitted.length, 0,
        'the book must not be POSTed to a server that cannot render it');
    } finally {
      await fake.close();
    }
  });

  // A VOICE NOBODY HAS MEASURED IS REFUSED, AND NOT RENDERED UNGUARDED.
  //
  // Since 2026-09-19 a `/v1/voices` row may state `pace: null`-rates, meaning
  // NOTHING WAS MEASURED for those weights — a screening checkpoint, whose pace
  // its own renders exist to discover. Two wrong answers are available and both
  // are silent: invent a band (a real book then judged against numbers nobody
  // measured, which is how healthy chunks become run-ons and re-roll to the
  // bottom of the ladder), or drop `retake` and render the book on the bare arm
  // (nothing judged, and every clean-looking row a verdict nobody reached).
  // BookForge does neither, and it says so before the book crosses the wire.
  await check('a voice with no MEASURED band is refused by name, before any job is submitted', async () => {
    const unmeasured = voiceRow('mistborn', {
      pace: {
        ...FAKE_PACE,
        pace_chars_per_sec: null, max_chars_per_sec: null, min_chars_per_sec: null,
      },
    });
    const fake = await startFakeCrucible('render', [unmeasured]);
    const server = registerFake(fake.url);
    try {
      await assert.rejects(() => render.runCrucibleRender({
        server,
        renderId: 'r',
        voice: 'mistborn', jobVoice: { engine: 'higgs' },
        language: 'en',
        chunks: CHUNKS,
        sentencesDir: freshSentencesDir(),
      }), (err) => {
        assert.strictEqual(err.code, 'crucible_voice_states_no_band');
        assert.ok(/NOTHING WAS MEASURED/.test(err.message),
          'the refusal says a null rate is an unmeasured voice, not a missing field');
        return true;
      });
      assert.strictEqual(fake.state.submitted.length, 0,
        'nothing is submitted: an unguarded book render is a decision, not a fallback');
    } finally {
      await fake.close();
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// The seam in the bridge
//
// `startCrucibleGeneration` cannot be driven from here — it wants a prepared
// session on disk, a GPU lease and the whole completion tail. What CAN be
// pinned, and what is worth pinning, is the three ways the seam silently stops
// being a seam: a generation launch point that still spawns a worker, a
// Crucible failure that `completeAfterWorkers` then RETRIES locally (which is
// the no-fallback rule broken by a retry loop nobody remembered), and a Stop
// that never reaches the server.
// ─────────────────────────────────────────────────────────────────────────────

async function bridgeSeamChecks() {
  const bridge = fs.readFileSync(
    path.join(REPO, 'electron', 'parallel-tts-bridge.ts'), 'utf8');

  await check('every generation launch point asks WHERE this render runs', () => {
    // startParallelConversion (the app), renderRangeHeadless (the CLI) and
    // resumeParallelConversion (Continue). A fourth that forgot would spawn
    // narrator for a job the operator sent to another machine.
    //
    // The question used to be `crucibleServerForJob(settings)` — "did the
    // caller name a server". Item 2.2's routing record answers it for the app,
    // which never named one, so the ask is now `decideGenerationVenue`. The two
    // FRESH launch points ask it BEFORE prep (the answer places the session —
    // tools/test-crucible-render-session.js); the resume asks through
    // `decideAndRememberVenue`, which records the answer on a session that
    // already exists.
    /*
     * FIVE SINCE 2026-09-19, and the new one is PREP — but it asks with a
     * SERVER ALREADY NAMED.
     *
     * Owen split the prep off into its own CPU row that evening, and the two
     * halves ask this for two different reasons — which is why both must ask.
     * `startParallelConversion` asks it to know where to SUBMIT, which may be a
     * different machine by the time the chunks exist. `bandThisPrepPacksTo`
     * asks it only to MINT the venue for a machine `crucible/prep-band.ts` has
     * already chosen (the card the book holds, the server its row named, or the
     * tightest enabled band) — the caller-named arm, which pings nothing. It
     * must NOT reach the unassigned rung: that rung is what packed a
     * card-holding book to the ranked-first machine's band (bug hunt §H). When
     * the two answers differ, the render refuses by name if the packing cannot
     * travel (`packingTravelsTo`).
     */
    const asked = bridge.match(/decideGenerationVenue\(/g) || [];
    assert.strictEqual(asked.length, 5,
      `decideGenerationVenue is called ${asked.length} time(s): its own definition, the prep half `
      + '(packSessionForNarration), the two fresh launch points (startParallelConversion, '
      + 'renderRangeHeadless), and decideAndRememberVenue. A new launch point must ask too.');
    const remembered = bridge.match(/decideAndRememberVenue\(/g) || [];
    assert.strictEqual(remembered.length, 2,
      `decideAndRememberVenue is called ${remembered.length} time(s): its own definition plus the `
      + 'resume (resumeParallelConversion).');
    const takes = bridge.match(/startCrucibleGeneration\(session, venue\.server\)/g) || [];
    assert.strictEqual(takes.length, 3, 'each launch point takes the seam');
    assert.strictEqual((bridge.match(/crucibleServerForJob/g) || []).length, 0,
      'the old caller-only question is gone: two ways to decide where a render runs is two answers');
  });

  await check('the local narrator is reachable by NO route at all', () => {
    /*
     * THIS CHECK USED TO COUNT THE ONE PRODUCER of `legacy-local-narrator` and
     * refuse a second, because a second producer would have been a second
     * fallback. The layer is DELETED (docs/LEGACY-REMOVAL.md), so what it counts
     * now is ZERO: the venue decision is still the only thing that can place a
     * render, and every answer it can give is a Crucible server. A branch that
     * fell back to a local path on a failure would be the silent downgrade
     * crucible/render.ts refuses in its header.
     */
    for (const file of ['generation-venue.ts', 'step-venue.ts']) {
      const src = fs.readFileSync(path.join(REPO, 'electron', 'crucible', file), 'utf8');
      assert.strictEqual((src.match(/where: 'legacy-local-narrator'/g) || []).length, 0,
        `${file} produces no local venue: there is no such venue to produce`);
    }
    // And the TYPE is what makes that checkable rather than remembered — one
    // member, so a new producer cannot be written without changing the union.
    const venueFile = fs.readFileSync(
      path.join(REPO, 'electron', 'crucible', 'generation-venue.ts'), 'utf8');
    const decl = venueFile.slice(venueFile.indexOf('export type GenerationVenue'));
    const body = decl.slice(0, decl.indexOf('};') + 2);
    assert.ok(/^export type GenerationVenue = \{/.test(body),
      `GenerationVenue must be a single object type, not a union: ${body.slice(0, 120)}`);
    assert.ok(!/\|\s*\{/.test(body), `GenerationVenue has a second arm: ${body}`);
  });

  await check('a Crucible failure is never retried by spawning narrator locally', () => {
    // completeAfterWorkers respawns a failed worker while retryCount <
    // MAX_WORKER_RETRIES, and retryWorker calls startWorker. Exhausting the
    // count is what keeps a refusal from becoming a local render.
    assert.ok(/worker\.retryCount = MAX_WORKER_RETRIES;/.test(bridge),
      'the Crucible failure path must exhaust the retry count, or retryWorker spawns narrator '
      + 'for a job that was deliberately sent elsewhere');
  });

  await check('Stop cancels the remote job before it tears the local session down', () => {
    /*
     * THE WHOLE FUNCTION, COMMENTS STRIPPED, AND THE ORDER — not a character
     * window. This read the first 4000 characters, and the explanation above
     * the cancel grew past it (2026-09): the call was still there and the check
     * failed. A window measures prose; what the name promises is ORDER — the
     * render's cancel is awaited before any local teardown (worker kill, WSL
     * wrapper) runs.
     */
    const start = bridge.indexOf('export async function stopParallelConversion');
    assert.ok(start >= 0, 'stopParallelConversion exists');
    const next = bridge.indexOf('\nexport ', start + 1);
    const body = bridge.slice(start, next < 0 ? undefined : next)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const cancelAt = body.search(/const cancel = session\.crucibleCancel;[\s\S]*?await cancel\(\)/);
    assert.ok(cancelAt >= 0,
      'stopParallelConversion must await the render\'s cancel handle: there is no process here to '
      + 'kill, and hanging up leaves that server rendering the rest of the book');
    const teardowns = ['killProcessTree(', 'killWslWrapper(', 'activeSessions.delete(']
      .map((t) => body.indexOf(t)).filter((i) => i >= 0);
    assert.ok(teardowns.length > 0, 'the local teardown is found, so the order can be judged');
    assert.ok(cancelAt < Math.min(...teardowns),
      'the remote cancel is awaited BEFORE the local session is torn down');
  });

  await check('the seam is on the job, and it is not a boolean toggle', () => {
    assert.ok(/crucible\?: \{\s*\n\s*server: string;/.test(bridge),
      'ParallelTtsSettings carries crucible: { server } — a NAME, never a URL and never a flag');
  });
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * A SERVER THAT STOPS TALKING MID-RENDER — bug hunt C2, Owen's ruling 3.
 *
 * Nothing measured the gap between progress frames, so a Crucible whose worker
 * wedged held the socket, the row, the GPU slot and the book's hold on that
 * card until somebody pressed Stop. The clock is `crucible/stream-stall.ts`;
 * here it is driven at milliseconds against a real socket that goes silent.
 */
/** The in-flight ledger's rows for one server — what a sweep would act on. */
function inFlightRowsFor(server) {
  const ledger = require(path.join(REPO, 'dist', 'electron', 'crucible', 'in-flight-ledger.js'));
  return ledger.readInFlightLedger().filter((r) => r.server === server);
}

async function wentQuietChecks() {
  const fake = await startFakeCrucible('goes-quiet');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  let thrown = null;
  try {
    await render.runCrucibleRender({
      server,
      renderId: 'test-render-quiet',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
      onLog: () => {},
      // Milliseconds, never the shipped ten minutes: the behaviour under test
      // is what happens when the window runs out.
      stallClock: { stallMs: 150, graceMs: 400 },
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('a render whose server goes quiet is cancelled and refused by name', () => {
    assert.ok(thrown !== null, 'a stream that stops must not resolve as a finished render');
    assert.strictEqual(thrown.name, 'CrucibleRenderRefused');
    assert.strictEqual(thrown.code, 'crucible_went_quiet');
    assert.strictEqual(fake.state.cancelled.length, 1,
      'a CANCEL, not a hang-up: abandoning the stream leaves the book rendering on that card');
  });

  await check('and it is TRANSIENT, so the row parks instead of going red', () => {
    assert.strictEqual(thrown.transient, true);
    assert.ok(/silent for 150 ms/.test(thrown.transientLine), thrown.transientLine);
    assert.ok(/already downloaded are on disk/.test(thrown.message),
      'it says what survives — a resume asks only for the rest (R6)');
  });

  await check('PK15: and the stalled render SETTLES its own in-flight row', () => {
    const rows = inFlightRowsFor(server);
    assert.strictEqual(rows.length, 0,
      'THE FINDING: the row came out only on a terminal frame, and a stall never sees one — so '
      + 'the job this app had itself DELETEd stayed in the ledger for the rest of the session. '
      + `Left behind: ${JSON.stringify(rows)}`);
  });
}

/**
 * A RENDER CANCELLED BY SOMEBODY ELSE IS A WAIT (PK15, LOW).
 *
 * `CrucibleRenderNotDone` carried neither `busyLine` nor `transient`, so a
 * `cancelled` frame this app never asked for — an operator's
 * `crucible api … job cancel`, another client taking the card — reddened the
 * row and waited for a person to press Retry. Nobody misconfigured anything:
 * somebody else took the card, which is the same wait every other form of that
 * gets. Our OWN Stop keeps its path (`cancelChecks` above pins it).
 */
async function cancelledElsewhereChecks() {
  const fake = await startFakeCrucible('cancelled-elsewhere');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  let thrown = null;
  try {
    await render.runCrucibleRender({
      server,
      renderId: 'test-render-cancelled-elsewhere',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
      onLog: () => {},
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('PK15: a cancel this app did not ask for parks the row, and says whose it was', () => {
    assert.ok(thrown !== null, 'a cancelled render has not finished');
    assert.strictEqual(thrown.name, 'CrucibleRenderRefused',
      `it is a refusal with a sentence, not a raw ${thrown.name}`);
    assert.strictEqual(thrown.code, 'crucible_cancelled_elsewhere', thrown.message);
    assert.strictEqual(thrown.transient, true,
      'somebody else taking the card is a wait — the queue asks again on its next tick');
    assert.ok(/was cancelled by somebody else/.test(thrown.transientLine), thrown.transientLine);
    assert.deepStrictEqual(fake.state.cancelled, [],
      'and this side sent no DELETE of its own for a job that had already ended');
    assert.strictEqual(inFlightRowsFor(server).length, 0,
      'the terminal frame settles the row, whoever caused it');
  });
}


/**
 * A RENDER WHOSE SOCKET DIES MID-BOOK — bug hunt S13 (PK11), 2026-09-20.
 *
 * At 14:27 one TCP connect to the render host took longer than undici's 10 s
 * timeout. The server had been up eleven hours and the job was fine; what
 * BookForge did with that blip was CANCEL it — Q7's one-server sweep, which is
 * right for a server that has gone and wrong for a socket that hiccuped. The
 * resume it should have taken instead (`lastEventId`, in the in-flight ledger
 * since C4) had two writers and no caller.
 *
 * Here the stream dies after the first chunk. The ladder re-opens it at the
 * last frame this side acted on, the server replays above that and no further,
 * and the render finishes with every FLAC on disk — no DELETE, and the chunks
 * already downloaded are not fetched again.
 */
async function reconnectChecks() {
  const fake = await startFakeCrucible('drops-once');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  const lines = [];
  let outcome = null;
  let thrown = null;
  try {
    outcome = await render.runCrucibleRender({
      server,
      renderId: 'test-render-blip',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
      onLog: (line) => lines.push(line),
      // Milliseconds, never the shipped five minutes: what is under test is
      // what happens at a rung, not how long a rung is.
      reconnect: { delaysMs: [10, 10, 10] },
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('PK11: a render whose stream dies mid-book is RE-OPENED, and finishes', () => {
    assert.strictEqual(thrown, null, `a blip must not fail a render: ${thrown && thrown.message}`);
    assert.ok(outcome !== null && outcome.result.rendered === CHUNKS.length,
      'the server\'s own terminal news, from the run that completed');
    for (const chunk of CHUNKS) {
      const file = path.join(sentencesDir, `${chunk.index}.flac`);
      assert.ok(fs.existsSync(file), `${chunk.index}.flac never landed`);
    }
    /*
     * THE DIRECTORY IS THE AUTHORITY, and `written` is a report.
     *
     * `written` is the sum across every run of the stream (it used to be the
     * last run's count alone), but it can still be SHORT of the files on disk:
     * the SDK downloads an artifact as its frame lands and yields the
     * `written` record on its next pass, so a file whose download settled
     * after the socket died is on disk and was never announced to anybody. The
     * resume scan and the coverage audit read the directory for exactly that
     * reason, and so does this check.
     */
    assert.ok(outcome.written >= 1 && outcome.written <= CHUNKS.length,
      `a tally of the files this call was told about: ${outcome.written}`);
    const landed = fs.readdirSync(sentencesDir).filter((f) => /^\d+\.flac$/.test(f));
    assert.strictEqual(landed.length, CHUNKS.length,
      `the directory holds the whole book and nothing half-written: ${JSON.stringify(landed)}`);
  });

  await check('PK11: it resumed above the last frame, and nothing was cancelled', () => {
    assert.ok(fake.state.eventsRequests.some((r) => r.lastEventId > 0),
      'the re-open carried Last-Event-ID, so the server replays the frames since the break and '
      + `no more. Saw ${JSON.stringify(fake.state.eventsRequests)}`);
    assert.deepStrictEqual(fake.state.cancelled, [],
      'THE FINDING: the sweep DELETEd a 90%-done render on a stream blip');
    assert.ok(lines.some((l) => /re-opening it from event/.test(l)),
      `every reconnect says so by name: ${JSON.stringify(lines)}`);
  });

  await check('PK11: the chunks already on disk were not fetched again', () => {
    const asked = fake.state.artifactsAsked.filter((n) => /^\d+\.flac$/.test(n));
    assert.strictEqual(asked.length, new Set(asked).size,
      `each <index>.flac was fetched once: ${JSON.stringify(asked)}`);
  });
}

/**
 * AND A SERVER THAT RESTARTED IS A WAIT WITH NOTHING TO CANCEL (PK11).
 *
 * `unknown_job` on the reconnect is the server telling us it does not have the
 * job. The row still PARKS — a restarted Crucible is not a misconfiguration
 * somebody repairs — and no DELETE is sent, because there is nothing there.
 */
async function restartedServerChecks() {
  const fake = await startFakeCrucible('restarts');
  const server = registerFake(fake.url);
  const sentencesDir = freshSentencesDir();
  let thrown = null;
  try {
    await render.runCrucibleRender({
      server,
      renderId: 'test-render-restart',
      voice: 'mistborn', jobVoice: { engine: 'higgs' },
      language: 'en',
      chunks: CHUNKS,
      sentencesDir,
      onLog: () => {},
      reconnect: { delaysMs: [10, 10] },
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake.close();
  }

  await check('PK11: a reconnect answered `unknown_job` parks the render and cancels nothing', () => {
    assert.ok(thrown !== null, 'a job the server has forgotten is not a finished render');
    assert.strictEqual(thrown.code, 'crucible_job_unknown');
    assert.strictEqual(thrown.transient, true,
      'a Crucible that restarted is a wait, not a red row');
    assert.ok(/asking again shortly/.test(thrown.transientLine), thrown.transientLine);
    assert.deepStrictEqual(fake.state.cancelled, [],
      'there is nothing over there to cancel: the server said so');
    assert.ok(/already downloaded are on disk/.test(thrown.message),
      `it says what survives (R6): ${thrown.message}`);
  });
}


// ─────────────────────────────────────────────────────────────────────────────
// Drama 3: every chunk names its chapter (CRU-62), and the render turns history on
// ─────────────────────────────────────────────────────────────────────────────

const DRAMA3_ROW = () => voiceRow('deathstalker-drama3', {
  narrator_engine: 'drama3',
  sample_rate: 44100,
  max_chars: 1000,
  pace: {
    pace_chars_per_sec: 16.3, max_chars_per_sec: 21.19, min_chars_per_sec: 12.54,
    target_chars: 550, safe_min_chars: null, safe_max_chars: null,
  },
});

async function drama3Checks() {
  const chaptered = CHUNKS.map((c, n) => ({ ...c, chapter: n < 2 ? 0 : 1 }));
  const fake = await startFakeCrucible('render', [DRAMA3_ROW()]);
  const server = registerFake(fake.url);
  try {
    await render.runCrucibleRender({
      server, renderId: 'test-drama3', voice: 'deathstalker-drama3', jobVoice: { engine: 'drama3' }, language: 'en',
      chunks: chaptered, sentencesDir: freshSentencesDir(), history: 'none',
    });
  } finally {
    await fake.close();
  }

  await check('a Drama 3 render sends each chunk WITH its chapter, and states the run\'s history ("none" too)', () => {
    assert.strictEqual(fake.state.submitted.length, 1);
    const body = fake.state.submitted[0];
    assert.strictEqual(body.type, 'tts');
    assert.strictEqual(body.model, 'deathstalker-drama3');
    assert.deepStrictEqual(body.params.chunks, chaptered, 'the chapters did not reach the server');
    // The run's choice (BF-17), stated even when Off: an absent one is the server's own default.
    assert.strictEqual(body.params.history, 'none', 'a Drama 3 render did not send the run\'s history as stated');
    assert.ok(!('previous' in body.params), 'a fresh render carries no resume seeds');
    // Unguarded (Owen, 2026-12-08: "lets disable it for drama for now"): one render per chunk, no band.
    assert.strictEqual(body.params.retake, false, 'a Drama 3 render asked for the retake checks');
    assert.ok(!('band' in body.params), 'a Drama 3 render stated a pace band');
  });

  const fake2 = await startFakeCrucible('render', [DRAMA3_ROW()]);
  const server2 = registerFake(fake2.url);
  let thrown = null;
  try {
    await render.runCrucibleRender({
      server: server2, renderId: 'test-drama3-nochapter', voice: 'deathstalker-drama3', jobVoice: { engine: 'drama3' }, language: 'en',
      chunks: CHUNKS, sentencesDir: freshSentencesDir(), history: 'anchor+previous',
    });
  } catch (err) {
    thrown = err;
  } finally {
    await fake2.close();
  }
  await check('a Drama 3 chunk with no chapter is refused before anything is submitted', () => {
    assert.ok(thrown, 'a chapterless Drama 3 render was submitted');
    assert.strictEqual(thrown.code, 'crucible_chunk_without_chapter');
    assert.strictEqual(fake2.state.submitted.length, 0);
  });

  await check('a Higgs render still sends {index, text} only, whatever the caller carried', async () => {
    const fake3 = await startFakeCrucible('render');
    const server3 = registerFake(fake3.url);
    try {
      await render.runCrucibleRender({
        server: server3, renderId: 'test-higgs-chapter', voice: 'mistborn', jobVoice: { engine: 'higgs' }, language: 'en',
        chunks: chaptered, sentencesDir: freshSentencesDir(),
      });
    } finally {
      await fake3.close();
    }
    assert.deepStrictEqual(fake3.state.submitted[0].params.chunks, CHUNKS);
  });

  await check('a Drama 3 voice with NO measured pace still renders: nothing judges it, so nothing needs one', async () => {
    const row = DRAMA3_ROW();
    row.pace = { ...row.pace, pace_chars_per_sec: null, max_chars_per_sec: null, min_chars_per_sec: null };
    const fake4 = await startFakeCrucible('render', [row]);
    const server4 = registerFake(fake4.url);
    try {
      await render.runCrucibleRender({
        server: server4, renderId: 'test-drama3-unmeasured', voice: 'deathstalker-drama3', jobVoice: { engine: 'drama3' }, language: 'en',
        chunks: chaptered, sentencesDir: freshSentencesDir(), history: 'none',
      });
    } finally {
      await fake4.close();
    }
    assert.strictEqual(fake4.state.submitted.length, 1, 'an unmeasured Drama 3 voice was refused');
  });
}

(async () => {
  await voiceMapChecks();
  await bridgeSeamChecks();
  await happyPathChecks();
  await drama3Checks();
  await busyChecks();
  await leasedChecks();
  await cancelChecks();
  await wentQuietChecks();
  await cancelledElsewhereChecks();
  await reconnectChecks();
  await restartedServerChecks();
  await refusalChecks();

  try {
    fs.rmSync(WORK, { recursive: true, force: true });
  } catch { /* a temp dir that will not go is not a test failure */ }

  console.log(`\ncrucible-render: ${passed} check(s) passed`
    + (failures.length ? `, ${failures.length} FAILED: ${failures.join(', ')}` : ''));
})().catch((err) => {
  console.error('crucible-render: the suite itself failed:', err);
  process.exitCode = 1;
});
