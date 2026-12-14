/**
 * clipforge-process.js — headless ClipForge chain runner.
 *
 * Runs a recipe over an input WAV THROUGH the shared chain engine
 * (dist/electron/clipforge-chain.js) — the exact same module the ClipForge IPC
 * layer uses, so the CLI and GUI can never drift. Prints a human-readable
 * per-stage summary and the provenance path.
 *
 *   node cli/clipforge-process.js --input <wav> --recipe <recipe.json> \
 *        --out <out.wav> [--work-dir <dir>] [--keep-stages]
 *
 * A second verb, `speakers`, buckets clips by voice actor (see runSpeakers):
 *   node cli/clipforge-process.js speakers --input <file-or-dir> --out <dir> \
 *        [--cluster-threshold X] [--mixed-threshold Y] [--min-clip 3] \
 *        [--max-clip 20] [--device cpu] [--python <python.exe>]
 *
 * Further verbs:
 *   `narration` — split a corpus into narration vs character-voice clips by the
 *      book's own quote marks (see runNarration). TEXT selects; exact.
 *   `verify`    — embedding sweep: is every clip really the narrator? (runVerify).
 *      Catches a FOREIGN voice; cannot separate character voices (they overlap).
 *   `merge`/`split` — Adobe round-trip (runMerge/runSplit)
 *   `sentences` — accurate per-clip transcripts from the epub (runSentences):
 *   node cli/clipforge-process.js sentences --clips <dir-or-list.txt> \
 *        --epub <book.epub> --out <dir> --speaker <name> \
 *        [--book-vtt <vtt> --spans <json>]   # map mode; else anchor (whisper)
 *      (the Crucible way now: bookforge-cli generate-sentences --clips, cli/generate-sentences.js)
 *   `cleanup`   — BookForge's AI cleanup over a corpus's text, the app's way: triage,
 *      then the cleaner on what triage flags (runCleanup):
 *   node cli/clipforge-process.js cleanup --vtt <aligned.vtt> --out <cleaned.vtt> \
 *        [--crucible-server <name>] [--no-triage] [--language en]
 *
 * BookForge must be BUILT (dist/electron present) but need NOT be running. The
 * electron shim is preloaded so the compiled bridge's `require('electron')`
 * (via tool-paths → ffmpeg/ffprobe resolution) resolves under plain node.
 *
 * NO FALLBACKS: a missing/invalid arg, an unknown engine, a bad setting, or a
 * failed ffmpeg invocation exits NON-ZERO with the thrown message. Nothing is
 * swallowed; nothing is silently defaulted.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
require('./electron-stub.js'); // intercept require('electron') for the compiled chain engine

/**
 * A TOOL PATH THIS MACHINE OWNS — the flag, else the named environment
 * variable, else a REFUSAL naming both.
 *
 * These were hard-coded absolute paths under one operator's home. Two things
 * were wrong with that, and this fixes both. A conda env's location is a fact
 * owned by the machine it is installed on, so a copy of it in a tracked file is
 * the one-fact-two-owners shape — and this repo is public, so the copy also
 * published that machine's layout. And it read as a "default" while behaving as
 * a FALLBACK: on any machine laid out differently it produced a path nobody
 * chose, and the failure surfaced as a puzzling "not found" instead of "you
 * never told me where this is".
 */
function machinePath(flagValue, flagName, envName, what) {
  if (flagValue) return path.resolve(flagValue);
  const fromEnv = (process.env[envName] || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  throw new Error(
    what + ' is not configured, and clipforge will not guess it: where a conda env or a\n'
    + '  binary lives is a fact about THIS machine, not about the repo.\n'
    + '  Name it with ' + flagName + ' <path>, or set ' + envName + '.');
}

/** %APPDATA%, or a refusal. Windows always sets it; nothing else may stand in. */
function appDataDir() {
  const appData = (process.env.APPDATA || '').trim();
  if (!appData) {
    throw new Error(
      'APPDATA is not set, and this path is BookForge\'s own runtime directory under it.\n'
      + '  That variable is Windows\'s to provide — a substitute here would name a folder\n'
      + '  the app has never written to.');
  }
  return appData;
}

// anchor mode transcribes with faster-whisper, which lives in BookForge's tools
// env (runtime/tools-env, formerly runtime/e2a-env). Map mode has no whisper
// dependency (runs fine under clipforge-speakers).
const toolsPython = () => path.join(appDataDir(), 'BookForge', 'runtime', 'tools-env', 'python.exe');

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) continue;
    const body = t.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) { a[body.slice(0, eq)] = body.slice(eq + 1); }
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { a[body] = argv[++i]; }
    else { a[body] = true; }
  }
  return a;
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function runChainVerb(args) {
  if (!args.input) throw new Error('--input <wav> is required');
  if (!args.recipe) throw new Error('--recipe <recipe.json> is required');
  if (!args.out) throw new Error('--out <out.wav> is required');

  const inputPath = path.resolve(args.input);
  if (!fs.existsSync(inputPath)) throw new Error(`input not found: ${inputPath}`);
  const recipePath = path.resolve(args.recipe);
  if (!fs.existsSync(recipePath)) throw new Error(`recipe not found: ${recipePath}`);
  const outputPath = path.resolve(args.out);

  // Work dir: explicit --work-dir, else a scratch dir next to the output. Not a
  // hidden default location — it is printed, and cleaned unless --keep-stages.
  const keepStages = args['keep-stages'] === true;
  const workDir = args['work-dir']
    ? path.resolve(args['work-dir'])
    : fs.mkdtempSync(path.join(os.tmpdir(), 'clipforge-stages-'));

  let recipe;
  try {
    recipe = JSON.parse(fs.readFileSync(recipePath, 'utf-8'));
  } catch (e) {
    throw new Error(`recipe JSON is unparseable (${recipePath}): ${e.message}`);
  }

  const chainModPath = path.resolve(__dirname, '..', 'dist', 'electron', 'clipforge-chain.js');
  if (!fs.existsSync(chainModPath)) {
    throw new Error(`compiled chain engine missing: ${chainModPath} — build first (npx tsc -p tsconfig.electron.json)`);
  }
  const chain = require(chainModPath);
  if (typeof chain.runChain !== 'function') {
    throw new Error('compiled clipforge-chain is missing runChain — rebuild (npx tsc -p tsconfig.electron.json)');
  }

  const t0 = Date.now();
  const result = await chain.runChain({ inputPath, recipe, outputPath, workDir, keepStages });
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const prov = result.provenance;
  console.log('');
  console.log(`ClipForge chain — recipe "${prov.recipe.name}" (v${prov.recipe.recipeVersion})`);
  console.log(`  ffmpeg:  ${prov.ffmpegVersion}`);
  console.log(`  input:   ${prov.input.path}`);
  console.log(`           ${prov.input.sampleRate} Hz / ${prov.input.channels} ch / ` +
    `${prov.input.durationSeconds.toFixed(3)} s / ${fmtBytes(prov.input.sizeBytes)}`);
  console.log(`           sha256 ${prov.input.sha256}`);
  console.log('');
  console.log(`  stages (${prov.steps.length}):`);
  for (const s of prov.steps) {
    console.log(`   [${String(s.index).padStart(2, '0')}] ${s.engine}`);
    console.log(`        settings: ${JSON.stringify(s.settings)}`);
    console.log(`        filter:   ${s.ffmpegFilter}`);
    console.log(`        out:      ${s.outputDurationSeconds.toFixed(3)} s / ${fmtBytes(s.outputSizeBytes)}  ` +
      `(in ${s.inputDurationSeconds.toFixed(3)} s → out ${s.outputDurationSeconds.toFixed(3)} s)`);
    if (keepStages) console.log(`        stage wav: ${s.outputPath}`);
  }
  console.log('');
  console.log(`  output:  ${prov.output.path}`);
  console.log(`           ${prov.output.durationSeconds.toFixed(3)} s / ${fmtBytes(prov.output.sizeBytes)}`);
  console.log(`           sha256 ${prov.output.sha256}`);
  console.log(`  provenance: ${result.provenancePath}`);
  if (keepStages) console.log(`  work dir (stages kept): ${workDir}`);
  console.log(`  done in ${elapsed}s`);
  process.exitCode = 0;
}

/**
 * speakers verb — bucket clips by voice actor via the resemblyzer worker.
 *
 * Delegates all audio work to cli/py/speaker_buckets.py in the dedicated
 * clipforge-speakers conda env. This JS side only validates args, locates the
 * env python + ffmpeg (FAILING LOUDLY with an install hint if the python is
 * missing — never a silent fallback), spawns the worker, relays its
 * progress/summary lines, and writes a run provenance JSON next to the output.
 */
async function runSpeakers(args) {
  if (!args.input) throw new Error('speakers: --input <file-or-dir> is required');
  if (!args.out) throw new Error('speakers: --out <dir> is required');

  const inputPath = path.resolve(args.input);
  if (!fs.existsSync(inputPath)) throw new Error(`input not found: ${inputPath}`);
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });

  const python = machinePath(args.python, '--python', 'CLIPFORGE_SPEAKERS_PYTHON',
    'the clipforge-speakers python');
  if (!fs.existsSync(python)) {
    throw new Error(
      `speakers python not found: ${python}\n` +
      '  Create the dedicated env (one-time):\n' +
      '    C:\\Users\\<user>\\Miniforge3\\Scripts\\conda.exe create -n clipforge-speakers python=3.11 -y\n' +
      '    C:\\Users\\<user>\\Miniforge3\\envs\\clipforge-speakers\\python.exe -m pip install torch --index-url https://download.pytorch.org/whl/cpu\n' +
      '    C:\\Users\\<user>\\Miniforge3\\envs\\clipforge-speakers\\python.exe -m pip install resemblyzer soundfile librosa scipy webrtcvad-wheels\n' +
      '  ...or pass --python <python.exe> pointing at an env that has those packages.');
  }
  const ffmpeg = machinePath(args.ffmpeg, '--ffmpeg', 'CLIPFORGE_FFMPEG', 'ffmpeg');
  if (!fs.existsSync(ffmpeg)) {
    throw new Error(`ffmpeg not found: ${ffmpeg} — pass --ffmpeg <ffmpeg.exe>`);
  }

  const worker = path.resolve(__dirname, 'py', 'speaker_buckets.py');
  if (!fs.existsSync(worker)) throw new Error(`speaker worker missing: ${worker}`);

  // Thresholds (measured defaults live in the worker; only forward when the
  // user set them — no silent duplication of defaults across the two files).
  const numFlag = (name) => (args[name] === undefined ? undefined : Number(args[name]));
  const forwarded = {
    'cluster-threshold': numFlag('cluster-threshold'),
    'mixed-threshold': numFlag('mixed-threshold'),
    'mixed-min-frac': numFlag('mixed-min-frac'),
    'music-threshold': numFlag('music-threshold'),
    'uncertain-margin': numFlag('uncertain-margin'),
    'min-clip': numFlag('min-clip'),
    'max-clip': numFlag('max-clip'),
    'top-db': numFlag('top-db'),
    'window-rate': numFlag('window-rate'),
  };
  const device = args.device || 'cpu';

  const cmd = [worker, '--input', inputPath, '--out', outDir, '--ffmpeg', ffmpeg, '--device', device];
  for (const [k, v] of Object.entries(forwarded)) {
    if (v !== undefined) {
      if (Number.isNaN(v)) throw new Error(`--${k} must be a number`);
      cmd.push(`--${k}`, String(v));
    }
  }

  console.log(`ClipForge speakers — worker: ${worker}`);
  console.log(`  python:  ${python}`);
  console.log(`  input:   ${inputPath}`);
  console.log(`  out:     ${outDir}`);
  console.log(`  device:  ${device}`);
  console.log('');

  const t0 = Date.now();
  const env = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
  const result = await new Promise((resolve, reject) => {
    const child = spawn(python, cmd, { env });
    let stdoutBuf = '';
    let resultLine = null;
    let errorLine = null;
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl).replace(/\r$/, '');
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line.startsWith('RESULT ')) { resultLine = line.slice(7); }
        else if (line.startsWith('ERROR ')) { errorLine = line.slice(6); console.error(`  ${line}`); }
        else if (line.startsWith('STAGE ')) { console.log(`  [stage] ${line.slice(6)}`); }
        else if (line.startsWith('PROGRESS ')) { /* swallow numeric heartbeat */ }
        else { console.log(line); }
      }
    });
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(errorLine || `speaker worker exited ${code}`));
        return;
      }
      if (!resultLine) { reject(new Error('speaker worker produced no RESULT line')); return; }
      try { resolve(JSON.parse(resultLine)); }
      catch (e) { reject(new Error(`speaker worker RESULT unparseable: ${e.message}`)); }
    });
  });
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  // Run provenance next to the output (the worker also writes speakers.json;
  // this records the invocation itself — versions live inside speakers.json).
  const provenance = {
    verb: 'speakers',
    ranAt: new Date().toISOString(),
    elapsedSeconds: Number(elapsed),
    python,
    ffmpeg,
    worker,
    input: inputPath,
    out: outDir,
    device,
    thresholds: Object.fromEntries(Object.entries(forwarded).filter(([, v]) => v !== undefined)),
    result,
    speakersJson: result.speakersJson,
  };
  const provPath = path.join(outDir, 'speakers.provenance.json');
  fs.writeFileSync(provPath, JSON.stringify(provenance, null, 2));

  console.log('');
  console.log(`  clusters: ${result.clusters}  music: ${result.music}  mixed: ${result.mixed}  uncertain: ${result.uncertain}`);
  console.log(`  embedded: ${result.embedded}/${result.total} clips`);
  console.log(`  speakers.json: ${result.speakersJson}`);
  console.log(`  provenance:    ${provPath}`);
  console.log(`  done in ${elapsed}s`);
  process.exitCode = 0;
}

/**
 * Spawn a cli/py worker, relaying its STAGE/ERROR lines and PROGRESS heartbeat,
 * and resolve the parsed RESULT-line JSON. Shared by the merge/split verbs (the
 * speakers verb predates this and keeps its own copy). NO FALLBACKS: a non-zero
 * exit or a missing RESULT rejects with the worker's own ERROR message.
 */
function spawnWorker(python, cmd) {
  const env = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
  return new Promise((resolve, reject) => {
    const child = spawn(python, cmd, { env });
    let buf = '';
    let resultLine = null;
    let errorLine = null;
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (line.startsWith('RESULT ')) { resultLine = line.slice(7); }
        else if (line.startsWith('ERROR ')) { errorLine = line.slice(6); console.error(`  ${line}`); }
        else if (line.startsWith('STAGE ')) { console.log(`  [stage] ${line.slice(6)}`); }
        else if (line.startsWith('PROGRESS ')) { /* swallow numeric heartbeat */ }
        else { console.log(line); }
      }
    });
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) { reject(new Error(errorLine || `worker exited ${code}`)); return; }
      if (!resultLine) { reject(new Error('worker produced no RESULT line')); return; }
      try { resolve(JSON.parse(resultLine)); }
      catch (e) { reject(new Error(`worker RESULT unparseable: ${e.message}`)); }
    });
  });
}

function resolveMergemapWorker(args) {
  const python = machinePath(args.python, '--python', 'CLIPFORGE_SPEAKERS_PYTHON',
    'the clipforge-speakers python');
  if (!fs.existsSync(python)) {
    throw new Error(
      `python not found: ${python}\n` +
      '  merge/split reuse the clipforge-speakers env (numpy + soundfile). Create it (one-time):\n' +
      '    C:\\Users\\<user>\\Miniforge3\\Scripts\\conda.exe create -n clipforge-speakers python=3.11 -y\n' +
      '    C:\\Users\\<user>\\Miniforge3\\envs\\clipforge-speakers\\python.exe -m pip install numpy soundfile librosa\n' +
      '  ...or pass --python <python.exe> pointing at an env that has numpy + soundfile.');
  }
  const worker = path.resolve(__dirname, 'py', 'clip_mergemap.py');
  if (!fs.existsSync(worker)) throw new Error(`mergemap worker missing: ${worker}`);
  return { python, worker };
}

/**
 * merge verb — assemble many clips into one wav for an Adobe Podcast round-trip.
 *
 * Two mutually-exclusive selection modes (exactly one required):
 *   --list <txt>                              (newline-delimited clip paths)
 *   --speakers <json> --bucket <c> --source <file> --minutes <N>
 *
 * The JS side validates the mode, locates the env python (+ ffmpeg for bucket
 * mode), spawns clip_mergemap.py, and writes a run provenance JSON. The worker
 * writes <out>.mergemap.json (the per-segment timeline).
 */
