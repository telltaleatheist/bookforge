#!/usr/bin/env node
/**
 * A JOB RUNS ONLY ON A CRUCIBLE THAT HAS ITS VOICE (BF-16, Owen's ruling 5).
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-voice-venue-filter.js
 *
 * Owen, 2026-12-13: *"if the user picks a model that isnt available in another crucible server, the
 * queue shouldnt allow the user to start the job on the crucible slot in the queue that doesnt have
 * what it needs to run."* The ruling, in three answers (`electron/crucible/voice-venues.ts`):
 *
 *  - SERVES — the server's live row for the id is the job's voice (same adapter, else same revision)
 *    and is loadable: only these are candidates;
 *  - WAIT — none serves it right now, but one has it (not loadable yet) or one did not answer: the
 *    step waits with a sentence naming which servers have it;
 *  - NOWHERE — every enabled server answered and none has it: fail by name.
 *
 * Driven at the three places that choose a server: the shared verdict, the queue's admission
 * (`shared/queue/wait-for.ts`, pure), and the unassigned venue decision (`venue-decision.ts`) —
 * the last against FAKE Crucibles over a real socket, reading their `GET /v1/voices` through the
 * SDK exactly as the app does. No GPU, no real server, nothing submitted.
 */
'use strict';
const { REPO, installElectronStub, makeChecker } = require('./fake-crucible.js');

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

const DIST = path.join(REPO, 'dist');
if (!fs.existsSync(path.join(DIST, 'electron', 'crucible', 'voice-venues.js'))) {
  console.error('Compile first: npx tsc -p tsconfig.electron.json');
  process.exit(1);
}
installElectronStub('bf-voice-venue-filter-');

const venues = require(path.join(DIST, 'electron', 'crucible', 'voice-venues.js'));
const decision = require(path.join(DIST, 'electron', 'crucible', 'venue-decision.js'));
const inventory = require(path.join(DIST, 'electron', 'crucible', 'voice-inventory.js'));
const waitFor = require(path.join(DIST, 'shared', 'queue', 'wait-for.js'));
const { CrucibleClient } = require('@crucible/client');

const { check, summary } = makeChecker();

const ADAPTER = { adapter: '071b5888f574', revision: null };
const answered = (server, kind, extra = {}) => ({ server, state: 'answered', at: { kind, ...extra } });