async function runMerge(args) {
  if (!args.out) throw new Error('merge: --out <out.wav> is required');
  const hasList = !!args.list;
  const bucketFlags = ['speakers', 'bucket', 'source', 'minutes'];
  const hasBucketAny = bucketFlags.some((k) => args[k] !== undefined);
  if (hasList && hasBucketAny) {
    throw new Error('merge: pass EITHER --list OR the --speakers/--bucket/--source/--minutes set, not both');
  }
  if (!hasList && !hasBucketAny) {
    throw new Error('merge: one selection mode required — --list <txt> OR --speakers <json> --bucket <c> --source <file> --minutes <N>');
  }
  const mode = hasList ? 'list' : 'bucket';
  if (mode === 'bucket') {
    for (const k of bucketFlags) {
      if (args[k] === undefined) throw new Error(`merge --speakers/bucket mode requires --${k}`);
    }
  }
  const gap = args.gap === undefined ? 0 : Number(args.gap);
  if (Number.isNaN(gap) || gap < 0) throw new Error('--gap must be a number >= 0');

  const outputPath = path.resolve(args.out);
  const { python, worker } = resolveMergemapWorker(args);

  const cmd = [worker, 'merge', '--mode', mode, '--out', outputPath, '--gap', String(gap)];
  let ffmpeg = null;
  if (mode === 'list') {
    const listPath = path.resolve(args.list);
    if (!fs.existsSync(listPath)) throw new Error(`--list file not found: ${listPath}`);
    cmd.push('--list', listPath);
  } else {
    const speakers = path.resolve(args.speakers);
    const source = path.resolve(args.source);
    if (!fs.existsSync(speakers)) throw new Error(`--speakers json not found: ${speakers}`);
    if (!fs.existsSync(source)) throw new Error(`--source not found: ${source}`);
    const minutes = Number(args.minutes);
    if (Number.isNaN(minutes) || minutes <= 0) throw new Error('--minutes must be a number > 0');
    ffmpeg = machinePath(args.ffmpeg, '--ffmpeg', 'CLIPFORGE_FFMPEG', 'ffmpeg');
    if (!fs.existsSync(ffmpeg)) throw new Error(`ffmpeg not found: ${ffmpeg} — pass --ffmpeg <ffmpeg.exe>`);
    cmd.push('--speakers', speakers, '--bucket', String(args.bucket),
      '--source', source, '--minutes', String(minutes), '--ffmpeg', ffmpeg);
  }

  console.log(`ClipForge merge — worker: ${worker}`);
  console.log(`  python:  ${python}`);
  console.log(`  mode:    ${mode}`);
  console.log(`  out:     ${outputPath}`);
  console.log(`  gap:     ${gap} s`);
  console.log('');

  const t0 = Date.now();
  const result = await spawnWorker(python, cmd);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const provenance = {
    verb: 'merge',
    ranAt: new Date().toISOString(),
    elapsedSeconds: Number(elapsed),
    python, worker, ffmpeg,
    mode, gap, out: outputPath,
    selection: mode === 'list'
      ? { list: path.resolve(args.list) }
      : { speakers: path.resolve(args.speakers), bucket: args.bucket, source: path.resolve(args.source), minutes: Number(args.minutes) },
    result,
    mergemap: result.mergemapPath,
  };
  const provPath = outputPath + '.provenance.json';
  fs.writeFileSync(provPath, JSON.stringify(provenance, null, 2));

  console.log('');
  console.log(`  segments: ${result.segments}  ${result.sampleRate} Hz / ${result.channels} ch  total ${result.totalDuration.toFixed(3)} s`);
  console.log(`  mergemap:   ${result.mergemapPath}`);
  console.log(`  provenance: ${provPath}`);
  console.log(`  done in ${elapsed}s`);
  process.exitCode = 0;
}

/**
 * split verb — cut an Adobe-enhanced file back into the original clip
 * boundaries using a mergemap, snapping each join to its silence trough and
 * reporting Adobe's timing drift.
 */
async function runSplit(args) {
  if (!args.input) throw new Error('split: --input <enhanced.wav> is required');
  if (!args.map) throw new Error('split: --map <x.mergemap.json> is required');
  if (!args.out) throw new Error('split: --out <dir> is required');

  const inputPath = path.resolve(args.input);
  const mapPath = path.resolve(args.map);
  const outDir = path.resolve(args.out);
  if (!fs.existsSync(inputPath)) throw new Error(`input not found: ${inputPath}`);
  if (!fs.existsSync(mapPath)) throw new Error(`mergemap not found: ${mapPath}`);
  fs.mkdirSync(outDir, { recursive: true });

  const snapWindow = args['snap-window'] === undefined ? 0.5 : Number(args['snap-window']);
  const tolerance = args.tolerance === undefined ? 1.0 : Number(args.tolerance);
  if (Number.isNaN(snapWindow) || snapWindow <= 0) throw new Error('--snap-window must be a number > 0');
  if (Number.isNaN(tolerance) || tolerance < 0) throw new Error('--tolerance must be a number >= 0');

  const { python, worker } = resolveMergemapWorker(args);
  const cmd = [worker, 'split', '--input', inputPath, '--map', mapPath, '--out', outDir,
    '--snap-window', String(snapWindow), '--tolerance', String(tolerance)];

  console.log(`ClipForge split — worker: ${worker}`);
  console.log(`  python:  ${python}`);
  console.log(`  input:   ${inputPath}`);
  console.log(`  map:     ${mapPath}`);
  console.log(`  out:     ${outDir}`);
  console.log(`  snap-window: ${snapWindow} s   tolerance: ${tolerance} s`);
  console.log('');

  const t0 = Date.now();
  const result = await spawnWorker(python, cmd);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const provenance = {
    verb: 'split',
    ranAt: new Date().toISOString(),
    elapsedSeconds: Number(elapsed),
    python, worker,
    input: inputPath, map: mapPath, out: outDir,
    snapWindow, tolerance,
    result,
    splitmap: result.splitmapPath,
  };
  const provPath = path.join(outDir, 'split.provenance.json');
  fs.writeFileSync(provPath, JSON.stringify(provenance, null, 2));

  console.log('');
  console.log(`  segments: ${result.segments}  ${result.sampleRate} Hz / ${result.channels} ch`);
  console.log(`  drift: max |${result.driftMaxAbs.toFixed(4)}| s   mean |${result.driftMeanAbs.toFixed(4)}| s`);
  console.log(`  splitmap:   ${result.splitmapPath}`);
  console.log(`  provenance: ${provPath}`);
  console.log(`  done in ${elapsed}s`);
  process.exitCode = 0;
}

/**
 * sentences verb — accurate per-clip transcripts for Orpheus training.
 *
 * DOCTRINE (Owen, verbatim): "we should always be using sentence generation to
 * get exact text for orpheus training." The output text is the EPUB's exact
 * words wherever alignment is CONFIDENT; a clip that cannot be placed with
 * confidence is flagged `uncertain` and gets NO text row (never a best guess).
 *
 * Two modes (selected by whether --book-vtt is present):
 *   MAP    (--book-vtt <vtt> --spans <json>): clip position in the book timeline
 *          is known; text = the book-VTT cues contained in the clip's span.
 *   ANCHOR (no --book-vtt): CPU faster-whisper transcribes the clip as a LOCATOR
 *          only, then the ASR is fuzzy-anchored against the epub; output text is
 *          the epub's exact words for the matched span.
 *
 * The JS side validates args, resolves the worker python (anchor => the tools
 * runtime env for faster_whisper; map => the clipforge-speakers env — both
 * overridable with --python, both FAIL LOUDLY if missing), spawns
 * cli/py/clip_sentences.py, relays its STAGE/RESULT lines, and writes a run
 * provenance JSON. Audio is never copied or modified — this verb produces text.
 */
async function runSentences(args) {
  if (!args.clips) throw new Error('sentences: --clips <dir-or-list.txt> is required');
  if (!args.epub) throw new Error('sentences: --epub <book.epub> is required');
  if (!args.out) throw new Error('sentences: --out <dir> is required');
  if (!args.speaker) throw new Error('sentences: --speaker <name> is required');

  const clipsPath = path.resolve(args.clips);
  if (!fs.existsSync(clipsPath)) throw new Error(`--clips not found: ${clipsPath}`);
  const epubPath = path.resolve(args.epub);
  if (!fs.existsSync(epubPath)) throw new Error(`--epub not found: ${epubPath}`);
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });

  // Mode is decided by --book-vtt presence (map) vs absence (anchor).
  const mapMode = args['book-vtt'] !== undefined;
  const mode = mapMode ? 'map' : 'anchor';

  // Default python per mode: anchor needs faster_whisper (tools env); map does not
  // (clipforge-speakers env). --python overrides both. FAIL LOUDLY if missing.
  const defaultPython = mapMode
    ? machinePath(undefined, '--python', 'CLIPFORGE_SPEAKERS_PYTHON', 'the clipforge-speakers python')
    : toolsPython();
  const python = args.python ? path.resolve(args.python) : defaultPython;
  if (!fs.existsSync(python)) {
    if (mapMode) {
      throw new Error(
        `sentences python not found: ${python}\n` +
        '  map mode reuses the clipforge-speakers env (no whisper needed). Create it, or\n' +
        '  pass --python <python.exe> pointing at any env with a stdlib python 3.');
    }
    throw new Error(
      `sentences (anchor) python not found: ${python}\n` +
      '  anchor mode transcribes with faster-whisper, which lives in BookForge\'s tools env.\n' +
      '  Expected: %APPDATA%\\BookForge\\runtime\\tools-env\\python.exe (run BookForge once\n' +
      '  to install it), or pass --python <python.exe> pointing at an env with faster_whisper.');
  }

  const worker = path.resolve(__dirname, 'py', 'clip_sentences.py');
  if (!fs.existsSync(worker)) throw new Error(`sentences worker missing: ${worker}`);

  const cmd = [worker, '--mode', mode, '--clips', clipsPath, '--epub', epubPath,
    '--out', outDir, '--speaker', String(args.speaker)];

  if (mapMode) {
    const bookVtt = path.resolve(args['book-vtt']);
    if (!fs.existsSync(bookVtt)) throw new Error(`--book-vtt not found: ${bookVtt}`);
    if (!args.spans) throw new Error('sentences map mode requires --spans <json>');
    const spans = path.resolve(args.spans);
    if (!fs.existsSync(spans)) throw new Error(`--spans not found: ${spans}`);
    cmd.push('--book-vtt', bookVtt, '--spans', spans);
    if (args['edge-tol'] !== undefined) {
      const et = Number(args['edge-tol']);
      if (Number.isNaN(et) || et < 0) throw new Error('--edge-tol must be a number >= 0');
      cmd.push('--edge-tol', String(et));
    }
  } else {
    if (args.spans !== undefined || args['edge-tol'] !== undefined) {
      throw new Error('sentences: --spans/--edge-tol only apply to map mode (which needs --book-vtt)');
    }
    if (args['fidelity-threshold'] !== undefined) {
      const v = Number(args['fidelity-threshold']);
      if (Number.isNaN(v) || v < 0 || v > 1) throw new Error('--fidelity-threshold must be a number in [0,1]');
    }
    if (args.model) cmd.push('--model', String(args.model));
    const device = args.device || 'cpu';
    cmd.push('--device', device);
    for (const flag of ['similarity-threshold', 'fidelity-threshold']) {
      if (args[flag] !== undefined) {
        const v = Number(args[flag]);
        if (Number.isNaN(v)) throw new Error(`--${flag} must be a number`);
        cmd.push(`--${flag}`, String(v));
      }
    }
  }

  console.log(`ClipForge sentences — worker: ${worker}`);
  console.log(`  python:  ${python}`);
  console.log(`  mode:    ${mode}`);
  console.log(`  clips:   ${clipsPath}`);
  console.log(`  epub:    ${epubPath}`);
  console.log(`  speaker: ${args.speaker}`);
  console.log(`  out:     ${outDir}`);
  console.log('');

  const t0 = Date.now();
  const result = await spawnWorker(python, cmd);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const provenance = {
    verb: 'sentences',
    ranAt: new Date().toISOString(),
    elapsedSeconds: Number(elapsed),
    python, worker, mode,
    clips: clipsPath,
    epub: epubPath,
    speaker: String(args.speaker),
    out: outDir,
    selection: mapMode
      ? { bookVtt: path.resolve(args['book-vtt']), spans: path.resolve(args.spans),
          edgeTol: args['edge-tol'] === undefined ? undefined : Number(args['edge-tol']) }
      : { model: args.model || 'medium', device: args.device || 'cpu',
          similarityThreshold: args['similarity-threshold'] === undefined ? undefined : Number(args['similarity-threshold']),
          fidelityThreshold: args['fidelity-threshold'] === undefined ? undefined : Number(args['fidelity-threshold']) },
    result,
    metadata: result.metadataPath,
    report: result.reportPath,
  };
  const provPath = path.join(outDir, 'sentences.provenance.json');
  fs.writeFileSync(provPath, JSON.stringify(provenance, null, 2));

  console.log('');
  console.log(`  ok: ${result.okCount}  uncertain: ${result.uncertainCount}  of ${result.total} clips  (match rate ${(result.matchRate * 100).toFixed(1)}%)`);
  if (result.benchmark) {
    const b = result.benchmark;
    console.log(`  whisper ${b.model}/${b.compute_type} on ${b.device}: load ${b.model_load_seconds}s, ` +
      `warm mean ${b.transcribe_warm_mean_seconds}s/clip, cold first ${b.cold_first_clip_incl_load_seconds}s`);
  }
  console.log(`  metadata:   ${result.metadataPath}`);
  console.log(`  report:     ${result.reportPath}`);
  console.log(`  provenance: ${provPath}`);
  console.log(`  done in ${elapsed}s`);
  process.exitCode = 0;
}

/**
 * runNarration — split a cut corpus into NARRATION vs CHARACTER-VOICE clips.
 *
 * WHY (Owen, 2026-07-24): narrators drop into character voices unpredictably, and
 * a voice model trained on the mix reproduces them at random — "it sounds worse
 * than just using normal narration voice over dialogue". A narration-only corpus
 * fixes it (proven by ds_nr1, the shipped deathstalker).
 *
 * TEXT IS THE SELECTOR, EMBEDDINGS ARE THE VERIFIER (the ds_nr1 doctrine). A clip
 * whose text carries a double-quote is dialogue by the BOOK'S OWN punctuation —
 * exact, free, and immune to the acoustic ambiguity that makes clustering guess.
 * `speakers` (WeSpeaker/pyannote) then CONFIRMS the narration bucket has no
 * acoustic outliers; it is not used to choose.
 *
 * Residual, measured on Marked Man: unquoted direct speech ("...had said X") is
 * invisible to quote flagging — 4.8% of clips, harmless there. Report it, don't
 * silently pretend the split is perfect.
 *
 *   node cli/clipforge-process.js narration --corpus <dir> [--out <dir>] [--min-chars 40]
 *
 * --corpus  a cut corpus (wavs/ + metadata_train.csv + metadata_eval.csv)
 * --out     write narration/ and dialogue/ metadata CSVs here (default: alongside)
 * NO FALLBACKS: a missing corpus or unreadable metadata exits non-zero.
 */
async function runNarration(args) {
  const corpus = args.corpus;
  if (!corpus) throw new Error('narration: --corpus <dir> is required');
  if (!fs.existsSync(corpus)) throw new Error(`narration: corpus not found: ${corpus}`);
  const outDir = args.out || corpus;
  const minChars = Number(args['min-chars'] || 40);
  if (!Number.isFinite(minChars) || minChars < 0) {
    throw new Error(`narration: --min-chars must be a non-negative number (got ${args['min-chars']})`);
  }

  const rows = [];
  for (const split of ['train', 'eval']) {
    const p = path.join(corpus, `metadata_${split}.csv`);
    if (!fs.existsSync(p)) continue;
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).slice(1).filter(Boolean);
    for (const line of lines) {
      const parts = line.split('|');
      if (parts.length >= 3) rows.push({ wav: parts[0], text: parts[1], speaker: parts[2], split });
    }
  }
  if (rows.length === 0) throw new Error(`narration: no metadata rows under ${corpus}`);

  // Double-quote characters only. Apostrophes are ubiquitous in prose and would
  // flag nearly every clip; a curly right-single-quote is also a common apostrophe.
  const QUOTES = ['"', '“', '”', '«', '»', '‹', '›'];
  const hasQuote = (t) => QUOTES.some((q) => t.includes(q));
  // Unquoted direct speech: a said/asked/replied verb adjacent to a comma-ish
  // boundary. Reported as a WARNING bucket, never auto-dropped — it is a known
  // 4.8% residual and over-filtering costs more narration than it saves.
  const SPEECH_VERB = /\b(said|asked|replied|shouted|whispered|muttered|answered|called|added|continued)\b/i;

  const narration = [];
  const dialogue = [];
  const suspect = [];
  for (const r of rows) {
    if (hasQuote(r.text)) { dialogue.push(r); continue; }
    if (r.text.replace(/\s+/g, ' ').trim().length < minChars) { dialogue.push(r); continue; }
    narration.push(r);
    if (SPEECH_VERB.test(r.text)) suspect.push(r);
  }

  const write = (name, list) => {
    const out = path.join(outDir, `metadata_${name}.csv`);
    fs.writeFileSync(out, ['audio_file|text|speaker_name', ...list.map((r) => `${r.wav}|${r.text}|${r.speaker}`)].join('\n') + '\n', 'utf8');
    return out;
  };
  const nPath = write('narration', narration);
  const dPath = write('dialogue', dialogue);

  const pct = (n) => `${((n / rows.length) * 100).toFixed(1)}%`;
  console.log(`[narration] corpus ${corpus}`);
  console.log(`  clips total            : ${rows.length}`);
  console.log(`  NARRATION (no quotes)  : ${narration.length} (${pct(narration.length)})  -> ${nPath}`);
  console.log(`  dialogue / too short   : ${dialogue.length} (${pct(dialogue.length)})  -> ${dPath}`);
  console.log(`  narration clips that still contain a speech verb (unquoted direct`);
  console.log(`  speech — known ~4.8% residual, NOT removed): ${suspect.length}`);
  console.log(`  VERIFY acoustically:  node cli/clipforge-process.js speakers --input ${corpus}/wavs --out <dir>`);
}

/**
 * runVerify — is every clip in this corpus actually the narrator?
 *
 * Delegates to cli/py/speaker_verify.py in the tools env (which already has
 * pyannote.audio + soundfile + torch — no new install). Embeds with
 * pyannote/wespeaker-voxceleb-resnet34-LM, builds a centroid from a KNOWN-narrator
 * reference set, and flags clips that sit far from it.
 *
 * Complements `narration`, it does not overlap:
 *   narration  = TEXT (quote marks)  -> excludes CHARACTER voices. Exact.
 *   verify     = EMBEDDINGS          -> catches a FOREIGN voice. Threshold.
 * MEASURED on Alloy of Law (300 clips, centroid from narration): narration median
 * 0.9316 / min 0.5655; dialogue median 0.8644 / min 0.5901. Character voices pull
 * similarity down but the distributions OVERLAP — narration dips below dialogue's
 * floor — so no threshold separates them. Never use this to pick clips; use it to
 * find an intruder. A genuinely different announcer scores ~0.17 on this embedder
 * (the deathstalker_rv2h HarperAudio promo was 0.051), which is what the 0.40
 * default is calibrated for.
 *
 * NOTE the thresholds are WESPEAKER-SCALE. The `speakers` verb uses resemblyzer,
 * where a different speaker still scores ~0.79 — passing 0.40 there would flag
 * nothing. Do not carry numbers between the two.
 *
 *   node cli/clipforge-process.js verify --corpus <dir> \
 *        [--reference metadata_narration.csv] [--compare metadata_dialogue.csv] \
 *        [--flag-below 0.40] [--out report.json] [--limit N] [--python <exe>]
 */