async function main() {
  // ───────────────────────────────────────────────────────────────────────────
  console.log('1. the verdict');
  // ───────────────────────────────────────────────────────────────────────────

  await check('a server whose row is the voice and loads it SERVES; one with another adapter does not', () => {
    const v = venues.voiceVenueVerdict([
      answered('mac', 'differs', { identity: { adapter: 'ffffffffffff', revision: null } }),
      answered('pc', 'serves'),
    ], 'mistborn-drama3', ADAPTER);
    assert.deepStrictEqual(v, { kind: 'serves', servers: ['pc'] });
  });

  await check('none serves it, one HAS it but cannot load it → WAIT, naming that server and why', () => {
    const v = venues.voiceVenueVerdict([
      answered('mac', 'absent'),
      answered('pc', 'unavailable', { reason: 'weights not pulled' }),
    ], 'sigma', undefined);
    assert.strictEqual(v.kind, 'wait');
    assert.match(v.line, /pc has it but cannot load it: weights not pulled/);
    assert.match(v.line, /mac does not have it/);
  });

  await check('none serves it, one did not answer → WAIT (silence is never "it does not have it")', () => {
    const v = venues.voiceVenueVerdict([
      answered('mac', 'absent'),
      { server: 'pc', state: 'unreachable', reason: 'is not answering' },
    ], 'sigma', undefined);
    assert.strictEqual(v.kind, 'wait');
    assert.match(v.line, /pc is not answering/);
  });

  await check('every enabled server answered and none has it → NOWHERE, by name, never substituted', () => {
    const v = venues.voiceVenueVerdict([
      answered('mac', 'absent'),
      answered('pc', 'differs', { identity: { adapter: 'ffffffffffff', revision: null } }),
      { server: 'cloud', state: 'disabled' },
    ], 'mistborn-drama3', ADAPTER);
    assert.strictEqual(v.kind, 'nowhere');
    assert.match(v.sentence, /No enabled Crucible server has voice "mistborn-drama3" \(adapter 071b5888f574\)/);
    assert.match(v.sentence, /pc has a different voice under that id/);
    assert.match(v.sentence, /Switched off, so not asked: cloud/);
    assert.match(v.sentence, /never replaced/);
  });

  await check('NOWHERE needs evidence: with every server switched off it is a wait, not a failure', () => {
    const v = venues.voiceVenueVerdict([{ server: 'pc', state: 'disabled' }], 'sigma', undefined);
    assert.strictEqual(v.kind, 'wait');
  });

  // ───────────────────────────────────────────────────────────────────────────
  console.log('2. the queue\'s admission (decideWaitFor)');
  // ───────────────────────────────────────────────────────────────────────────

  /** Facts for a narration step that renders `voice`; `at` scripts each server's answer. */
  const facts = (over, at) => ({
    waitFor: 'any',
    resolved: undefined,
    ranked: [{ name: 'mac', enabled: true }, { name: 'pc', enabled: true }],
    state: () => ({ kind: 'ready' }),
    gpuSlotTaken: () => null,
    needClass: undefined,
    canServe: () => true,
    needVoice: 'voice "sigma"',
    voiceAt: (server) => at[server] ?? { kind: 'unknown' },
    ...over,
  });

  await check('`any` skips the higher-ranked server that lacks the voice and runs where it is', () => {
    assert.deepStrictEqual(
      waitFor.decideWaitFor(facts({}, { mac: { kind: 'absent' }, pc: { kind: 'serves' } })),
      { kind: 'run', server: 'pc' });
  });

  await check('`any`, nobody serves it but one has it → HOLD naming who has it', () => {
    const v = waitFor.decideWaitFor(facts({}, { mac: { kind: 'absent' }, pc: { kind: 'unavailable', reason: 'not installed' } }));
    assert.strictEqual(v.kind, 'hold');
    assert.match(v.sentence, /Waiting for a server that can render voice "sigma"/);
    assert.match(v.sentence, /pc has it but cannot load it: not installed/);
  });

  await check('`any`, a server\'s voices not read yet → HOLD while they are asked, never a refusal', () => {
    const v = waitFor.decideWaitFor(facts({}, { mac: { kind: 'absent' } }));
    assert.strictEqual(v.kind, 'hold');
    assert.match(v.sentence, /asking pc which voices it has/);
  });

  await check('`any`, every enabled server answered and none has it → REFUSE (the step fails by name)', () => {
    const v = waitFor.decideWaitFor(facts({}, { mac: { kind: 'absent' }, pc: { kind: 'absent' } }));
    assert.strictEqual(v.kind, 'refuse');
    assert.match(v.sentence, /No enabled Crucible server has voice "sigma"/);
  });

  await check('a NAMED server without the voice HOLDS — the book is not moved — naming who can', () => {
    const v = waitFor.decideWaitFor(facts({ waitFor: 'mac' }, { mac: { kind: 'absent' }, pc: { kind: 'serves' } }));
    assert.strictEqual(v.kind, 'hold');
    assert.match(v.sentence, /Waiting for mac: it cannot render voice "sigma" \(mac does not have it\)/);
    assert.match(v.sentence, /pc can/);
  });

  await check('a NAMED server without the voice, and no server has it → REFUSE', () => {
    const v = waitFor.decideWaitFor(facts({ waitFor: 'mac' }, { mac: { kind: 'absent' }, pc: { kind: 'absent' } }));
    assert.strictEqual(v.kind, 'refuse');
  });

  await check('a NAMED server that serves the voice runs there', () => {
    assert.deepStrictEqual(
      waitFor.decideWaitFor(facts({ waitFor: 'mac' }, { mac: { kind: 'serves' } })),
      { kind: 'run', server: 'mac' });
  });

  await check('a step that renders no voice is not filtered at all', () => {
    assert.deepStrictEqual(
      waitFor.decideWaitFor(facts({ needVoice: undefined, voiceAt: undefined }, {})),
      { kind: 'run', server: 'mac' });
  });

  // ───────────────────────────────────────────────────────────────────────────
  console.log('3. the unassigned venue decision, against fake Crucibles');
  // ───────────────────────────────────────────────────────────────────────────

  const mac = await fakeCrucible([wireRow('sigma', { revision: 'r1' }), wireRow('mistborn-drama3', { adapter: 'aaaaaaaaaaaa' })]);
  const pc = await fakeCrucible([wireRow('sigma', { revision: 'r1' }), wireRow('mistborn-drama3', { adapter: '071b5888f574' })]);
  const urls = { mac: mac.url, pc: pc.url };
  const ranked = [{ name: 'mac', enabled: true }, { name: 'pc', enabled: true }];
  const clientFor = (name) => new CrucibleClient({ url: urls[name], token: 'test-token-abcd', clientName: 'bookforge@test' });
  const host = {
    enabled: () => ranked,
    ping: async () => ({ outcome: 'ok' }),
    voiceVenues: async (voice, identity) =>
      venues.voiceVenuesFrom(await inventory.readVoiceInventory(ranked, clientFor), voice, identity),
  };
  const WORDS = { notNamed: 'name one.', noneAnswered: 'start one.' };

  try {
    await check('the first enabled server that HAS the voice is chosen — the Mac\'s adapter differs', async () => {
      const got = await decision.decideVenueAmongEnabled(undefined, host, WORDS,
        { voice: 'mistborn-drama3', identity: ADAPTER });
      assert.deepStrictEqual(got, { server: 'pc', because: 'the first enabled server that has the voice' });
    });

    await check('a voice both servers have goes to the first ranked one', async () => {
      const got = await decision.decideVenueAmongEnabled(undefined, host, WORDS,
        { voice: 'sigma', identity: { adapter: null, revision: 'r1' } });
      assert.strictEqual(got.server, 'mac');
    });

    await check('by id alone (a CLI run, an older queue row), any row with the id serves (ruling 7)', async () => {
      const got = await decision.decideVenueAmongEnabled(undefined, host, WORDS, { voice: 'mistborn-drama3' });
      assert.strictEqual(got.server, 'mac');
    });

    await check('a voice no server has → refused voice_on_no_server, naming each server', async () => {
      await assert.rejects(
        decision.decideVenueAmongEnabled(undefined, host, WORDS, { voice: 'default' }),
        (err) => err.code === 'voice_on_no_server' && /mac does not have it/.test(err.message)
          && /pc does not have it/.test(err.message));
    });

    await check('the only server with the voice is down → voice_not_available_now (weather, not misconfiguration)', async () => {
      await pc.close();
      await assert.rejects(
        decision.decideVenueAmongEnabled(undefined, host, WORDS, { voice: 'mistborn-drama3', identity: ADAPTER }),
        (err) => err.code === 'voice_not_available_now' && /pc is not answering/.test(err.message)
          && /mac has a different voice under that id/.test(err.message));
    });
  } finally {
    await mac.close();
    await pc.close().catch(() => {});
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log('4. the wiring');
  // ───────────────────────────────────────────────────────────────────────────

  await check('the narration step declares its voice, and the engine filters admission by it', () => {
    const tts = fs.readFileSync(path.join(REPO, 'electron', 'queue-steps', 'tts-conversion.ts'), 'utf8');
    assert.match(tts, /voiceNeeded: \(config: Record<string, unknown>\) =>/);
    const engine = fs.readFileSync(path.join(REPO, 'electron', 'queue-engine.ts'), 'utf8');
    assert.match(engine, /modules\.get\(step\.type\)\?\.voiceNeeded\?\.\(step\.config \?\? \{\}\)/);
    assert.match(engine, /case 'refuse': return \{ ok: false, reason: verdict\.sentence, fail: true \}/);
    assert.match(engine, /failBeforeLaunch\(job, step, routed\.reason\)/);
    const ipc = fs.readFileSync(path.join(REPO, 'electron', 'queue-ipc.ts'), 'utf8');
    assert.match(ipc, /async voices\(server: string\)/, 'the real routing host does not read the servers\' voices');
  });

  await check('the render door checks the row against the job, and every venue door passes the voice', () => {
    const bridge = fs.readFileSync(path.join(REPO, 'electron', 'parallel-tts-bridge.ts'), 'utf8');
    assert.match(bridge, /jobVoice: \{ engine: job\.engine/);
    assert.match(bridge, /decideWhereGenerationRuns\(settings, processVenueHost\(\),\s*\{ voice: job\.voice/);
    assert.match(bridge, /assertVoiceRowFitsJob\(row, server, voice, \{ engine: job\.engine, identity: job\.identity \}\)/);
    const render = fs.readFileSync(path.join(REPO, 'electron', 'crucible', 'render.ts'), 'utf8');
    assert.match(render, /assertVoiceRowFitsJob\(row, server, voice, options\.jobVoice\)/);
  });

  summary('voice venue filter');
}

/** One `GET /v1/voices` row on the wire, shaped as the SDK reads it. */
function wireRow(id, { adapter = null, revision = 'rev', loadable = true } = {}) {
  return {
    id, display: id, orphan: false, kind: adapter ? 'checkpoint' : 'checkpoint', language: 'en',
    narrator_engine: adapter ? 'drama3' : 'higgs-v3',
    backend_supported: true, installed: true, resident: false, loadable, reason: loadable ? null : 'not loadable',
    revision, adapter, base_revision: adapter ? 'base' : null,
    fingerprint: `${id}@${revision}`, memory_bytes_estimate: 1, estimate_basis: 'declared',
    max_chars: 800, sample_rate: 24000, takes: 1, needs_reference: false,
    edges: { pads: false, fade_in_ms: 10, fade_out_ms: 25 },
    serving: {
      max_num_seqs: 4, max_num_seqs_note: 'fixture', mem_fraction: 0.6, mem_fraction_note: 'fixture',
      context_length: 4096, context_length_note: 'fixture',
    },
    pace: {
      pace_chars_per_sec: 16, max_chars_per_sec: 21, min_chars_per_sec: 12,
      target_chars: null, safe_min_chars: 600, safe_max_chars: 800,
    },
  };
}

/** A fake Crucible that answers /v1/voices with `rows` and nothing else. */
function fakeCrucible(rows) {
  const server = http.createServer((req, res) => {
    const route = new URL(req.url, 'http://127.0.0.1').pathname;
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (route === '/v1/voices' && req.method === 'GET') return send(200, rows);
    if (route === '/v1/ping') return send(200, { crucible: true, name: 'fake', api_version: 1, auth: 'token' });
    return send(404, { error: { code: 'not_found', message: route } });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      let closed = false;
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => {
          if (closed) return r();
          closed = true;
          server.closeAllConnections?.();
          server.close(() => r());
        }),
      });
    });
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