async function runVerify(args) {
  if (!args.corpus) throw new Error('verify: --corpus <dir> is required');
  const corpus = path.resolve(args.corpus);
  if (!fs.existsSync(corpus)) throw new Error(`verify: corpus not found: ${corpus}`);

  const python = args.python ? path.resolve(args.python) : toolsPython();
  if (!fs.existsSync(python)) {
    throw new Error(
      `verify python not found: ${python}\n` +
      '  Needs pyannote.audio + soundfile + torch; the BookForge tools env has them.\n' +
      '  Override with --python <exe>.');
  }
  const script = path.resolve(__dirname, 'py', 'speaker_verify.py');
  if (!fs.existsSync(script)) throw new Error(`verify worker missing: ${script}`);

  const argv = [script, '--corpus', corpus];
  for (const [flag, key] of [['--reference', 'reference'], ['--compare', 'compare'],
                             ['--flag-below', 'flag-below'], ['--out', 'out'], ['--limit', 'limit']]) {
    if (args[key] !== undefined && args[key] !== true) argv.push(flag, String(args[key]));
  }
  console.log(`[verify] ${python} ${argv.slice(1).join(' ')}`);
  const code = await new Promise((resolve, reject) => {
    const child = spawn(python, argv, {
      stdio: 'inherit',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (code !== 0) throw new Error(`speaker_verify.py exited ${code}`);
}

// ===========================================================================
// TRAINING VERBS - ClipForge as the front door for the corpus pipeline.
//
// Owen, 2026-09-09: "at the end of the day, clipforge can act as a CLI wrapper
// for all the training tools we've built ... just make it the central hub for
// training tools."
//
// These verbs do NOT reimplement anything. Each spawns the proven script from
// the orpheus-finetune repo, where the behaviour was measured and where the
// field notes point. What is added is discoverability: one command surface,
// named arguments, and a --help carrying the WHY plus its field-note
// reference, so a green agent can read the pipeline instead of reconstructing
// it from seven scattered scripts.
//
// THE REPO IS NAMED, NEVER GUESSED - the same doctrine as qwenAlignEnv:
//   --training-root <dir> | CLIPFORGE_TRAINING_ROOT, and nothing else.
// An unresolvable root REFUSES BY NAME rather than silently doing nothing.
// ===========================================================================

// This same file runs on BOTH sides, deliberately (Owen, 2026-09-09: "we could move
// clipforge code to wsl"). Nothing needs moving: the CLIP tools need the WINDOWS BookForge
// components (whisperx-env, ffmpeg via tool-paths) while the GPU stack lives in WSL
// (higgs3, qwen-align, sgl-omni), so the pipeline genuinely spans two OSes. Verified
// 2026-09-09: this file loads and runs under WSL node v18. Which side you are on used to
// pick a hard-coded default path per side; those are gone — the paths are now named by
// flag or environment on whichever side you run, so there is nothing here to branch on but
// the campaign root below.
const IS_LINUX = process.platform === 'linux';

function resolveTrainingRoot(args) {
  const abs = machinePath(args['training-root'], '--training-root', 'CLIPFORGE_TRAINING_ROOT',
    'the orpheus-finetune checkout');
  if (!fs.existsSync(path.join(abs, 'pipeline', 'untreated'))) {
    throw new Error(
      'training root not found (no pipeline/untreated under it): ' + abs + '\n' +
      '  This is the orpheus-finetune repo, which holds the slicer and the row gate.\n' +
      '  Name it with --training-root <dir> or CLIPFORGE_TRAINING_ROOT.');
  }
  return abs;
}

function resolveTrainingPython(args, what) {
  const py = machinePath(args.python, '--python', 'CLIPFORGE_TRAINING_PYTHON',
    'the whisperx python');
  if (!fs.existsSync(py)) {
    throw new Error(
      what + ' python not found: ' + py + '\n' +
      '  The row gate needs faster-whisper (BookForge whisperx-env has it). The slicer needs\n' +
      '  soundfile + numpy + scipy, which whisperx-env does NOT have - pass a python that does.\n' +
      '  Override with --python <exe>.');
  }
  return py;
}

async function spawnTraining(python, script, argv, cwd, label, teeTo) {
  console.log('[' + label + '] ' + python + ' ' + path.basename(script) + ' ' + argv.join(' '));
  // teeTo mirrors the child's output into a file BESIDE ITS OWN OUTPUT. The sigma run wrote the
  // trainer's stdout to /tmp; WSL cleared /tmp on the next distro restart and took the whole eval
  // history with it, so an interrupted run could not be ranked (2026-09-10). A run's log belongs
  // in the run's own directory, which is the only place that survives the machine.
  let sink = null;
  if (teeTo) {
    fs.mkdirSync(path.dirname(teeTo), { recursive: true });
    sink = fs.createWriteStream(teeTo, { flags: 'a' });
    sink.write('\n=== ' + new Date().toISOString() + '  ' + path.basename(script) + ' ' + argv.join(' ') + '\n');
    console.log('[' + label + '] stdout also -> ' + teeTo);
  }
  const code = await new Promise((resolve, reject) => {
    const child = spawn(python, [script, ...argv], {
      cwd,
      stdio: sink ? ['inherit', 'pipe', 'pipe'] : 'inherit',
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '2',
        MKL_NUM_THREADS: process.env.MKL_NUM_THREADS || '2',
      },
    });
    if (sink) {
      child.stdout.on('data', (b) => { process.stdout.write(b); sink.write(b); });
      child.stderr.on('data', (b) => { process.stderr.write(b); sink.write(b); });
    }
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (sink) sink.end();
  if (code !== 0) throw new Error(path.basename(script) + ' exited ' + code);
}

const TRAINING_HELP = {};

TRAINING_HELP.slice = [
  'clipforge slice - cut a book master into training clips (slice_vtt.py)',
  '',
  '  --raw <master>   book audio. 48 kHz input is fine; CLIPS ARE ALWAYS WRITTEN AT 24 kHz.',
  '                   build_higgs_mix asserts sr==24000, and a 44.1/48 k clip set once failed',
  '                   to encode AFTER 40 GPU-minutes of gating (field notes 4n.34.4).',
  '  --vtt <vtt>      the aligned cue file whose text is authoritative',
  '  --build <dir>    build root. EVERY source pool must live under the SAME root, or the mix',
  '                   builder reads clip N from the wrong pool and the model speaks fluent',
  '                   gibberish (4n.11).',
  '  --rows <dir>     where per-tier rows json is written',
  '  --prefix <bk>    book prefix          --speaker <voice>',
  '',
  '  BAND (4n.39.5). Dimension the corpus from the length you will SERVE, not from a cap.',
  '  Runs carry ~12.8 chars per second of clip with full tails. For a 600-1000 band:',
  '      --run-median-s 59 --run-sigma 0.35 --long-min-s 22 --long-max-s 125',
  '  Then HISTOGRAM the result and adjust - a book slices in ~11 s. Deriving the numbers once',
  '  and committing is how a corpus ends up centred at p50 542, truncating where it is used.',
  '',
  '  TAILS  --tail-s 0.25 (the default) CUTS the post-chunk pause 0.25 s after the last word.',
  '                       Internal pauses stay verbatim; this is the END of the chunk only.',
  '                       RETIRED: --tail-s 4.0 (4n.53/54). The retained tail breaks the stop',
  '                       signal - mistborn v6 ran away on 58% of renders, deathstalker v6 29%;',
  '                       the same corpora re-sliced at 0.25 render 0-4%. Do not restore it.',
  '  END CUT              WHERE a clip ends is found in the AUDIO, not at the cue end. The last',
  '                       quiet run of at least 0.20 s starting before the cue end is the',
  '                       sentence-final pause, and the clip ends --tail-s into it, never later',
  '                       than 40 ms before the next onset. Measured 2026-09-18: the old 0.08 s',
  '                       minimum was short enough to match the stop closure INSIDE the last word',
  '                       (em-PIRE, od-DLY), and the no-run fallback cut AT the cue end, which the',
  '                       library aligner puts inside that word wherever the reader runs straight',
  '                       on - 1.9% of long rows ended mid-word while their text promised the whole',
  '                       sentence. Now: no pause before the cue end means take the FIRST one after',
  '                       it, and a clip with no pause on either side is DROPPED rather than cut',
  '                       through speech. Neither the gate nor the screen can see this class.',
  '  MICRO  --tiers lsm --micro-min-s 0.4 --micro-max-s 8.0 --micro-max-rows 20',
  '         --micro-weights 1,1,1.5,3,3.5',
  '                       one-word entries, titles, subheadings. The SHORT tier cannot supply',
  '                       these: it floors at 8 s and requires 4+ words. Keep micro near 5% of',
  '                       rows - at 22% it drags the median, and the median sets the floor.',
].join('\n');

TRAINING_HELP.gate = [
  'clipforge gate - score every training row against its own text (row_gate.py)',
  '',
  '  --tier <dir>     a MERGED tier directory (metadata_train.csv + wavs)',
  '  --min 0.80       row coverage floor     --sent-min 0.50  per-sentence floor',
  '  --workers 4      faster-whisper takes EVERY core per worker unless OMP_NUM_THREADS is set;',
  '                   this verb exports 2. Do not run six workers beside a serving stack.',
  '',
  '  THIS IS THE REAL ALIGNMENT TEST (4n.40.4b). A mis-aligned clip fails coverage by',
  '  construction, so read the DROP RATE against these measured baselines:',
  '      prose long ~0.9%     prose short ~0.6%     micro ~14%',
  '',
  '  WHAT IT CANNOT TEST: the gate never opens the audio - it is text against ASR, nothing',
  '  else. A clip whose BOUNDARIES are wrong (ends mid-word, starts inside speech) loses a',
  '  fraction of a percent of coverage and passes. 70 such rows sat in the deployed mistborn',
  '  corpus at median coverage 0.980 against the 0.80 floor and the gate dropped ONE of them',
  '  (measured 2026-09-18). Coverage is a CONTENT test; a boundary defect needs the waveform.',
  '  Micro is high by nature - one wrong ASR word on a one-word row is 100% of it. A PROSE tier',
  '  dropping much above ~2% is an ALIGNMENT problem, not a gate problem. Do not raise the',
  '  threshold to make it pass; re-align that book instead.',
  '  Proper nouns are free: the gate scores ordinary words only (4n.34.8).',
].join('\n');

TRAINING_HELP['cut-audit'] = [
  'clipforge cut-audit - check every clip cut against an INDEPENDENT pause map (cut_audit.py)',
  '',
  '  --master <flac>       the master the rows were sliced from (the same file slice --raw was given)',
  '  --rows <json>[,<json>] the slicer rows files (<pfx>_l_rows.json, <pfx>_s_rows.json)',
  '  --out <dir>           audit.json, flagged.csv, closer_look.wav (every flagged cut, 0.75 s either side,',
  '                        a soft tick AT the cut) - listen to closer_look.wav, that is the point',
  '  --build <dir>         the slicer build dir. REQUIRED for rows cut before 2026-09-23, which record only cue',
  '                        times: each cut is then recovered sample-exact from its un-bedded pool clip',
  '  --edit <expr>         auto-editor --edit, default audio:threshold=0.04 (its own default). Run a strict pass',
  '                        too (audio:threshold=0.003): the default calls quiet word tails silence',
  '  --near-ms 40          flag a cut closer than this to the word side of its pause',
  '  --short-ms 150        flag a cut whose pause is shorter than this (a stop closure, not a pause)',
  '',
  '  WHY. Every model of the week of 2026-09-15 had words clipped at the start or end of rows (Owen). The slicer',
  '  now finds both edges in the audio (4n.75, 4n.87); this is the second opinion from a different detector',
  '  (auto-editor), so a blind spot in ours shows up as disagreement. It needs no GPU and takes minutes.',
].join('\n');

TRAINING_HELP.bed = [
  'clipforge bed - put ownbed1 under every clip of a gated tier (bed_mix_tier.py)',
  '',
  '  --tier <dir>          a MERGED tier directory (wavs are rewritten IN PLACE; the',
  '                        _raw_src_ pools keep the originals)',
  '  --bed <wav>           default E:/training/beds/ownbed1/bed_raw_24k.wav - Owen own room tone,',
  '                        2 h at 24 kHz. The corpus own tone or ownbed1, NEVER another source',
  '                        (mm_roomtone was ear-rejected and crept back once; memory beds-own-source-only)',
  '  --target-dbfs -70     level by the bed MEDIAN 250 ms-window RMS, never global RMS (a',
  '                        non-uniform tone measured globally leaves floors near digital zero)',
  '  --no-compress         skip the interior pause compression (knee 1.5 s / ceiling 2.5 s) that',
  '                        the --nobed mix path applies; the default keeps the bed the ONLY change',
  '',
  '  WHEN. A bed is for audio that has been through RVC or a vocal separator (roformer / Adobe',
  '  bg-removal), whose noise floor has been scrubbed to nothing: the 2026-09-13 bed test on RVC',
  '  corpora removed loops and overruns and halved truncations (field notes 4n.79). It is NOT a',
  '  v3 rule in general - clean masters train bed-less (tr_v3, 0/620 runaway, 4f) - and it is not',
  '  the Orpheus SNAC-floor argument, which does not transfer.',
  '',
  '  ORDER. slice -> merge-tiers -> bed -> mix. No gate (Owen 2026-09-29): book-text already checks the text of each cue against its audio. (Was: gate BEFORE bedding: the gate is ASR',
  '  against text and the bed only lowers its coverage. Writes <tier>/bed_mix.json; a tier that',
  '  already has one is skipped by the campaign chains, so delete it to re-bed.',
].join('\n');

TRAINING_HELP['merge-tiers'] = [
  'clipforge merge-tiers - merge per-book tiers into one corpus (merge_corpora.py)',
  '',
  '  --build <dir>    build root (must hold every <bk>_<tier> and its _raw_src_ pool)',
  '  --rows <dir>     rows json directory',
  '  --out <name>     merged tier name, e.g. mb6_l',
  '  --books fe,woa,hoa   book prefixes      --tier l|s|m',
  '',
  '  Distinct from the clip-level "merge" verb, which assembles clips for an Adobe round-trip.',
  '  This is the corpus-level merge, and it keeps each row OWN pool: a per-side constant once',
  '  paired clip N with a different passage and the model spoke fluent gibberish (4n.11).',
].join('\n');

TRAINING_HELP['rvc-dataset'] = [
  'clipforge rvc-dataset - SELECT an RVC training corpus from aligned masters (slice_rvc.py)',
  '',
  'THIS IS NOT `slice`. Do not reach for it because both cut a book. `slice` builds a TTS corpus:',
  'every clip carries text, tiers are dimensioned from the length the model will SERVE, audio is',
  'forced to 24 kHz for the Higgs codec, and the whole book goes in. An RVC corpus wants the',
  'opposite of all four.',
  '',
  '  --raw <master[,master]>   book audio. NATIVE RATE IS KEPT. The 24 kHz rule is a Higgs',
  '                            constraint that does not transfer - RVC trains at 32k/40k/48k and',
  '                            resamples on load. A 24 kHz master (deathstalker) gets UPSAMPLED and',
  '                            this verb says so; prefer a 44.1/48 k master where one exists.',
  '  --vtt <vtt[,vtt]>         the aligned cue files, same order. Comma-separate a multi-book voice:',
  '                            drawing 45 minutes from three books is what stops the corpus being',
  '                            the first 45 minutes of book 1.',
  '  --out <dir>               clips land in <out>/dataset, beside the manifest and the report.',
  '                            Corpora live under E:\\training\\rvc_corpus\\<voice> (artifact rule).',
  '  --target-minutes 45       30-60 min of pure speech is the researched band; 15 is the usable',
  '                            floor; returns flatten past ~120 and above that this warns. RVC is a',
  '                            SMALL-DATA method - the job is picking the best 45 minutes, not',
  '                            emptying the book into it.',
  '  --dry-run                 report the selection - duration, clip count, every drop reason with',
  '                            its seconds, and the pitch/dynamics spread - and write NO audio.',
  '',
  '  NO CHARACTER VOICES. Owen 2026-09-10: "we should use very clearly narration only audio as the',
  '  base for an rvc model ... we really cant use character voices at all for rvc." At 45 minutes a',
  '  foreign timbre is a large share of the speaker embedding, which is why the leakage Owen accepts',
  '  in a 70 h Higgs train is not acceptable here. Two mechanisms, and they are not equal:',
  '    QUOTE MARKS are exact and free - any cue carrying a double quote is dropped by default (the',
  '      ds_nr1 doctrine, same as the `narration` verb: TEXT SELECTS, EMBEDDINGS VERIFY).',
  '    --exclude <json> is for what quotes cannot see: mistborn\'s chapter epigraphs are the Lord',
  '      Ruler\'s logbook, read in a character voice and NOT quoted. Build a candidate list with',
  '      --suggest-exclusions, read the text of each candidate, flip "drop" to false on the ones',
  '      that are really narration, and pass the reviewed file back with --exclude.',
  '  MEASURED RECALL, so you do not trust it further than it goes: on fe_ad2 the first-person-run',
  '  rule found 23 candidates covering 6.3 min, of which about 17 are real epigraphs against roughly',
  '  38 chapters. It finds candidates. It does not prove a passage is a character voice, and it',
  '  cannot find one with no textual signal. The file is the authority; the rules seed it.',
  '',
  '  IT SELECTS AND NOTHING ELSE. ultimate_rvc\'s own preprocessing already does the silence',
  '  truncation (slicer.py, max_sil_kept 500 ms), the 3.0 s / 0.3 s chunking, the peak normalization',
  '  (MAX_AMPLITUDE 0.9, ALPHA 0.75) and the 48 Hz high-pass (--filter-audio). Applying ours first',
  '  would fight it, so clips are byte-faithful excerpts at the source rate and source subtype.',
  '  The verb prints the exact preprocess-dataset command; it does not run it.',
  '',
  '  DEPENDENCIES. Needs soundfile + numpy + scipy. whisperx-env (the `slice` default) has numpy and',
  '  scipy but NOT soundfile, so this defaults to the clipforge-speakers env instead.',
].join('\n');

/**
 * rvc-dataset verb - select an RVC training corpus (pipeline/untreated/slice_rvc.py).
 *
 * Separate from runSlice on purpose. They share a repo and a VTT reader and nothing else: one
 * dimensions a TTS corpus from the served length and forces 24 kHz, the other picks 45 minutes of
 * clean narration at the master's own rate and hands it to a preprocessor that owns every audio
 * transform. Folding them into one verb would put slice's 24 kHz assert one flag away from an RVC
 * build - the exact class of silent wrong-corpus mistake 4n.11 records.
 *
 * Python comes from CLIPFORGE_SPEAKERS_PYTHON, not CLIPFORGE_TRAINING_PYTHON: the selector needs
 * soundfile, which whisperx-env does not have (checked 2026-09-10).
 */
async function runRvcDataset(args) {
  if (args.help) { console.log(TRAINING_HELP['rvc-dataset']); return; }
  for (const k of ['raw', 'vtt', 'out']) {
    if (!args[k]) throw new Error('rvc-dataset: --' + k + ' is required (see: clipforge rvc-dataset --help)');
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = machinePath(args.python, '--python', 'CLIPFORGE_SPEAKERS_PYTHON',
    'the clipforge-speakers python');
  if (!fs.existsSync(python)) {
    throw new Error(
      'rvc-dataset python not found: ' + python + '\n' +
      '  The selector needs soundfile + numpy + scipy. The clipforge-speakers env has all three;\n' +
      '  whisperx-env (what `slice` uses) has numpy and scipy but NOT soundfile.\n' +
      '  Override with --python <exe>.');
  }
  const pass = ['raw', 'vtt', 'out', 'prefix', 'target-minutes', 'min-clip-s', 'max-clip-s',
    'gap-s', 'min-start', 'max-end', 'exclude', 'exclude-cue-ids', 'suggest-exclusions',
    'strata', 'f0-bins', 'shortlist-mult', 'min-dyn-db', 'min-snr-db', 'max-peak-dbfs',
    'format', 'seed'];
  const argv = [];
  for (const k of pass) if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  for (const k of ['dry-run', 'keep-dialogue']) if (args[k]) argv.push('--' + k);
  if (args['keep-dialogue']) {
    console.log('[rvc-dataset] --keep-dialogue: quoted cues WILL be included. For RVC that means');
    console.log('[rvc-dataset] character voices inside a 45-minute speaker embedding. Have a reason.');
  }
  if (!args.exclude && !args['suggest-exclusions']) {
    console.log('[rvc-dataset] NOTE: no --exclude file. Quote marks still drop dialogue, but UNQUOTED');
    console.log('[rvc-dataset]       character voices (mistborn chapter epigraphs) will be selected.');
    console.log('[rvc-dataset]       Build a candidate list first: --suggest-exclusions <file.json>.');
  }
  await spawnTraining(python, path.join(cwd, 'slice_rvc.py'), argv, cwd, 'rvc-dataset');
}

// --- RVC voice-model training. Windows-side: ultimate-rvc lives in BookForge's rvc-env, not WSL.
const rvcModelsDir = () => path.join(appDataDir(), 'BookForge', 'runtime', 'rvc-models');
const rvcPython = () => path.join(appDataDir(), 'BookForge', 'components', 'rvc-env', 'python.exe');

TRAINING_HELP['rvc-train'] = [
  'clipforge rvc-train - train an RVC voice model from a dataset (ultimate-rvc)',
  '',
  '  --voice <name>        the model name. It becomes the directory under',
  '                        <models-dir>/rvc/voice_models and the .pth/.index basename, and it is',
  '                        what BookForge lists. Existing names are REUSED by ultimate-rvc, not',
  '                        errored on - version the name (mistborn_rvc_v1) rather than overwrite.',
  '  --dataset <dir>       a directory of clips, normally from `clipforge rvc-dataset`',
  '  --sample-rate         32000 | 40000 | 48000. Match the SOURCE, do not reach for the biggest:',
  '                        only mistborn has a true 48 kHz master; deathstalker, Owen Morgan and',
  '                        Third Reich are 24 kHz (a Higgs artefact) and train at 32000 rather than',
  '                        asking a vocoder to invent two octaves that were never recorded.',
  '  --epochs 300          --batch-size 8   --save-interval 25   --gpu-id 0',
  '  --f0-method rmvpe     rmvpe is the default and what Owen uses in the app. crepe needs',
  '                        --hop-length and is slower for no measured gain here.',
  '  --cpu-cores 4         ultimate-rvc defaults this to EVERY core (20 here) and each worker is a',
  '                        fresh process that imports torch, which maps the CUDA DLLs. Twenty of',
  '                        those exceeded the Windows commit limit outright: "The paging file is',
  '                        too small for this operation to complete. Error loading cufft64_11.dll",',
  '                        then BrokenProcessPool. 4 is fast enough for a 45-minute dataset and',
  '                        leaves room for a GPU job on the other side of the machine.',
  '  --stages a,b,c        default preprocess,extract,train. Re-run one stage after a crash without',
  '                        redoing the others - the model dir keeps each stage\'s output.',
  '  --models-dir <dir>    default %APPDATA%\\BookForge\\runtime\\rvc-models',
  '',
  'THE THREE STAGES, AND WHY EACH IS SEPARATE',
  '  preprocess-dataset  slices and normalises the dataset INTO the model. This is where RVC does',
  '                      its own silence truncation, 3.0 s / 0.3 s chunking, peak normalisation and',
  '                      48 Hz high-pass. `rvc-dataset` deliberately does none of that, so the two',
  '                      do not fight.',
  '  extract-features    pitch (rmvpe) + content embeddings (contentvec). GPU, minutes.',
  '  run-training        the actual train. --detect-overtraining is ON with a 50-epoch threshold,',
  '                      because a 45-minute dataset overfits long before 500 epochs and an',
  '                      unattended overnight run has nobody watching the loss.',
  '',
  'WHY THIS VERB EXISTS AT ALL: BookForge\'s ultimate-rvc fork never registers the training app, so',
  '`python -m ultimate_rvc.cli.main train ...` answers "No such command \'train\'". The fix is a',
  'four-line entry point in the repo (pipeline/rvc/urvc_train.py) that attaches the app and forwards',
  'argv - nothing under site-packages is patched, so an upgrade cannot silently undo it.',
  '',
  'ENV. URVC_MODELS_DIR is set for you, and it matters: ultimate_rvc otherwise derives every path',
  'from the CURRENT WORKING DIRECTORY and will write models/ into whatever repo you happened to be',
  'standing in. URVC_SKIP_INIT=1 is set too, or importing it downloads audio-separator weights.',
].join('\n');

TRAINING_HELP['rvc-deploy'] = [
  'clipforge rvc-deploy - put an INSTALLED RVC voice on the Mac and HuggingFace (deploy_rvc_voice.py)',
  '',
  '  --voice <name>        the trained model name (must already be under voice_models/<name>/;',
  '                        rvc-train installs it there, or run install_rvc_voice.py by hand)',
  '  --mac                 rsync to the Mac + sha256 verify (needs the go from Owen for the Mac)',
  '  --hf                  build rvc/<name>.tar.gz, upload to owenmorgan/owen-morgan-bookforge,',
  '                        add the rvc-voice-assets.json entry, HEAD the URL. Needs --id and --label.',
  '                        HuggingFace is PUBLIC and needs an explicit green light from Owen per batch.',
  '  --id <catalog id>     e.g. rvc-voice-owen-morgan-v1. Refused if it already exists.',
  '  --label "..."         what the dropdown shows',
  '  --matches "..."       which narrator this voice is FOR (catalog hint)',
  '  --dry-run             check the install and print what each leg would do',
  '',
  'Both legs are opt-in because both are outward-facing. The bookforge commit is yours afterwards;',
  'the tool prints the command. Voices go to HF, never GitHub releases (Owen 2026-09-11) - only',
  'the base models come from a release.',
].join('\n');

async function runRvcDeploy(args) {
  if (args.help) { console.log(TRAINING_HELP['rvc-deploy']); return; }
  if (!args.voice) throw new Error('rvc-deploy: --voice is required (see: clipforge rvc-deploy --help)');
  const root = resolveTrainingRoot(args);
  const script = path.join(root, 'pipeline', 'rvc', 'deploy_rvc_voice.py');
  if (!fs.existsSync(script)) throw new Error('rvc-deploy: missing entry point ' + script);
  const python = args.python ? path.resolve(args.python) : rvcPython();
  const argv = [script, String(args.voice), '--models-dir', rvcModelsDir()];
  for (const k of ['id', 'label', 'matches', 'stage-dir']) if (args[k]) argv.push('--' + k, String(args[k]));
  for (const k of ['mac', 'hf', 'dry-run']) if (args[k]) argv.push('--' + k);
  const code = await new Promise((resolve, reject) => {
    const child = spawn(python, argv, { cwd: root, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (code !== 0) throw new Error('rvc-deploy exited ' + code);
}
async function runRvcTrain(args) {
  if (args.help) { console.log(TRAINING_HELP['rvc-train']); return; }
  for (const k of ['voice', 'dataset']) {
    if (!args[k]) throw new Error('rvc-train: --' + k + ' is required (see: clipforge rvc-train --help)');
  }
  const dataset = path.resolve(args.dataset);
  if (!fs.existsSync(dataset)) throw new Error('rvc-train: dataset not found: ' + dataset);
  const nClips = fs.readdirSync(dataset).filter((f) => /\.(wav|flac|mp3)$/i.test(f)).length;
  if (!nClips) throw new Error('rvc-train: no audio files in ' + dataset);

  const root = resolveTrainingRoot(args);
  const script = path.join(root, 'pipeline', 'rvc', 'urvc_train.py');
  if (!fs.existsSync(script)) throw new Error('rvc-train: missing entry point ' + script);
  const python = args.python ? path.resolve(args.python) : rvcPython();
  if (!fs.existsSync(python)) {
    throw new Error(
      'rvc-train python not found: ' + python + '\n' +
      '  Needs ultimate_rvc PLUS matplotlib and tensorboard (the training extras, which the\n' +
      '  inference path does not import). BookForge\'s rvc-env has them. Override with --python.');
  }
  const modelsDir = path.resolve(args['models-dir'] || rvcModelsDir());
  const sr = String(args['sample-rate'] || 40000);
  if (!['32000', '40000', '48000'].includes(sr)) {
    throw new Error('rvc-train: --sample-rate must be 32000, 40000 or 48000 (got ' + sr + ')');
  }
  const voice = String(args.voice);
  const stages = String(args.stages || 'preprocess,extract,train').split(',').map((s) => s.trim());

  const env = { ...process.env, URVC_MODELS_DIR: modelsDir, URVC_SKIP_INIT: '1', PYTHONIOENCODING: 'utf-8' };
  const run = async (label, argv) => {
    console.log('[rvc-train] ' + label + ': ' + argv.join(' '));
    const code = await new Promise((resolve, reject) => {
      const child = spawn(python, [script, ...argv], { cwd: root, stdio: 'inherit', env });
      child.on('error', reject);
      child.on('close', resolve);
    });
    if (code !== 0) throw new Error('rvc-train ' + label + ' exited ' + code);
  };

  console.log('[rvc-train] voice ' + voice + '  ' + nClips + ' clips  ' + sr + ' Hz  -> ' + modelsDir);
  if (stages.includes('preprocess')) {
    await run('preprocess-dataset', ['preprocess-dataset', voice, dataset,
      '--sample-rate', sr,
      '--split-method', String(args['split-method'] || 'Automatic'),
      '--cpu-cores', String(args['cpu-cores'] || 4),
      '--filter-audio', '--no-clean-audio']);
  }
  if (stages.includes('extract')) {
    const argv = ['extract-features', voice,
      '--f0-method', String(args['f0-method'] || 'rmvpe'),
      '--embedder-model', String(args['embedder-model'] || 'contentvec'),
      '--include-mutes', String(args['include-mutes'] !== undefined ? args['include-mutes'] : 2),
      '--cpu-cores', String(args['cpu-cores'] || 4)];
    if (args['gpu-id'] !== undefined) argv.push('--gpu-id', String(args['gpu-id']));
    await run('extract-features', argv);
  }
  if (stages.includes('train')) {
    const argv = ['run-training', voice,
      '--num-epochs', String(args.epochs || 300),
      '--batch-size', String(args['batch-size'] || 8),
      '--save-interval', String(args['save-interval'] || 25),
      '--vocoder', String(args.vocoder || 'HiFi-GAN'),
      '--index-algorithm', String(args['index-algorithm'] || 'Auto'),
      '--pretrained-type', String(args['pretrained-type'] || 'Default')];
    // A non-HiFi-GAN vocoder (RefineGAN, MRF HiFi-GAN) cannot use the stock pretrains - the
    // fork raises IncompatibleVocoderError - so it needs --pretrained-type Custom plus the name
    // of a directory under <models>/rvc/pretraineds/custom/ whose name ENDS in the rate
    // (refinegan_32k): the fork reads the rate from the last three characters.
    if (args['custom-pretrained']) argv.push('--custom-pretrained', String(args['custom-pretrained']));
    if (args['no-overtraining-detect']) argv.push('--no-detect-overtraining');
    else argv.push('--detect-overtraining', '--overtraining-threshold',
      String(args['overtraining-threshold'] || 50));
    if (args['gpu-id'] !== undefined) argv.push('--gpu-id', String(args['gpu-id']));
    if (args['preload-dataset']) argv.push('--preload-dataset');
    await run('run-training', argv);
  }
  // INSTALL WHAT WAS TRAINED. ultimate_rvc finishes by writing <name>_best.pth and
  // <name>.index into its TRAINING directory and stops; BookForge lists voices from
  // voice_models/<name>/, so a model that trained perfectly is invisible to the app until it
  // is copied across. Nothing errors - the voice is simply missing from the dropdown.
  const outDir = path.join(modelsDir, 'rvc', 'voice_models', voice);
  if (stages.includes('train') && !fs.existsSync(outDir)) {
    const inst = path.join(root, 'pipeline', 'rvc', 'install_rvc_voice.py');
    if (fs.existsSync(inst)) {
      const argv = [inst, voice, '--models-dir', modelsDir];
      if (args.label) argv.push('--label', String(args.label));
      if (args.matches) argv.push('--matches', String(args.matches));
      // Never fatal: the weights exist either way, and failing the verb here would mark a
      // successful train as FAILED in the chain's markers.
      const code = await new Promise((resolve) => {
        const child = spawn(python, argv, { cwd: root, stdio: 'inherit', env });
        child.on('error', () => resolve(-1));
        child.on('close', resolve);
      });
      if (code !== 0) {
        console.log('[rvc-train] install step exited ' + code + ' - the trained weights are still in');
        console.log('[rvc-train] ' + path.join(modelsDir, 'rvc', 'training', voice) + ' and can be installed by hand.');
      }
    }
  }
  if (fs.existsSync(outDir)) {
    console.log('[rvc-train] ' + voice + ' -> ' + outDir);
    for (const f of fs.readdirSync(outDir)) console.log('            ' + f);
  } else {
    console.log('[rvc-train] NOTE: nothing in voice_models/' + voice + '. The trained weights, if any,');
    console.log('[rvc-train]       are under ' + path.join(modelsDir, 'rvc', 'training', voice) + '.');
  }
}

TRAINING_HELP.pauses = [
  'clipforge pauses - what a corpus TEACHES about pausing, and what a model renders (corpus_pauses.py)',
  '',
  'THE FINDING THIS VERB EXISTS TO CARRY (field notes 4n.63). A Higgs fine-tune does not copy its',
  'corpus pause length, it STRETCHES it, and the stretch is multiplicative - so a corpus that pauses',
  'a little longer renders a LOT more long pauses. Measured on identical prompts, seeds and sampling:',
  '',
  '      corpus median interior pause     0.50 owen    0.60 deathstalker    0.78 mistborn',
  '      rendered pauses >= 2 s / 10k     0.0          6.0                  13.8',
  '',
  '  Mistborn is not defective. It is the pausiest of the three and the model magnifies that into',
  '  ~2 h of silence in an 18 h book. Owen Morgan is clean because its WHAA master was pause-mapped',
  '  onto GP before slicing. The lever is the corpus MEDIAN, not the tail: deathstalker has a HIGHER',
  '  fraction of 2 s pauses at a period than mistborn and still renders half as many.',
  '',
  'MEASURE THE CLIPS, NOT THE SOURCE. Masters concatenate their spans gaplessly and clips are cut',
  'from those, so upload parts and raw rips carry silence the corpus never sees. Auditing parts 16-18',
  'of mistborn produced a confident wrong answer for exactly that reason (4n.61.4).',
  '',
  'TWO SIDES OF THE SAME QUESTION - give one:',
  '  --tier <dir>          a corpus tier (metadata_train.csv + wavs/): what the model is TAUGHT',
  '  --run <dir>           a ladder run dir (renders.json): what the model EMITS',
  '',
  '  --rows <json>         rows json for the tier. Needed for the punctuation table (it carries',
  '                        src_start/src_end, which is what places a clip on the master timeline)',
  '                        and for the per-10k-chars column.',
  '  --vtt bk=path,...     the book VTTs, keyed by the prefix in the clip filenames. This turns on',
  '                        PAUSE CONDITIONED ON THE TEXT CUE - the pause distribution at a period, at',
  '                        a closing quote, at a comma. A tight spread means the pause is learnable.',
  '  --limit 250           audit a sample spread evenly over the tier; a few hundred clips settles',
  '                        every number here to within a few percent and takes about a minute.',
  '  --out <json>          write the report. It carries the FULL percentile ladder, which is what',
  '                        `normalize-pauses --target-report` quantile-maps onto.',
  '',
  '  Compare per 10k CHARS, not per hour: a slower voice earns more pauses per hour for free.',
].join('\n');

TRAINING_HELP['pause-match'] = [
  'clipforge pause-match - does the model pause like the reader, and what should assembly inject?',
  '(pause_match.py)',
  '',
  'Owen 2026-09-10: "calculate the pause map on some sample of the original corpus so we know what the',
  'reader pauses look like, then calculate the pause map on some of our renders, and see if pausing',
  'matches the original reader." It needs NO extra rendering - the ladder already made clean renders.',
  '',
  '  --tier <dir>  --rows <json>  --vtt bk=path,...   the corpus side (the reader)',
  '  --run <dir>                                      a ladder run dir (the model)',
  '  --limit 250   sample size per side      --out <json>   the verdict, for deploy',
  '  --sentence-max-s 2.0   pauses longer than this are paragraph/scene breaks, not sentence',
  '                         boundaries, and are excluded. Same >2 s cut the Orpheus catalog uses.',
  '',
  'THREE QUANTITIES THAT ARE CONSTANTLY CONFUSED:',
  '  reader gap     what the NARRATOR leaves between sentences, from the training clips.',
  '  internal gap   what the MODEL leaves between sentences INSIDE one render - its own rhythm, and',
  '                 per orpheus-models.json "the thing a chunk join should imitate".',
  '  self tail      the silence a render ENDS with. An inject stacks ON TOP of this, so a join is',
  '                 (self_tail + inject). Confusing self tail with internal gap is recorded in that',
  '                 same catalog as exactly how thirdreich ended up 0.24 s long on every join.',
  '',
  'ONE SILENCE DEFINITION FOR BOTH SIDES (pause_lib.py): -40 dB relative to each clip own peak, 20 ms',
  'hop. RELATIVE, not absolute, and that matters - RVC output runs ~7.7 dB hotter than its source and',
  'a fine-tune renders louder than its corpus, so an absolute floor would report a level difference as',
  'a pause difference. The Orpheus-era measure_sentence_gaps.py uses -55 dBFS absolute; do not mix the',
  'two tools numbers.',
  '',
  'THE TAIL IS MEASURED WITH NO MINIMUM LENGTH. The 0.30 s floor that filters interior pauses must not',
  'apply to tails: a 0.12 s tail is still what an inject stacks onto. Applying it threw away 197 of 200',
  'renders on the first run here and left a median computed from three clips.',
  '',
  'IT REPORTS THREE CANDIDATE INJECTS AND PICKS NONE - the choice is an ear call:',
  '    A  match the reader             inject = reader_gap - self_tail',
  '    B  0.75x the model rhythm       the thirdreich-era calibration; can land BELOW the floor',
  '    C  match the model rhythm       inject = internal_gap - self_tail; equals the minChunkGap floor',
  'A NEGATIVE INJECT IS A REAL ANSWER - the tail already exceeds the target, so inject 0.0 and fix the',
  'corpus tail (--tail-s) instead. Assembly cannot subtract silence.',
  '',
  'NOT YET WIRED INTO THE HIGGS APP. A voice cap, band and pace are in its crucible-voice.toml (GET /v1/voices),',
  'and BookForge keeps no gap, tail or pace fields for it, and neither chapter-closer.ts nor normalize_gaps.py is reachable from a',
  'Higgs render - both are Orpheus-only, as is maxCharsPerSec (ORPHEUS_MAX_CHARS_PER_SEC). So this verb',
  'produces the numbers and deploy can record them, but nothing applies them until those fields and the',
  'assembly hook exist on the Higgs side.',
].join('\n');

async function runPauseMatch(args) {
  if (args.help) { console.log(TRAINING_HELP['pause-match']); return; }
  for (const k of ['tier', 'rows', 'vtt', 'run']) {
    if (!args[k]) throw new Error('pause-match: --' + k + ' is required (see: clipforge pause-match --help)');
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolvePausePython(args, 'pause-match');
  const argv = [];
  for (const k of ['tier', 'rows', 'vtt', 'run', 'label', 'limit', 'sentence-max-s', 'out']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  await spawnTraining(python, path.join(cwd, 'pause_match.py'), argv, cwd, 'pause-match');
}

TRAINING_HELP['normalize-pauses'] = [
  'clipforge normalize-pauses - shorten the pauses in a book master, and move its VTT with it',
  '(normalize_pauses.py)',
  '',
  '  --raw <master>        book audio. Rate and subtype are preserved (no 24 kHz rule here - this',
  '                        runs BEFORE slice, on the master, and slice does its own conversion).',
  '  --vtt <vtt>           its cue file. REWRITTEN. Not optional, not separable - see below.',
  '  --out-raw / --out-vtt where the new pair goes (both required with --apply)',
  '  --target-report <json>  a `clipforge pauses --out` report; its percentile ladder becomes the',
  '                        target and every pause is quantile-mapped onto it. This is what was done',
  '                        to Owen Morgan WHAA master, and Owen Morgan renders ZERO pauses over 2 s.',
  '  --knee <s> --cap <s>  the alternative when there is no reference voice: pauses at or below the',
  '                        knee are untouched, everything above is compressed so the longest lands on',
  '                        the cap. Simpler, but it flattens the top of the distribution.',
  '  --plan <json>         write the per-pause plan (which pause, how long, how much comes out)',
  '  --apply               actually write. Without it this is a dry run that prints the before/after',
  '                        distribution and the bucket counts, which is how you choose the target.',
  '',
  'THE VTT MOVES WITH THE AUDIO, ALWAYS. Trimming audio and leaving cue times alone is what produced',
  'the 17.48 s accumulated drift in the WHAA investigation: every cue after the first cut is wrong by',
  'the running total, so the slicer then cuts clips whose text does not match their audio and the',
  'model learns a lie. This verb refuses --apply without --out-vtt for that reason.',
  '',
  'IT ONLY SHORTENS, AND ONLY BETWEEN CUES. Cuts are taken from the MIDDLE of a detected silence run',
  'that sits between two cues, so speech is never approached. --max-remove-frac (default 10%) refuses',
  'a plan that would take more than that out of the master: a plan that large means the detector or',
  'the target is wrong, and is not something to widen the gate for.',
  '',
  'ORDER: pauses (measure) -> normalize-pauses (dry run, choose a target) -> --apply -> slice from the',
  'NEW master and NEW vtt -> pauses again on the resulting tier to confirm it landed.',
].join('\n');

/**
 * pauses / normalize-pauses - the pause pair. Measuring and fixing are deliberately two verbs: the
 * measurement is read-only and safe to run on anything, the fix rewrites a master and its cue file
 * TOGETHER and defaults to a dry run. Same python as rvc-dataset (needs soundfile + numpy).
 */
function resolvePausePython(args, verb) {
  const python = machinePath(args.python, '--python', 'CLIPFORGE_SPEAKERS_PYTHON',
    'the clipforge-speakers python');
  if (!fs.existsSync(python)) {
    throw new Error(
      verb + ' python not found: ' + python + '\n' +
      '  Needs soundfile + numpy. The clipforge-speakers env has both; whisperx-env has numpy but\n' +
      '  NOT soundfile. Override with --python <exe>.');
  }
  return python;
}

async function runPauses(args) {
  if (args.help) { console.log(TRAINING_HELP.pauses); return; }
  if (!args.tier === !args.run) {
    throw new Error('pauses: give exactly one of --tier (a corpus tier) or --run (a ladder run dir)\n' +
      '  (see: clipforge pauses --help)');
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolvePausePython(args, 'pauses');
  const argv = [];
  for (const k of ['tier', 'run', 'rows', 'vtt', 'label', 'limit', 'db', 'hop', 'min-pause', 'out']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  if (args.tier && !args.rows) {
    console.log('[pauses] NOTE: no --rows, so there is no per-10k-chars column and no punctuation');
    console.log('[pauses]       table. Rates per HOUR alone cannot be compared across voices - a');
    console.log('[pauses]       slower narrator earns more pauses per hour for free.');
  }
  await spawnTraining(python, path.join(cwd, 'corpus_pauses.py'), argv, cwd, 'pauses');
}

async function runNormalizePauses(args) {
  if (args.help) { console.log(TRAINING_HELP['normalize-pauses']); return; }
  for (const k of ['raw', 'vtt']) {
    if (!args[k]) throw new Error('normalize-pauses: --' + k + ' is required (see: clipforge normalize-pauses --help)');
  }
  if (args.apply && !(args['out-raw'] && args['out-vtt'])) {
    throw new Error('normalize-pauses --apply needs BOTH --out-raw and --out-vtt.\n' +
      '  The cue file must be rewritten with the same cuts or every cue after the first one is\n' +
      '  wrong by the running total (the 17.48 s WHAA drift). Refusing to trim audio alone.');
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolvePausePython(args, 'normalize-pauses');
  const argv = [];
  for (const k of ['raw', 'vtt', 'out-raw', 'out-vtt', 'plan', 'target-report', 'knee', 'cap',
    'db', 'hop', 'min-pause', 'min-out', 'max-remove-frac']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  for (const k of ['allow-extend', 'apply']) if (args[k]) argv.push('--' + k);
  if (!args.apply) console.log('[normalize-pauses] DRY RUN - nothing written. Add --apply when the target looks right.');
  await spawnTraining(python, path.join(cwd, 'normalize_pauses.py'), argv, cwd, 'normalize-pauses');
}

async function runSlice(args) {
  if (args.help) {
    console.log(TRAINING_HELP.slice);
    // The FLAGS and their defaults are the WORKER'S to state, never a second copy here. This help and
    // slice_vtt.py drifted once already: --tail-s 4.0 stayed recommended in this file after 4n.53 retired
    // it, and the end-cut rule below changed on 2026-09-18 while this text still described the old one.
    // ClipForge owns the WHY; the argparse owns the WHAT, and a help that cannot disagree with the code
    // is the only kind worth reading.
    console.log('\n  FLAGS AND DEFAULTS, from the worker that implements them (slice_vtt.py --help):\n');
    try {
      const root = resolveTrainingRoot(args);
      const cwd = path.join(root, 'pipeline', 'untreated');
      await spawnTraining(resolveTrainingPython(args, 'slice'), path.join(cwd, 'slice_vtt.py'), ['--help'], cwd, 'slice');
    } catch (err) {
      console.log('  (the worker could not be run for its flag list: ' + err.message + ')');
    }
    return;
  }
  for (const k of ['raw', 'vtt', 'build', 'rows', 'prefix', 'speaker']) {
    if (!args[k]) throw new Error('slice: --' + k + ' is required (see: clipforge slice --help)');
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolveTrainingPython(args, 'slice');
  const pass = ['raw', 'vtt', 'build', 'rows', 'prefix', 'speaker', 'min-start', 'max-end',
    'run-median-s', 'run-sigma', 'long-min-s', 'long-max-s', 'long-max-chars', 'gap-s', 'tail-s', 'tiers',
    'micro-min-s', 'micro-max-s', 'micro-min-words', 'micro-max-words', 'micro-max-rows',
    'micro-weights', 'max-hours', 'exclude-cue-ids',
    // Drama 3 (finetuning FT-15): LO,HI - each long run's text length drawn uniformly, so clips match render
    // length (Owen 2026-12-11: "training clip length should match render length"). Dropped here until 2026-12-12.
    'run-chars-uniform',
    // Missing until 2026-09-23: every clipforge slice since 09-12 logged "0 excluded by --exclude-text-regex" while
    // its caller passed the heading regex - the flag was dropped here, so chapter headings and front/back matter
    // went into every corpus cut through this verb.
    'exclude-text-regex'];
  const argv = [];
  for (const k of pass) if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  if (args['interp-interior']) argv.push('--interp-interior');
  if (args['tail-s'] !== undefined && Number(args['tail-s']) > 0.25) {
    console.log('[slice] WARNING: --tail-s ' + args['tail-s'] + ' retains the post-chunk pause. That is the RETIRED');
    console.log('[slice]          setting: it breaks the stop signal (field notes 4n.53/54, mistborn v6 58% runaway).');
    console.log('[slice]          Training corpora use 0.25. Continuing because you asked, but the ladder will say so.');
  }
  await spawnTraining(python, path.join(cwd, 'slice_vtt.py'), argv, cwd, 'slice');
}

async function runGate(args) {
  if (args.help) { console.log(TRAINING_HELP.gate); return; }
  if (!args.tier) throw new Error('gate: --tier <merged tier dir> is required (see: clipforge gate --help)');
  const tier = path.resolve(args.tier);
  if (!fs.existsSync(path.join(tier, 'metadata_train.csv'))) {
    throw new Error('gate: not a corpus tier (no metadata_train.csv): ' + tier);
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolveTrainingPython(args, 'gate');
  const argv = [tier,
    '--min', String(args.min || 0.8),
    '--sent-min', String(args['sent-min'] || 0.5),
    '--device', String(args.device || 'cpu'),
    '--workers', String(args.workers || 4)];
  await spawnTraining(python, path.join(cwd, 'row_gate.py'), argv, cwd, 'gate');
  const gateJson = path.join(tier, 'row_gate.json');
  if (!fs.existsSync(gateJson)) {
    throw new Error('gate: ' + path.basename(tier) + ' produced no row_gate.json - it did NOT pass');
  }
  console.log('[gate] ' + path.basename(tier) + ' -> ' + gateJson);
  console.log('[gate] Drop rate: prose ~0.9-2% healthy, micro ~14% normal. A prose tier far above');
  console.log('[gate] 2% is an ALIGNMENT problem, not a gate problem (field notes 4n.40.4b).');
}

async function runCutAudit(args) {
  if (args.help) { console.log(TRAINING_HELP['cut-audit']); return; }
  for (const k of ['master', 'rows', 'out']) {
    if (!args[k]) throw new Error('cut-audit: --' + k + ' is required (see: clipforge cut-audit --help)');
  }
  if (!fs.existsSync(path.resolve(String(args.master)))) throw new Error('cut-audit: no master: ' + args.master);
  for (const r of String(args.rows).split(',')) {
    if (!fs.existsSync(path.resolve(r))) throw new Error('cut-audit: no rows file: ' + r);
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolveTrainingPython(args, 'cut-audit');
  const out = path.resolve(String(args.out));
  const argv = ['--master', String(args.master), '--rows', String(args.rows), '--out', out];
  for (const k of ['build', 'edit', 'near-ms', 'short-ms', 'auto-editor']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  await spawnTraining(python, path.join(cwd, 'cut_audit.py'), argv, cwd, 'cut-audit');
  const audit = path.join(out, 'audit.json');
  if (!fs.existsSync(audit)) throw new Error('cut-audit: produced no audit.json - the audit did NOT run');
  const a = JSON.parse(fs.readFileSync(audit, 'utf8'));
  console.log('[cut-audit] ' + a.stats.cuts + ' cuts: ' + a.stats.NOT_IN_SILENCE + ' not in a pause, ' +
    a.stats.NEAR_WORD + ' near a word, ' + a.stats.SHORT_PAUSE + ' in a short pause' +
    (a.unmatched && a.unmatched.length ? ', ' + a.unmatched.length + ' clips UNMATCHED (not audited)' : ''));
  if (a.flags.length) console.log('[cut-audit] listen: ' + path.join(out, 'closer_look.wav') + '  (list: flagged.csv)');
}

async function runBed(args) {
  if (args.help) { console.log(TRAINING_HELP.bed); return; }
  if (!args.tier) throw new Error('bed: --tier <merged tier dir> is required (see: clipforge bed --help)');
  const tier = path.resolve(args.tier);
  if (!fs.existsSync(path.join(tier, 'metadata_train.csv'))) {
    throw new Error('bed: not a corpus tier (no metadata_train.csv): ' + tier);
  }
  // No gate requirement (Owen 2026-09-29: "Drop the gate as part of the process. We already have that worked out and don't
  // need it"). book-text already checks every cue's text against its own audio (Qwen long pass, re-hear, Whisper second
  // opinion, misplaced-cue drop), so a second ASR pass over the sliced clips is redundant. Order: slice -> merge -> bed -> mix.
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolveTrainingPython(args, 'bed');
  const argv = ['--tier', tier];
  if (args.bed) argv.push('--bed', String(args.bed));
  if (args['target-dbfs'] !== undefined) argv.push('--target-dbfs', String(args['target-dbfs']));
  if (args['no-compress']) argv.push('--no-compress');
  await spawnTraining(python, path.join(cwd, 'bed_mix_tier.py'), argv, cwd, 'bed');
  const manifest = path.join(tier, 'bed_mix.json');
  if (!fs.existsSync(manifest)) {
    throw new Error('bed: ' + path.basename(tier) + ' produced no bed_mix.json - the bed was NOT applied');
  }
  console.log('[bed] ' + path.basename(tier) + ' -> ' + manifest);
  console.log('[bed] The wavs were rewritten in place; the _raw_src_ pools still hold the un-bedded clips.');
}

async function runMergeTiers(args) {
  if (args.help) { console.log(TRAINING_HELP['merge-tiers']); return; }
  for (const k of ['build', 'rows', 'out', 'books', 'tier']) {
    if (!args[k]) throw new Error('merge-tiers: --' + k + ' is required (see: clipforge merge-tiers --help)');
  }
  const root = resolveTrainingRoot(args);
  const cwd = path.join(root, 'pipeline', 'untreated');
  const python = resolveTrainingPython(args, 'merge-tiers');
  const build = path.resolve(args.build);
  const rowsDir = path.resolve(args.rows);
  const tier = String(args.tier);
  const books = String(args.books).split(',').map((b) => b.trim()).filter(Boolean);
  // merge_corpora.py splits each pair on the first ':' NOT followed by '/', so a Windows drive
  // letter (E:\...) must be given with forward slashes or the split lands on the drive colon
  // (the old merge_mb7.sh used cygpath -m for exactly this reason).
  const fwd = (p) => p.split(String.fromCharCode(92)).join('/');
  const pairs = books.map((b) => fwd(path.join(build, b + '_' + tier)) + ':' + fwd(path.join(rowsDir, b + '_' + tier + '_rows.json')));
  const argv = [path.join(build, String(args.out)), path.join(rowsDir, String(args.out) + '_rows.json'), ...pairs];
  await spawnTraining(python, path.join(cwd, 'merge_corpora.py'), argv, cwd, 'merge-tiers');
}


// --- Campaign scripts (mix, train) live outside the repo, under E:\training\_campaigns.
// Named, never guessed: --campaign-root | CLIPFORGE_CAMPAIGN_ROOT | the default.
const CAMPAIGN_ROOT_DEFAULT = IS_LINUX
  ? '/mnt/e/training/_campaigns/2026-09-01-cod-full-rebuild/higgs'
  : 'E:/training/_campaigns/2026-09-01-cod-full-rebuild/higgs';

// Campaign dirs are named BY DATE now - Owen 2026-09-10: "we dont use night3/night4/etc anymore.
// we go by date. this project will be going for months." A sequence counter stops meaning anything
// once work spans months, and it restarts per campaign. New work goes in
// E:/training/_campaigns/YYYY-MM-DD-<slug>/.
//
// The stage scripts (ladder_chain.sh, pick_two.py, promote_voice.py, rebuild_train_log.py) still
// live under the legacy stage folder of the 2026-09-01 campaign. They are NOT moved while a chain
// is live - bash reads a script incrementally, so renaming a directory under a running job kills it
// mid-flight. This constant is the single place that changes when they do move.
const CAMPAIGN_STAGE_DIR = process.env.CLIPFORGE_CAMPAIGN_STAGE || 'night4';
function stageDir(camp) { return path.join(camp, CAMPAIGN_STAGE_DIR); }

function resolveCampaignRoot(args) {
  const root = args['campaign-root'] || process.env.CLIPFORGE_CAMPAIGN_ROOT || CAMPAIGN_ROOT_DEFAULT;
  const abs = path.resolve(root);
  if (!fs.existsSync(path.join(abs, 'night2', 'build_higgs_mix.py'))) {
    throw new Error(
      'campaign root not found (no night2/build_higgs_mix.py under it): ' + abs + '\n' +
      '  Name it with --campaign-root <dir> or CLIPFORGE_CAMPAIGN_ROOT.');
  }
  return abs;
}

/**
 * The GPU verbs run INSIDE WSL. Called from Windows node, path.resolve() rewrites a POSIX
 * path into a Git-Bash path and the spawn ENOENTs - measured 2026-09-09 on mix. Refuse BY
 * NAME with the command to run, rather than hand the guest a path it cannot open (the same
 * choice BookForge made for the qwen aligner door).
 */
function requireGuestSide(verb) {
  if (IS_LINUX) return;
  console.log([
    verb + ': this is a WSL GPU job and must run inside the guest.',
    '  From Windows, path.resolve() rewrites /mnt/e/... into a Git-Bash path and the spawn fails.',
    '  Run it there instead:',
    '    wsl -e node /mnt/c/Users/<user>/Projects/bookforge/cli/clipforge-process.js ' + verb + ' ...',
    '  (slice, gate, merge-tiers and bed are Windows-side and work from here.)',
  ].join('\n'));
  throw new Error(verb + ': refusing to run a guest-side job from Windows');
}

function refuseNonHiggs(args, verb) {
  const engine = String(args.engine || 'higgs').toLowerCase();
  if (engine !== 'higgs') {
    throw new Error(
      verb + ': --engine ' + engine + ' is not wired here yet. Only higgs is.\n' +
      '  Orpheus has its own trainer and mix; running the Higgs one against an Orpheus corpus\n' +
      '  would silently produce a corpus for the wrong model. Refusing rather than guessing.');
  }
}

TRAINING_HELP.mix = [
  'clipforge mix - encode a gated corpus into a training set (night2/build_higgs_mix.py)',
  '',
  '  --out <dir>      the data directory to write   --build-root <dir>  where the tiers live',
  '  --long <tier> --short <tier> [--heading <tier>]',
  '  --rows-l / --rows-s / --rows-h <json>',
  '  --no-pause-cap (always, for now)   [--short-rows-frac --short-prefer-min --short-max --max-hours]',
  '',
  '  NO BED. --nobed is passed always. The -70 dB bed is an Orpheus/SNAC EOS fix that does NOT',
  '  transfer to v3: coverage 90.9 vs 90.7, early stops 14 vs 13, runaways 0 vs 0 (field notes 4f).',
  '',
  '  TWO FLAGS SUPPRESS SHORT ROWS, NOT ONE. --short-rows-frac 0.0 leaves --short-frac at its',
  '  0.25-of-DURATION default, which is ~59% of ROWS. A "band only" corpus built with just the',
  '  first flag had 38.5% of rows in band against the base model own 34.3% - the experiment would',
  '  have compared a model to itself (4n.37.16). Pass BOTH zeros for a deliberate long-only build.',
  '',
  '  CURRENT RECIPE (field notes 3.6): --no-pause-cap, rows up to 1000 chars. Pass it: the worker',
  '  caps interior pauses at 1.5/2.5 s unless told not to, and the cap cost Third Reich its prosody.',
  '',
  '  --served-cap-chars / --served-cap-strict: DEPRECATED (Owen 2026-10-12, "Rule 2 is deprecated").',
  '  The p75 check stopped the mb v18 mix for nothing; the served cap comes from the ladder. Do not pass them.',
].join('\n');

async function runMix(args) {
  if (args.help) { console.log(TRAINING_HELP.mix); return; }
  requireGuestSide('mix');
  refuseNonHiggs(args, 'mix');
  for (const k of ['out', 'build-root', 'long', 'short']) {
    if (!args[k]) throw new Error('mix: --' + k + ' is required (see: clipforge mix --help)');
  }
  const camp = resolveCampaignRoot(args);
  const python = machinePath(args.python, '--python', 'CLIPFORGE_GPU_PYTHON',
    'the higgs3 python in the guest');
  const pass = ['out', 'build-root', 'long', 'short', 'heading', 'rows-l', 'rows-s', 'rows-h',
    'short-rows-frac', 'short-frac', 'short-prefer-min', 'short-min', 'short-max', 'served-cap-chars',
    'micro-max', 'micro-rows-frac', 'long-max-s', 'max-hours', 'workers', 'device', 'mode-name', 'seed'];
  const argv = ['--nobed'];
  for (const k of pass) if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  // Switches pass through too. --no-pause-cap was silently dropped until 2026-10-23, so a mix built through
  // this verb got the 1.5/2.5 s pause cap the current recipe rules out (no cap; field notes 3.6).
  for (const k of ['no-pause-cap', 'served-cap-strict', 'select-only']) if (args[k]) argv.push('--' + k);
  if (args['short-rows-frac'] !== undefined && args['short-frac'] === undefined) {
    console.log('[mix] NOTE: --short-rows-frac given without --short-frac. --short-frac still');
    console.log('[mix]       defaults to 0.25 of DURATION, which is ~59% of ROWS (4n.37.16).');
  }
  await spawnTraining(python, path.join(camp, 'night2', 'build_higgs_mix.py'), argv, camp, 'mix');
}

TRAINING_HELP.train = [
  'clipforge train - LoRA fine-tune on an encoded corpus (v3_ft/train_lora.py)',
  '',
  '  --data <dir>     the mix output      --out <run dir>',
  '  --epochs 12 --patience 3 --lora-r 32 --lora-alpha 64 --lora-dropout 0.05',
  '  --lr 1e-4 --accum 4 --warmup 20 --max-seq-len 4096 --eval-every Q --save-every Q --seed 1234',
  '  Q is about rows/16. Early stop after 3 non-improving evals (field notes 4n.32.5).',
  '',
  '  GPU DISCIPLINE. Take the lock first - v3_ft/gpu_lock.sh acquire - and check the card is',
  '  actually allocatable, not merely reported free: probe_vram.py. Under WSL mem_get_info LIES;',
  '  one over-subscription episode shrank the VM budget 23 -> 13 GiB and every later train died',
  '  constructing the model while nvidia-smi still read 22.74 GiB free (4n.37.15).',
  '  Baseline is mem-fraction 0.48 / render concurrency 4, about 20 GB. Never SIGKILL a WSL GPU',
  '  process. Run campaign stages ONE AT A TIME.',
  '',
  '  PICK THE CHECKPOINT BY BEHAVIOUR, NOT LOSS. A 0.04-nat holdout gap does not resolve a',
  '  behavioural difference, and loss kept improving while worst-case coverage fell 98.1 -> 96.4%',
  '  (4n.4d, 4n.32.6). Sweep two checkpoints across 0-1600 and take the band (4n.39.1).',
].join('\n');

async function runTrain(args) {
  if (args.help) { console.log(TRAINING_HELP.train); return; }
  requireGuestSide('train');
  refuseNonHiggs(args, 'train');
  for (const k of ['data', 'out']) {
    if (!args[k]) throw new Error('train: --' + k + ' is required (see: clipforge train --help)');
  }
  const camp = resolveCampaignRoot(args);
  const ft = path.join(camp, 'v3_ft');
  const python = machinePath(args.python, '--python', 'CLIPFORGE_GPU_PYTHON',
    'the higgs3 python in the guest');
  const pass = ['data', 'out', 'init-adapter', 'steps', 'epochs', 'patience', 'lora-r',
    'lora-alpha', 'lora-dropout', 'lr', 'accum', 'warmup', 'max-seq-len', 'eval-every',
    'save-every', 'log-every', 'seed'];
  const argv = [];
  for (const k of pass) if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  console.log('[train] GPU job. Take v3_ft/gpu_lock.sh and probe_vram.py FIRST - see --help.');
  await spawnTraining(python, path.join(ft, 'train_lora.py'), argv, ft, 'train',
    path.join(String(args.out), 'train_stdout.log'));
}

TRAINING_HELP.masters = [
  'clipforge masters - rebuild per-book masters from Adobe returns (Adobe SPAN pipeline)',
  '',
  '  --adobe-dir <dir>   holds build_span_inventory.py and build_masters.py (e.g. mistborn/adobe_v2)',
  '  --step inventory|masters|both        (default both)',
  '',
  '  SPAN-LEVEL, not clip-level. Each Adobe part is a concatenation of non-contiguous narration',
  '  spans; the split map carries part_start_sample/part_end_sample plus the run_ci0/run_ci1 cue',
  '  range, so spans are cut back sample-exact and concatenated IN SOURCE ORDER.',
  '',
  '  TWO TRAPS. The returned-parts list has been HARDCODED before and silently excluded 2.8 h of',
  '  a book once Adobe returned more (fixed 2026-09-09 to derive from disk). And build_masters',
  '  caches segments by LIST POSITION (seg0000...), so re-running with a CHANGED span list would',
  '  reuse a cached segment for a different passage - clear _seg_<bk> before any rebuild.',
].join('\n');

async function runMasters(args) {
  if (args.help) { console.log(TRAINING_HELP.masters); return; }
  if (!args['adobe-dir']) throw new Error('masters: --adobe-dir is required (see: clipforge masters --help)');
  const dir = path.resolve(args['adobe-dir']);
  const step = String(args.step || 'both');
  const python = machinePath(args.python, '--python', 'CLIPFORGE_TRAINING_PYTHON',
    'the whisperx python');
  const scripts = [];
  if (step === 'inventory' || step === 'both') scripts.push('build_span_inventory.py');
  if (step === 'masters' || step === 'both') scripts.push('build_masters.py');
  if (!scripts.length) throw new Error('masters: --step must be inventory, masters or both');
  for (const sc of scripts) {
    const full = path.join(dir, sc);
    if (!fs.existsSync(full)) throw new Error('masters: missing ' + full);
    if (sc === 'build_masters.py') {
      for (const d of fs.readdirSync(dir)) {
        if (d.startsWith('_seg_')) {
          console.log('[masters] STALE SEGMENT CACHE present: ' + d);
          console.log('[masters] It is keyed by list POSITION. If the span list changed, cached');
          console.log('[masters] segments pair audio with the WRONG text. Delete it, then re-run.');
          throw new Error('masters: refusing with ' + d + ' present - clear it deliberately');
        }
      }
    }
    await spawnTraining(python, full, [], dir, 'masters');
  }
}

TRAINING_HELP.align = [
  'clipforge align - align each Adobe span against its own text (adobe_v2/align_spans.py)',
  '',
  '  --adobe-dir <dir>   holds align_spans.py and the rebuilt masters',
  '  --book <fe|woa|hoa|...>   [--limit N] [--window-s 280]',
  '  --python <exe>      the qwen-align env (or CLIPFORGE_QWEN_PYTHON; required)',
  '',
  '  PER SPAN, NOT PER BOOK. A concatenated master is non-contiguous, and the whole-book aligner',
  '  loses the thread at the seams: on fe_ad it dropped 2.71 h of 5.99 h into asr-fallback while',
  '  advancing one sentence per 22 minutes. Here each window is audio PLUS EXACTLY THE WORDS IN IT,',
  '  so nothing is searched for and there is no asr-fallback class by construction.',
  '',
  '  IT REFUSES RATHER THAN INVENTING. Above ~20% failed windows it writes NOTHING. On 2026-09-09',
  '  it refused woa at 78/362 - all one cause, cues whose text was a bare "." from spaced ellipses',
  '  and detached punctuation in the source VTT (10.3% of woa cues). Fixing the TEXT took it to',
  '  1/362. If it refuses, find the text defect; do not loosen the gate.',
  '',
  '  QWEN3 DRIFTS ON SHORT AND HEADING WINDOWS (4n.40): 395x realtime and more precise where it',
  '  places, but it publishes no confidence and never refuses, and 59 of its 116 misses over 1 s',
  '  were headings or tiny chunks. Spot-check with the row gate, listen to the SHORTEST clips, and',
  '  if a prose tier drops far above 2% re-align that book with wav2vec2 instead.',
].join('\n');


async function runAlign(args) {
  if (args.help) { console.log(TRAINING_HELP.align); return; }
  requireGuestSide('align');
  for (const k of ['adobe-dir', 'book']) {
    if (!args[k]) throw new Error('align: --' + k + ' is required (see: clipforge align --help)');
  }
  const dir = path.resolve(args['adobe-dir']);
  const script = path.join(dir, 'align_spans.py');
  if (!fs.existsSync(script)) throw new Error('align: missing ' + script);
  const python = machinePath(args.python, '--python', 'CLIPFORGE_QWEN_PYTHON',
    'the qwen-align python in the guest');
  const argv = [String(args.book)];
  for (const k of ['limit', 'window-s']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  if (args.dry) argv.push('--dry');
  console.log('[align] GPU job. Take the lock first, and read the refusal rule in --help.');
  await spawnTraining(python, script, argv, dir, 'align');
}

function printUsage() {
  console.log([
    'clipforge-process - the ClipForge CLI',
    '',
    'CLIP TOOLS (audio in, audio or text out)',
    '  chain        run a recipe over one wav through the shared chain engine (default verb)',
    '  speakers     bucket clips by voice actor',
    '  narration    split a sliced corpus into narration vs character voices by quote marks',
    '  verify       embedding sweep: is every clip really the narrator?',
    '  merge/split  Adobe Podcast round-trip for CLIPS (keyed on a .mergemap.json)',
    '  sentences    per-clip transcripts from the epub (Crucible way: generate-sentences --clips)',
    '  cleanup      AI cleanup of a VTT/lines as the app does it: triage, then clean the flagged (--no-triage: all)',
    '  book-text    audio + EPUB -> training text: generate-sentences (Qwen, corrected to the reader) + AI cleanup + exclusions [--dialogue keep|exclude]',
    '',
    'TRAINING TOOLS (corpus in, corpus out) - wrappers over the orpheus-finetune scripts',
    '  slice        cut a book master into training clips        (slice_vtt.py)',
    '  rvc-dataset  select 45 min of narration for an RVC train  (slice_rvc.py)',
    '  rvc-train    train an RVC voice model from that dataset    (ultimate-rvc)',
    '  rvc-deploy   installed RVC voice -> Mac + HuggingFace     (deploy_rvc_voice.py)',
    '  gate         score every row against its own text         (row_gate.py)',
    '  pauses       audit what a corpus teaches / a model emits   (corpus_pauses.py)',
    '  pause-match  does the model pause like the reader? + inject  (pause_match.py)',
    '  normalize-pauses  shorten a master pauses + rewrite its vtt (normalize_pauses.py)',
    '  merge-tiers  merge per-book tiers into one corpus         (merge_corpora.py)',
    '  bed          ownbed1 under every clip of a gated tier   (bed_mix_tier.py)',
    '  cut-audit    every clip cut vs auto-editor pause map    (cut_audit.py)',
    '  -- enhancement round-trip (clipforge-enhance.js) --',
    '  enhance-upload   books -> non-dialogue regions -> <=59-min upload parts + map',
    '  split-parts      a master -> parts at quiet points; join-parts puts returns back',
    '  pack-clips       only a set\'s clips -> <=2 h enhancer upload parts + map; unpack-clips puts them back',
    '  xcheck           keep only sentence cues a second ASR (Whisper) agrees with (no-epub text); xcheck-words feeds it',
    '  band-graft       original below 10.5 kHz + only an enhancer\'s rebuilt top band (band-limited books)',
    '  denoise-dir      RoFormer denoise a folder of wavs (WSL, GPU)',
    '  eq-match         match a master to a reference tone (after Premiere/Adobe)',
    '  enhance-reinsert returned upload parts -> each book\'s own timeline',
    '  invented         sounds the enhancer ADDED to pauses -> sentences to exclude',
    '  openers          epigraphs + chapter starts + part seams -> cue ids to exclude',
    '  cue-ids          number an un-numbered VTT for --exclude-cue-ids',
    '  mix          encode a gated corpus into a training set   (build_higgs_mix.py)',
    '  train        LoRA fine-tune on an encoded corpus         (train_lora.py)',
    '  masters      rebuild per-book masters from Adobe returns (Adobe SPAN pipeline)',
    '  align        align each Adobe span against its own text  (align_spans.py)',
    '  checkpoints  rank a run\'s checkpoints by holdout loss       (pick_two.py)',
    '  pause-map    corpus pause reference / score renders / rank   (higgs_pause_screen.py, CPU)',
    '  pause-screen render EVERY checkpoint in the safe band, rank  (pause_screen.sh, GPU)',
    '               by defects + pause distance, then ladder the top',
    '  merge-lora   fold a LoRA checkpoint into servable weights   (merge_for_serving.py)',
    '  ladder       length sweep N models back to back + band calc  (ladder_chain.sh)',
    '  deploy       promote a laddered winner into BookForge       (promote_voice.py)',
    '',
    '  Each takes --help and explains the WHY with its field-note reference.',
    '  Scripts live in the orpheus-finetune repo: --training-root <dir> or',
    '  CLIPFORGE_TRAINING_ROOT (required — clipforge does not guess where it is).',
    '  Campaign scripts (mix, train): --campaign-root or CLIPFORGE_CAMPAIGN_ROOT',
    '  (default ' + CAMPAIGN_ROOT_DEFAULT + ').',
    '',
    '  Pipeline order is the runbook in HIGGS_FIELD_NOTES 4n.41:',
    '    masters -> align -> slice -> merge-tiers -> gate -> [bed] -> mix -> train -> sweep -> promote',
    '',
    '  rvc-dataset is NOT on that line. It is the other branch off the same masters + VTTs:',
    '    masters -> align -> rvc-dataset -> (urvc preprocess-dataset / extract / train, by hand)',
    '  It selects 30-60 minutes of narration-only audio at the master rate and stops. See its --help',
    '  before assuming any slice/gate/mix number transfers - almost none of them do.',
  ].join('\n'));
}

TRAINING_HELP.ladder = [
  'clipforge ladder - length sweep over one or more merged models, back to back',
  '',
  '  Owen 2026-09-09: "the ladder should keep the gpu occupied until it finishes rendering.',
  '  we can do the calculations while the other is rendering." So each model renders on the',
  '  GPU, then its ASR SCORING is launched on the CPU in the background while the NEXT model',
  '  takes the GPU. The GPU idles only for a serve swap (~70 s).',
  '',
  '  RENDER + CALCULATE (the whole thing):',
  '    --models "<dirA> <dirB>"   merged model dirs, rendered in this order',
  '    --bank <bank.json>          length bank from make_bank.py (held-out text for THAT voice)',
  '    --out-root <dir>            one run dir per model is created under it',
  '    --seeds "500 501 502 503"  default 4 seeds. 4n.39 says use 4, not 2: at 2 seeds a',
  '                                3-rung band is n=48 and two checkpoints 3x apart in failures',
  '                                are still inside the noise (ladder-noise-floor, 2026-09-01).',
  '    --conc 4                    concurrency. Also caps KV: conc x (max-tokens + input) must',
  '                                fit the pool (23,173 tokens at mem-fraction 0.48).',
  '    --max-tokens 5000           reserved per request UP FRONT. Too high and every request is',
  '                                refused before scheduling; too low and you manufacture the',
  '                                truncations you are trying to measure (4n.44).',
  '    --ctx 8192                  HIGGS_CONTEXT_LENGTH. The default 4096 holds only ~2,000 chars,',
  '                                so a sweep reaching 2k truncates on the WALL, not the voice.',
  '',
  '  CALCULATIONS ONLY (the calculations flag - run it on runs that already exist):',
  '    --calc --runs "<runA> <runB>" [--score]',
  '    Two or more run dirs give the head-to-head comparison and the band line for the voice crucible-voice.toml.',
  '    --score also re-runs ASR scoring first; omit it when the chain already scored.',
  '',
  '  Bands are ranked by the Wilson 95% UPPER bound so a narrow window cannot win on luck,',
  '  which is exactly why the seed count matters (band.py, 4n.39).',
].join('\n');

async function runLadder(args) {
  if (args.help) { console.log(TRAINING_HELP.ladder); return; }
  requireGuestSide('ladder');
  const camp = resolveCampaignRoot(args);
  const n4 = stageDir(camp);
  if (args.calc) {
    if (!args.runs) throw new Error('ladder --calc: --runs "<runA> <runB>" is required');
    const argv = [];
    if (args.score) argv.push('--score');
    for (const d of String(args.runs).split(/\s+/).filter(Boolean)) argv.push(d);
    await spawnTraining('bash', path.join(n4, 'ladder_calc.sh'), argv, camp, 'ladder-calc');
    return;
  }
  for (const k of ['models', 'bank', 'out-root']) {
    if (!args[k]) throw new Error('ladder: --' + k + ' is required (see: clipforge ladder --help)');
  }
  const argv = ['--bank', String(args.bank), '--out-root', String(args['out-root'])];
  // --data / --pause-ref: the corpus pause map is scored automatically alongside ASR (2026-09-11)
  for (const k of ['seeds', 'conc', 'max-tokens', 'ctx', 'tag-prefix', 'data', 'pause-ref', 'band']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  for (const d of String(args.models).split(/\s+/).filter(Boolean)) argv.push(d);
  await spawnTraining('bash', path.join(n4, 'ladder_chain.sh'), argv, camp, 'ladder');
}

TRAINING_HELP.checkpoints = [
  'clipforge checkpoints - rank a train run\'s checkpoints by holdout loss (pick_two.py)',
  '',
  '  --run-dir <dir>       a train run directory (ckpt-<step>/ ... + train_log.json)',
  '  --n 1                 how many candidates to name. 1 is the Higgs default (Owen 2026-09-09:',
  '                        "lets change the ladder to take the lowest loss candidate"). --n 2',
  '                        restores the two-checkpoint comparison when a run looks unstable.',
  '  --rebuild-log         reconstruct train_log.json from the trainer\'s stdout when the run was',
  '                        STOPPED before it could write one. Needs --stdout <log>.',
  '  --stdout <log>        the trainer\'s captured stdout, for --rebuild-log. `clipforge train` now',
  '                        tees it to <out>/train_stdout.log for exactly this.',
  '',
  'WHY --rebuild-log EXISTS. train_lora.py used to write train_log.json only at the very end, so a',
  'run stopped mid-flight left every checkpoint on disk and no way to order them - pick_two exits',
  '"no train_log.json" and the ladder has nothing to rank (2026-09-10, the sigma run). The trainer',
  'now flushes the log after every eval and on SIGINT/SIGTERM, so this should be needed only for',
  'runs started before that fix, or after a hard kill.',
].join('\n');

async function runCheckpoints(args) {
  if (args.help) { console.log(TRAINING_HELP.checkpoints); return; }
  requireGuestSide('checkpoints');
  if (!args['run-dir']) throw new Error('checkpoints: --run-dir is required (see: clipforge checkpoints --help)');
  const camp = resolveCampaignRoot(args);
  const n4 = stageDir(camp);
  const python = machinePath(args.python, '--python', 'CLIPFORGE_GPU_PYTHON',
    'the higgs3 python in the guest');
  const runDir = String(args['run-dir']);
  if (args['rebuild-log']) {
    if (!args.stdout) {
      throw new Error('checkpoints --rebuild-log needs --stdout <trainer stdout log>.\n' +
        '  The eval history only exists there. If the log is gone too, the run cannot be ranked\n' +
        '  and the checkpoints have to be laddered blind - which is why train now tees it into\n' +
        '  the run dir instead of /tmp.');
    }
    await spawnTraining(python, path.join(n4, 'rebuild_train_log.py'),
      [runDir, String(args.stdout), '--apply'], camp, 'rebuild-log');
  }
  await spawnTraining(python, path.join(n4, 'pick_two.py'),
    [runDir, '--n', String(args.n || 1)], camp, 'checkpoints');
}

TRAINING_HELP['pause-map'] = [
  'clipforge pause-map - the pause mapper: measure a corpus, score renders against it, rank (CPU only)',
  '',
  '  --ref --data <dir>              corpus pause reference from the rows a run TRAINED on',
  '                                  (<data>/index.jsonl, split=train) -> --out <pause_ref.json>',
  '                                  [--n 600 rows sampled] [--seed 1234]',
  '  --score --run <render dir> --ref <pause_ref.json> [--rows]',
  '                                  one checkpoint\'s renders -> <run>/pauses.json: interior pause',
  '                                  median/p90/>=2 s per 10k chars vs the reference, tail loops,',
  '                                  overruns; truncations + repeats too when `ladder score` ran first',
  '  --rank --runs "<dirA> <dirB>..." [--train-log <run>/train_log.json] [--top 2] [--out <json>]',
  '                                  order checkpoints: fewest defects, then smallest pause',
  '                                  distance, holdout loss as the tie-break; prints "CKPTS a b"',
  '  --python <exe>                  a python with numpy + soundfile (default: the pauses verb\'s)',
  '',
  'WHY. Owen 2026-09-11: "we changed the ladder ... when we were scoring checkpoints by',
  'runaway/loop/truncations, it naturally led us to pick the least flawed checkpoint" - Third Reich',
  'was picked that way and pauses right; mistborn/deathstalker v7 were picked by lowest holdout loss',
  '(pick_two, 2026-09-09) and pause badly. On the T1 quicktrain the lowest-loss checkpoint (256)',
  'repeated text and paused long while 384 was clean. Silence is pause_lib\'s definition on both',
  'sides (-40 dB below the clip\'s own peak, 20 ms hop, interior >= 0.30 s); the distance is',
  '|ln median ratio| + |ln p90 ratio| + 0.5 * excess ln(>=2 s rate ratio). HIGGS_FIELD_NOTES 4n.66.',
].join('\n');

async function runPauseMap(args) {
  if (args.help) { console.log(TRAINING_HELP['pause-map']); return; }
  const root = resolveTrainingRoot(args);
  const python = resolvePausePython(args, 'pause-map');
  const script = path.join(root, 'pipeline', 'higgs_pause_screen.py');
  const modes = ['ref', 'score', 'rank'].filter((m) => args[m]);
  if (modes.length !== 1) throw new Error('pause-map: give exactly one of --ref / --score / --rank (see: clipforge pause-map --help)');
  const mode = modes[0];
  const argv = [mode];
  if (mode === 'ref') {
    if (!args.data) throw new Error('pause-map --ref: --data <train data dir> is required');
    argv.push(String(args.data));
    for (const k of ['out', 'n', 'seed']) if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  } else if (mode === 'score') {
    if (!args.run || !args.ref) throw new Error('pause-map --score: --run <render dir> and --ref <pause_ref.json> are required');
    argv.push(String(args.run), '--ref', String(args.ref));
    if (args.rows) argv.push('--rows');
  } else {
    if (!args.runs) throw new Error('pause-map --rank: --runs "<dirA> <dirB> ..." is required');
    for (const d of String(args.runs).split(/\s+/).filter(Boolean)) argv.push(d);
    for (const k of ['train-log', 'top', 'out']) if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  await spawnTraining(python, script, argv, path.join(root, 'pipeline'), 'pause-map');
}

TRAINING_HELP['pause-screen'] = [
  'clipforge pause-screen - render EVERY checkpoint of a run in the safe band, rank, then ladder the top',
  '',
  '  --run-dir <dir>       the train run (ckpt-<step>/ + train_log.json)',
  '  --bank <bank.json>    an in-band bank (500-600 char prose; the first --items prompts are used)',
  '  --out-root <dir>      where <name>_ckpt<K>/, pause_ref.json, pause_screen.json go',
  '  --name <run name>     merged dirs are /home/<user>/higgs_v3_merged/<name>_<step> (default: basename of --run-dir)',
  '  --data <dir>          the encoded train set (for the corpus reference; default <run>/../../data/<name>)',
  '  --ckpts "all"|"128 256"  which checkpoints (default all)',
  '  --seeds "500 501 502 503"   --items 2   --conc 4   --max-tokens 3000   --ctx 8192   --top 2',
  '  --then-ladder <ladder bank.json>   hand the top --top merged dirs straight to `ladder`',
  '',
  'Per checkpoint: merge (CPU) -> serve -> render items x seeds -> stop -> ASR + pause score on CPU',
  'while the next one serves. ~2.5 min of GPU per checkpoint at 2 prompts x 4 seeds. Rank = fewest',
  'defects in band (loops, overruns, truncations, repeats), then pause distance to the corpus, then',
  'holdout loss. Owen 2026-09-11: "render a single chunk for each checkpoint and score its pauses ...',
  'pick the best models based on how close to the original training corpus their pausing is ... run',
  'the ladder on the top two. pausing will probably be a good indicator of overall model quality".',
].join('\n');

async function runPauseScreen(args) {
  if (args.help) { console.log(TRAINING_HELP['pause-screen']); return; }
  requireGuestSide('pause-screen');
  const camp = resolveCampaignRoot(args);
  const n4 = stageDir(camp);
  for (const k of ['run-dir', 'bank', 'out-root']) {
    if (!args[k]) throw new Error('pause-screen: --' + k + ' is required (see: clipforge pause-screen --help)');
  }
  const argv = ['--run', String(args['run-dir']), '--bank', String(args.bank), '--out-root', String(args['out-root'])];
  for (const k of ['name', 'data', 'ckpts', 'seeds', 'items', 'classes', 'conc', 'max-tokens', 'ctx', 'top', 'then-ladder']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  await spawnTraining('bash', path.join(n4, 'pause_screen.sh'), argv, camp, 'pause-screen');
}

TRAINING_HELP['merge-lora'] = [
  'clipforge merge-lora - fold a LoRA checkpoint into the base weights (v3_ft/merge_for_serving.py)',
  '',
  '  --ckpt <dir>          a ckpt-<step> directory from a train run',
  '  --out <dir>           the merged model directory, normally /home/<user>/higgs_v3_merged/<name>',
  '  --allow-overwrite     replace an existing --out',
  '',
  'A CHECKPOINT IS NOT SERVABLE. Neither serving stack attaches an adapter at runtime: SGLang-Omni',
  'has no --enable-lora for this model and the v3 talker never declares vLLM\'s SupportsLoRA. So the',
  'adapter is merged into the base weights first. CPU only, about a minute, ~8 GB per merged copy.',
  '',
  'This is the same step `deploy` runs. It is a verb of its own because the ladder needs a merged',
  'directory BEFORE there is anything to deploy, and doing it by hand is how a ladder ends up',
  'pointed at a checkpoint dir that no server can load.',
].join('\n');

async function runMergeLora(args) {
  if (args.help) { console.log(TRAINING_HELP['merge-lora']); return; }
  requireGuestSide('merge-lora');
  for (const k of ['ckpt', 'out']) {
    if (!args[k]) throw new Error('merge-lora: --' + k + ' is required (see: clipforge merge-lora --help)');
  }
  const camp = resolveCampaignRoot(args);
  const python = machinePath(args.python, '--python', 'CLIPFORGE_GPU_PYTHON',
    'the higgs3 python in the guest');
  const argv = ['--lora', String(args.ckpt), '--out', String(args.out)];
  if (args['allow-overwrite']) argv.push('--allow-overwrite');
  await spawnTraining(python, path.join(camp, 'v3_ft', 'merge_for_serving.py'), argv, camp, 'merge-lora');
}

TRAINING_HELP.deploy = [
  'clipforge deploy - promote a laddered checkpoint into BookForge (promote_voice.py)',
  '',
  'WHAT \'DEPLOY\' MEANS FOR HIGGS, AND WHY IT IS NOT JUST A FILE COPY',
  '',
  '  A Higgs voice ships as FOUR things that must agree, or the app renders the wrong voice',
  '  at the wrong chunk size and nothing errors:',
  '',
  '    1. THE MERGED WEIGHTS. Training produces a LoRA adapter, but neither serving stack can',
  '       attach one at runtime - there is no --enable-lora and the v3 talker never declares',
  '       vLLM\'s SupportsLoRA. So the adapter is merged into the base weights first',
  '       (v3_ft/merge_for_serving.py, CPU-only, ~1 min). A checkpoint dir is NOT servable.',
  '',
  '    2. TWO ARMS, TWO COPIES OF THOSE WEIGHTS. `served` is the PC: SGLang-Omni inside WSL,',
  '       reading /home/<user>/higgs_v3_merged/<dir>. `mlx` is the Mac: the same merged',
  '       directory rsynced to ~/Library/Application Support/BookForge/runtime/higgs-models/<dir>.',
  '       No safetensors->MLX conversion - MLX loads the same files. Promote one arm only and the',
  '       machines quietly disagree about which checkpoint is live.',
  '',
  '    3. THE SAFE BAND - the two numbers that actually steer the packer. A fine-tune\'s failure',
  '       curve is U-SHAPED: it truncates on chunks that are too SHORT as well as too long',
  '       (field notes 4n.37.19-21). Owen\'s Mac truncated at 323, 502 and 634 chars while the',
  '       cap was 800, because floor==cap left short paragraphs unable to merge. So a band is a',
  '       FLOOR and a CAP, measured by the length ladder, never guessed from the corpus - a rule',
  '       derived from corpus p25 was wrong in production within a day.',
  '',
  '    4. THE VOICE RECORD. Since 2026-09-28 (Owen: "single source of truth. that source should be',
  '       where the models are served") the cap, band and pace of a voice live ONLY in its repo',
  '       crucible-voice.toml, stated per server by GET /v1/voices; BookForge keeps no copy, so a',
  '       deploy is push -> pin -> pull with no BookForge edit. (Until then: electron/data/',
  '       higgs-models.json and the retired higgs-safe-bands.json overlay held them. The app',
  '       reads the compiled copy under dist/, so an edit that is not copied and recompiled has no',
  '       effect at all - the most common way a \'deployed\' model behaves exactly as before.',
  '',
  '  WHICH CHECKPOINT WINS. The ladder renders two candidates across the spectrum and band.py',
  '  ranks contiguous windows by the Wilson 95% UPPER bound of their failure rate (upper bound, so',
  '  a narrow window cannot win on luck; ties break toward the WIDER band, because width is room',
  '  for the chunker). Owen: fewest truncations/runaways inside the band wins, and holdout loss is',
  '  the tie-break ONLY when the margin is inside noise - which it usually is, since the top two',
  '  checkpoints differ by ~0.01% loss.',
  '',
  '  RECORDING THE CHART IS PART OF DEPLOYING. Owen 2026-09-09: "part of deployment is recording the',
  '  chart/spread that we generate. and we use the cleanest unbroken band available." So --apply appends',
  '  the failure curve for that run to electron/data/higgs-safe-bands-evidence.md beside the config. A band',
  '  no curve beside it cannot be argued with later. THE BAND IS THE CLEANEST UNBROKEN RUN of 100-char',
  '  bins by Wilson 95%% upper bound - contiguous because the packer needs one range, upper bound so a',
  '  narrow lucky window cannot win, ties to the WIDER band. But prefer an edge with a CLIFF MARGIN even',
  '  at a slightly worse bound: tr_v3 ranked 400-700 first while the bin below 400 fails 22.9%%, so 500',
  '  is the safer floor. band_chart.py prints that warning.',
  '',
  '  WHAT IS DELIBERATELY *NOT* HERE: HuggingFace. It holds the backups of the current models, so',
  '  anything lost from the Mac or the PC can be re-pulled. Publishing needs Owen\'s explicit green',
  '  light and is not part of promotion.',
  '',
  'USAGE',
  '    --voice <id>        the voice\'s Crucible id (e.g. mistborn)',
  '    --verdict <json>    verdict.json written by the ladder (band.py --json)',
  '    --run-dir <dir>     the TRAIN run dir, for the holdout losses behind the tie-break',
  '    --prod-name <dir>   merged dir name to promote to (e.g. mb_v6_prod)',
  '    --band-key <key>    the voice key the band is recorded under, if it differs from --voice',
  '    --apply             actually write. WITHOUT it this is a dry run that only names the winner.',
  '    --push              git commit + push the two catalog files (PC)',
  '    --mac               rsync to the Mac, sha-verify every weight file, refresh its checkout',
  '                        and dist, re-run the engine test there',
  '',
  'ORDER OF OPERATIONS (what --apply --push --mac does, in order)',
  '    ladder -> verdict.json -> winner -> merged dir renamed to <prod-name> -> sha256 recorded',
  '    -> the band into the voice crucible-voice.toml (NOT BookForge, since 2026-09-28) + arm dirs',
  '    -> cp electron/data/*.json dist/electron/data/ -> npx tsc -p tsconfig.electron.json',
  '    -> node tools/test-higgs-engine.js -> git commit + push -> rsync Mac -> verify -> Mac test',
  '',
  '  NEVER `npm run build:electron` here: it starts with `rm -rf dist/electron` and will break a',
  '  render in flight. `npx tsc -p tsconfig.electron.json` produces the same overlay without it.',
  '',
  'GATES (it stops rather than half-deploying)',
  '    - test-higgs-engine.js must print ALL OK *and* exit 0. A syntax error prints neither FAIL',
  '      nor OK, so the exit code is checked too - passing on silence is how a broken catalog ships.',
  '    - a safe max above that arm\'s maxChars, or a min not below the max, is refused BY NAME at',
  '      load, so the cap is raised with the band rather than left to contradict it.',
  '    - after the rsync, every weight file\'s sha256 must match or the Mac is not switched over.',
].join('\n');

async function runDeploy(args) {
  if (args.help) { console.log(TRAINING_HELP.deploy); return; }
  requireGuestSide('deploy');
  const camp = resolveCampaignRoot(args);
  for (const k of ['voice', 'verdict', 'run-dir', 'prod-name']) {
    if (!args[k]) throw new Error('deploy: --' + k + ' is required (see: clipforge deploy --help)');
  }
  const argv = [];
  for (const k of ['voice', 'verdict', 'run-dir', 'prod-name', 'band-key']) {
    if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
  }
  for (const k of ['apply', 'push', 'mac']) if (args[k]) argv.push('--' + k);
  if (!args.apply) console.log('[deploy] DRY RUN - no files written. Add --apply when the winner looks right.');
  const python = machinePath(args.python, '--python', 'CLIPFORGE_GPU_PYTHON',
    'the higgs3 python in the guest');
  await spawnTraining(python, path.join(stageDir(camp), 'promote_voice.py'), argv, camp, 'deploy');
}

/**
 * runCleanup — BookForge's AI cleanup over a corpus's text, the way the app does it
 * (2026-09-25). Owen: "give clipforge an ai cleanup verb that does it the same way
 * bookforge does it - ai cleanup triage, then clean the sentences triage decides
 * should be cleaned." And why: "since we're doing ai cleanup before rendering, i
 * think it should be trained on exactly what it will eventually see."
 *
 *   node cli/clipforge-process.js cleanup --vtt <aligned.vtt> --out <cleaned.vtt> \
 *        [--crucible-server <name>] [--no-triage] [--language en]
 *   node cli/clipforge-process.js cleanup --lines <lines.txt> --out <cleaned.txt> [...]
 *
 * ONE IMPLEMENTATION: this is cli/clean-lines-step.js (the Foundry engine's
 * `clean-triage` then `clean-text --triage`, with the app's model and venue), with
 * a VTT reader and writer around it. Each cue's text is one line; a cue keeps its
 * id and its times exactly, and only its text changes. Triage is ON by default, as
 * in the app's press; --no-triage asks the cleaner about every line.
 *
 * Writes <out> and, beside it, <out stem>.changes.tsv (id, before, after) for every
 * cue the pass changed - read it before training on the result. A killed run keeps
 * its answers (the engine's records) and resumes.
 */
async function runCleanup(args) {
  const src = args.vtt || args.lines;
  if (!src || src === true || (args.vtt && args.lines)) throw new Error('cleanup: give exactly one of --vtt <file.vtt> or --lines <file.txt>');
  if (!args.out || args.out === true) throw new Error('cleanup: --out <file> is required');
  const inPath = path.resolve(src); const outPath = path.resolve(args.out);
  if (!fs.existsSync(inPath)) throw new Error(`cleanup: input not found: ${inPath}`);
  if (inPath === outPath) throw new Error('cleanup: --out must not be the input (a re-run resumes from the input)');
  if (args['no-triage'] !== undefined && args['no-triage'] !== true) throw new Error('--no-triage is a switch and takes no value');
  const language = args.language && args.language !== true ? String(args.language) : 'en';
  const { runCleanLines, workDirFor } = require('./clean-lines-step.js');

  // The cues, and one line of text per cue (a cue's text lines joined with a space).
  const raw = fs.readFileSync(inPath, 'utf8').replace(/\r\n?/g, '\n');
  let blocks = null; let lines;
  if (args.vtt) {
    blocks = raw.trim().split(/\n\n+/).map((b) => {
      const L = b.split('\n');
      const ti = L.findIndex((l) => l.includes('-->'));
      if (ti < 0 || L[0].startsWith('WEBVTT') || L[0].startsWith('NOTE')) return { keep: b };
      return { head: L.slice(0, ti + 1), text: L.slice(ti + 1).join(' ').replace(/\s+/g, ' ').trim(), id: ti === 1 ? L[0].trim() : '' };
    });
    lines = blocks.filter((b) => b.head).map((b) => b.text);
    if (lines.length === 0) throw new Error(`cleanup: ${inPath} holds no cues`);
  } else {
    lines = raw.replace(/\n$/, '').split('\n');
  }
  const work = workDirFor(outPath); fs.mkdirSync(work, { recursive: true });
  const linesIn = path.join(work, 'cues.txt'); const linesOut = path.join(work, 'cues.cleaned.txt');
  fs.writeFileSync(linesIn, lines.join('\n') + '\n', 'utf8');
  const triage = args['no-triage'] !== true;
  console.log(`ClipForge cleanup — ${lines.length} ${args.vtt ? 'cue' : 'line'}(s) from ${inPath}; triage ${triage ? 'ON (the app\'s press)' : 'OFF (every line asked)'}`);
  const r = await runCleanLines({
    // loadFirst: each act (triage, clean) makes the model resident before it runs - the card empties between them
    inputPath: linesIn, outputPath: linesOut, language, triage, loadFirst: true,
    ...(typeof args['crucible-server'] === 'string' ? { crucibleServer: args['crucible-server'].trim() } : {}),
    keepServer: args['keep-server'] === true,
  });
  const cleaned = fs.readFileSync(linesOut, 'utf8').replace(/\n$/, '').split('\n');
  if (cleaned.length !== lines.length) throw new Error(`cleanup: ${lines.length} line(s) went in and ${cleaned.length} came back; nothing written`);

  const changes = [];
  if (blocks) {
    let k = 0;
    const out = blocks.map((b) => {
      if (!b.head) return b.keep;
      const after = cleaned[k]; const n = ++k;
      if (after !== b.text) changes.push([b.id || String(n), b.text, after]);
      return [...b.head, after].join('\n');
    });
    fs.writeFileSync(outPath, out.join('\n\n') + '\n', 'utf8');
  } else {
    cleaned.forEach((after, i) => { if (after !== lines[i]) changes.push([String(i + 1), lines[i], after]); });
    fs.writeFileSync(outPath, cleaned.join('\n') + '\n', 'utf8');
  }
  const chPath = outPath.replace(/\.[^.]+$/, '') + '.changes.tsv';
  const esc = (t) => t.replace(/\t/g, ' ');
  fs.writeFileSync(chPath, ['id\tbefore\tafter', ...changes.map((c) => c.map(esc).join('\t'))].join('\n') + '\n', 'utf8');
  console.log(`  ${changes.length} of ${lines.length} changed -> ${outPath}`);
  console.log(`  changes: ${chPath}`);
  if (r.receipt) console.log(`  engine: model ${r.receipt.model}, asked ${r.receipt.unitsAsked}${r.verdictsPath ? `, verdicts ${r.verdictsPath}` : ''}`);
  process.exitCode = 0;
}

/**
 * runBookText — a book's audio + its EPUB -> the training-ready text, in one verb (2026-09-25).
 *
 * Owen: "maybe write a verb in clipforge or bookforge-cli thatll do all of this automatically for us", and "we should
 * also make ai cleanup a part of the process before we train, so what goes in matches what will come out".
 *
 *   node cli/clipforge-process.js book-text --audio <book or web master> --epub <book.epub> --out-dir <dir> \
 *        --crucible-server <name> --python <py> --training-root <orpheus-finetune> [--name <stem>] [--language en]
 *
 *   1. generate-sentences on Crucible (cli/generate-sentences.js): digital silence cut out before the ASR (qwen3-asr-
 *      1.7b), the EPUB diffed against what was heard, disputed spans aligned (qwen3-aligner), cue edges at pause
 *      centres, every cue CORRECTED to what the reader said (the book's word wherever the reader said it; the
 *      reader's words for dropped clauses, paraphrase, additions) -> <name>.vtt, align-report.json, discrepancies.json
 *   2. the render's AI cleanup, triaged (runCleanup; the model is made resident per act and unloaded after) -
 *      NOT optional: the text a voice trains on must be the text it will be handed -> <name>_clean.vtt, changes.tsv
 *   3. strict dialogue on the cleaned VTT (dialogue_cues_strict.py: quotes, their sentence, attributions, lead-ins)
 *   4. <name>_exclude_ids.txt: dialogue (only with --dialogue exclude) + cues the ASR barely matched (misplaced) + high-severity pace outliers +
 *      cues overlapping non-speech audio or music under the voice. Slice with --exclude-cue-ids @<that file>.
 *   5. book-text.json: what every step produced.
 * Re-runs are cheap: the ASR transcript and the cleaner's answers are cached in --out-dir.
 *
 * --dialogue keep|exclude (2026-09-26, Owen: "keep dialogue in cod and McKinley. They're nonfiction" / "we aren't
 * removing dialogue from any third Reich or from leadership pipeline"). Dialogue is a PER-VOICE policy: fiction
 * narrators (Mistborn, Marked Man) exclude it, nonfiction keeps it whole. `keep` still writes the strict-dialogue
 * ids file (a record), but leaves those cues out of the exclusion list. The default stays `exclude` - the policy
 * every fiction corpus runs on.
 */
async function runBookText(args) {
  for (const k of ['audio', 'epub', 'out-dir', 'crucible-server']) {
    if (!args[k] || args[k] === true) throw new Error(`book-text: --${k} is required`);
  }
  const audio = path.resolve(args.audio); const epub = path.resolve(args.epub); const out = path.resolve(args['out-dir']);
  if (!fs.existsSync(audio)) throw new Error(`book-text: audio not found: ${audio}`);
  if (!fs.existsSync(epub)) throw new Error(`book-text: epub not found: ${epub}`);
  const server = String(args['crucible-server']); const language = args.language && args.language !== true ? String(args.language) : 'en';
  const name = args.name && args.name !== true ? String(args.name) : path.basename(audio).replace(/\.[^.]+$/, '');
  const root = resolveTrainingRoot(args); const python = resolveTrainingPython(args, 'book-text (dialogue_cues_strict.py)');
  const dialogue = args.dialogue && args.dialogue !== true ? String(args.dialogue) : 'exclude';
  if (!['keep', 'exclude'].includes(dialogue)) throw new Error(`book-text: --dialogue must be keep or exclude (got ${dialogue})`);
  fs.mkdirSync(out, { recursive: true });
  const P = (f) => path.join(out, f);
  const runNode = (argv, label) => new Promise((resolve, reject) => {
    console.log(`[book-text] ${label}: node ${argv.join(' ')}`);
    const c = spawn(process.execPath, argv, { cwd: path.resolve(__dirname, '..'), stdio: 'inherit' });
    c.on('error', reject); c.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${label} exited ${code}`))));
  });
  const t0 = Date.now();

  // 1. generate-sentences (corrected to what the reader said)
  await runNode(['--require', './cli/electron-stub.js', 'cli/generate-sentences.js', '--audio', audio, '--epub', epub,
    '--out', P(`${name}.vtt`), '--report', P('align-report.json'), '--rough-cache', P('transcript.json'),
    '--crucible-server', server, '--language', language], 'generate-sentences');

  // 2. the render's AI cleanup (triaged). It gives the card back itself: each act
  // holds its model under a lease released on success and failure alike, and
  // Crucible unloads a model nothing holds (cli/clean-lines-step.js). The unload
  // that followed here named qwen3.5-9b, whichever model the cleanup had used.
  try {
    await runCleanup({ vtt: P(`${name}.vtt`), out: P(`${name}_clean.vtt`), 'crucible-server': server, language });
  } catch (e) {
    throw new Error(`book-text: the AI cleanup failed (the text is NOT training-ready): ${e.message}`);
  }

  // 3. strict dialogue, on the cleaned text
  const dlg = P(`${name}_dialogue_strict_ids.txt`);
  // spawnTraining throws on a non-zero exit and returns nothing on success
  await spawnTraining(python, path.join(root, 'pipeline', 'enhance', 'dialogue_cues_strict.py'),
    [P(`${name}_clean.vtt`), dlg], path.join(root, 'pipeline', 'enhance'), 'book-text dialogue');
  if (!fs.existsSync(dlg)) throw new Error('book-text: dialogue_cues_strict.py wrote no ids file');

  // 4. exclusions
  const disc = JSON.parse(fs.readFileSync(P('discrepancies.json'), 'utf8'));
  const cues = []; const txt = fs.readFileSync(P(`${name}_clean.vtt`), 'utf8').replace(/\r\n?/g, '\n');
  const ts = (x) => { const p = x.trim().split(/\s+/)[0].split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
  for (const b of txt.trim().split(/\n\n+/)) {
    const L = b.split('\n'); const ti = L.findIndex((l) => l.includes('-->'));
    if (ti !== 1) continue;
    const [a, z] = L[1].split('-->'); cues.push({ id: L[0].trim(), start: ts(a), end: ts(z) });
  }
  const why = new Map();
  const add = (id, reason) => { if (!why.has(id)) why.set(id, reason); };
  if (dialogue === 'exclude') for (const id of fs.readFileSync(dlg, 'utf8').split(/\s+/).filter(Boolean)) add(id, 'dialogue');
  for (const i of (disc.barelyMatched && disc.barelyMatched.sentences) || []) add(String(i + 1), 'barely matched (likely misplaced)');
  for (const x of disc.items || []) {
    if (x.kind === 'pace_outlier' && x.severity === 'high') for (const i of x.sentences || []) add(String(i + 1), 'pace outlier (high)');
    if ((x.kind === 'non_speech_audio' || x.kind === 'music_under_speech') && x.start !== null && x.end !== null) {
      for (const c of cues) if (c.start < x.end && c.end > x.start) add(c.id, x.kind);
    }
  }
  const excl = P(`${name}_exclude_ids.txt`);
  fs.writeFileSync(excl, [...why.keys()].sort((a, b) => Number(a) - Number(b)).join('\n') + '\n', 'utf8');
  const byReason = {}; for (const r of why.values()) byReason[r] = (byReason[r] || 0) + 1;

  // 5. summary
  const summary = { verb: 'book-text', ranAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000),
    audio, epub, server, dialogue, cues: cues.length, corrected: disc.corrections ? disc.corrections.count : null,
    excluded: why.size, excludedBy: byReason, discrepancies: disc.summary,
    files: { vtt: P(`${name}.vtt`), clean: P(`${name}_clean.vtt`), exclude: excl, dialogue: dlg, discrepancies: P('discrepancies.json'), report: P('align-report.json') } };
  fs.writeFileSync(P('book-text.json'), JSON.stringify(summary, null, 1));
  console.log(`[book-text] ${cues.length} cue(s), ${summary.corrected} corrected to the reader, ${why.size} excluded ${JSON.stringify(byReason)} (dialogue ${dialogue === 'keep' ? 'KEPT' : 'excluded'})`);
  console.log(`[book-text] training text: ${P(`${name}_clean.vtt`)}  exclusions: ${excl}`);
  process.exitCode = 0;
}

async function main() {
  const rawArgs = process.argv.slice(2);
  // Optional leading verb (no leading '--'). Default verb is the chain runner,
  // so the historical `--input ... --recipe ...` invocation still works.
  let verb = 'chain';
  let rest = rawArgs;
  if (rawArgs.length > 0 && !rawArgs[0].startsWith('--')) {
    verb = rawArgs[0];
    rest = rawArgs.slice(1);
  }
  const args = parseArgs(rest);
  if (verb === 'speakers') return runSpeakers(args);
  if (verb === 'merge') return runMerge(args);
  if (verb === 'split') return runSplit(args);
  if (verb === 'sentences') return runSentences(args);
  if (verb === 'narration') return runNarration(args);
  if (verb === 'verify') return runVerify(args);
  if (verb === 'chain') return runChainVerb(args);
  if (verb === 'slice') return runSlice(args);
  if (verb === 'rvc-dataset') return runRvcDataset(args);
  if (verb === 'rvc-train') return runRvcTrain(args);
  if (verb === 'rvc-deploy') return runRvcDeploy(args);
  if (verb === 'pauses') return runPauses(args);
  if (verb === 'pause-match') return runPauseMatch(args);
  if (verb === 'normalize-pauses') return runNormalizePauses(args);
  if (verb === 'gate') return runGate(args);
  if (verb === 'merge-tiers') return runMergeTiers(args);
  if (verb === 'bed') return runBed(args);
  if (verb === 'cut-audit') return runCutAudit(args);
  // The enhancement round-trip and its audits (2026-09-23): enhance-upload, enhance-reinsert, split-parts,
  // join-parts, eq-match, invented, openers, cue-ids, denoise-dir - specs in clipforge-enhance.js.
  const ENH = require('./clipforge-enhance').install({ resolveTrainingRoot, resolveTrainingPython, spawnTraining });
  if (ENH[verb]) return ENH[verb](args);
  if (verb === 'mix') return runMix(args);
  if (verb === 'train') return runTrain(args);
  if (verb === 'masters') return runMasters(args);
  if (verb === 'align') return runAlign(args);
  if (verb === 'checkpoints') return runCheckpoints(args);
  if (verb === 'pause-map') return runPauseMap(args);
  if (verb === 'pause-screen') return runPauseScreen(args);
  if (verb === 'merge-lora') return runMergeLora(args);
  if (verb === 'ladder') return runLadder(args);
  if (verb === 'deploy') return runDeploy(args);
  if (verb === 'cleanup') return runCleanup(args);
  if (verb === 'book-text') return runBookText(args);
  if (verb === 'help') return printUsage();
  printUsage();
  throw new Error(`unknown verb: ${verb}`);
}

main().catch((e) => {
  console.error('\n[clipforge-process] ERROR:', e && e.message ? e.message : e);
  process.exitCode = 1;
});
