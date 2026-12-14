'use strict';
/**
 * clipforge-enhance — the enhancement round-trip and its audits, as clipforge verbs (2026-09-23).
 *
 * Owen: "make sure we're integrating our useful scripts into clipforge, so we can use them later". These are the
 * tools the deathstalker + mistborn Adobe/Premiere rebuild was made with. The scripts live in the training repo
 * (orpheus-finetune/pipeline/enhance, pipeline/rvc/eq_master.py); each verb here is a spec: which script, which
 * flags are required, which pass through, and what a run must leave behind to count as done. One runner, no
 * per-verb spawning code - a flag the spec does not list is REFUSED, never silently dropped (the heading-regex
 * lesson of 2026-09-23: clipforge slice dropped --exclude-text-regex for eleven days).
 *
 * The pipeline, in order:
 *   enhance-upload    books.json -> non-dialogue regions -> <prefix>_partNN.wav (<= 59 min) + adobe_map.json
 *   split-parts       one master -> ~N-minute parts cut at the quietest point near each mark + parts.json
 *   denoise-dir       RoFormer DENOISE (aufr33 "dry") over every wav in a folder, lengths kept exact (WSL)
 *   ... Adobe Podcast online or Premiere Enhance Speech, by hand ...
 *   band-graft        returned parts -> the ORIGINAL below 10.5 kHz + only the enhancer's rebuilt top band above it
 *                     (band-limited sources; skip it to keep the whole enhanced sound)
 *   join-parts        returned parts -> one master, duration checked against the source
 *   eq-match          a master's speech spectrum matched to a reference set, block-wise, sample-exact
 *   enhance-reinsert  returned upload parts -> each book's own timeline (lag-checked), so the VTT still fits
 *   invented          sounds the enhancer ADDED to pauses (export louder than its own input) -> the sentences
 *   openers           epigraphs + chapter-start cues (+ enhancer part seams) -> cue ids to exclude
 *   cue-ids           number an un-numbered VTT so slice --exclude-cue-ids can match it
 * Then the usual: slice (--exclude-cue-ids @...), cut-audit, merge-tiers, gate, bed. Field notes 4n.87-4n.90.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SPECS = {
  'enhance-upload': {
    script: 'pipeline/enhance/build_adobe_upload.py', what: 'non-dialogue regions of every book -> <=59-min upload parts + map',
    required: ['books-json', 'out'],
    flags: ['books', 'heading-regex', 'prefix', 'part-max-min', 'gap-s', 'lead-s', 'sep-s', 'reg-max-s', 'min-start'],
    bools: ['dry-run'], done: (a) => path.join(a.out, 'adobe_map.json'),
    help: [
      '  --books-json <file>   {"<book>": [master, vtt, dialogue_ids_file_or_null], ...}; file order = upload order',
      '  --out <dir>           <prefix>_partNN.wav + adobe_map.json (book, master, src_start/end, part, offset, length)',
      '  --prefix ds_adobe     part names;  --part-max-min 59;  --min-start 300 (drops intros and front matter)',
      '  --heading-regex <f>   headings/front matter are left out, the slicer\'s own --exclude-text-regex file',
      '  --dry-run             count hours and parts, write only the map',
      '  Parts are cut only inside the 2 s separators between regions; regions longer than 15 min are split',
      '  inside a pause. Upload every part with ONE setting (the 2026-09-22 deathstalker run: Enhance v2, speech 70 %).',
    ],
  },
  'enhance-reinsert': {
    script: 'pipeline/enhance/reinsert_adobe.py', what: 'returned upload parts -> each book\'s own timeline',
    required: ['map', 'returns', 'book', 'out'], flags: ['prefix'], done: (a) => a.out,
    help: [
      '  --map adobe_map.json  --returns <dir holding <prefix>_partNN-<anything>.wav>  --book <id>  --out <flac>',
      '  Each region is cut from the return at its mapped offset, its position refined by envelope cross-correlation',
      '  against the upload (+-60 ms), and written at src_start on a silent copy of the master timeline. Anything not',
      '  uploaded (dialogue, headings, parts not yet back) is digital zero - the slicer cannot use it.',
    ],
  },
  'split-parts': {
    script: 'pipeline/enhance/split_parts.py', what: 'a master -> parts cut at quiet points + parts.json',
    positional: ['master', 'out'], flags: ['part-min', 'search-s'], done: (a) => path.join(a.out, 'parts.json'),
    help: [
      '  --master <audio>  --out <dir>  [--part-min 30] [--search-s 45]',
      '  Each cut lands on the quietest 20 ms frame within +-search-s of the mark; parts sum to the master sample-exact.',
      '  Mind the WAV limit: a WAV cannot pass 4 GB (44.1 kHz 16-bit mono = 12.5 h). A 24-bit 9 h WAV wrapped its',
      '  length field and read back as 8.28 h on 2026-09-23. Use FLAC for anything long.',
    ],
  },
  'xcheck-words': {
    script: 'pipeline/untreated/xcheck_vtt.py', what: 'a Crucible asr transcript (Whisper, word times) -> the words file xcheck reads',
    fixed: ['crucible-words'], positional: ['transcript', 'out'], done: (a) => String(a.out),
    help: [
      '  --transcript <transcript.json from a Crucible asr job>  --out <words.json>',
      '  Run the job with model whisper-large-v3-turbo (any Crucible; the Mac runs it on mlx-whisper) and params',
      '  {language, vad_filter:false, word_timestamps:true, speech_only:false} (pipeline/drama3/crucible_asr.py does the',
      '  upload/submit/download). With no Crucible at hand, xcheck_vtt.py words <16 kHz wav> <out> runs faster-whisper',
      '  large-v3 on this GPU instead.',
    ],
  },
  'xcheck': {
    script: 'pipeline/untreated/xcheck_vtt.py', what: 'keep only the sentence cues a second ASR (Whisper) agrees with',
    fixed: ['check'], positional: ['vtt', 'words', 'out', 'report'], flags: ['max-delta', 'min-match', 'min-words'], bools: ['ignore-fillers', 'drop-fillers', 'complete-only', 'drop-fragments'], done: (a) => String(a.out),
    help: [
      '  --vtt <sentence VTT>  --words <xcheck-words output>  --out <checked VTT>  --report <json>',
      '  [--max-delta 0.5] [--min-match 0.7] [--ignore-fillers] [--drop-fillers] [--complete-only] [--drop-fragments] [--min-words N]',
      '  STRICT MODE for unscripted speech (Owen 2026-12-13: "cut sentences that are questionable, not complete, or',
      '  otherwise might cause problems. we dont need ums in the training data"): --drop-fillers excludes any cue with',
      '  um/uh/er/ah/hmm; --complete-only needs a capital/quote start and . ? ! end; --drop-fragments excludes cut-off',
      '  words ("ne-") and immediate repeats ("the the"); --min-words N excludes throwaway lines. Report says why per cue.',
      '  --ignore-fillers: um/uh/er/ah/hmm/mm are left out of the MATCH on both sides (the cue text keeps them). Use it for',
      '  unscripted speech. Owen 2026-12-13: "qwen asr is better about picking up fumbles ... whisper was trained to cut',
      '  that stuff out ... it isnt necessarily more accurate": Qwen is the text (and, via its aligner, the timing);',
      '  Whisper only confirms the content words.',
      '  WHAT FOR: text you cannot check against a book. Owen 2026-12-13, for his YouTube commentary: "i dont have an',
      '  epub to compare it to, so we will have to depend on consensus between qwen asr and whisper". (Built 2026-09-06 as',
      '  the epub cross-check: "whisper a corpus and then correct the whisper conclusions by aligning with the epub".)',
      '  Every cue text is string-aligned onto the Whisper word stream; a cue is EXCLUDED when Whisper found fewer than',
      '  --min-match of its words or puts its start more than --max-delta s away. Excluded cues are written as',
      '  [[EXCLUDED]] so slice breaks its runs there. Kept cues keep their own (aligner) timings.',
      '  THE NO-EPUB ROUND TRIP: node cli/generate-sentences.js --audio <a> --out <s.vtt> --crucible-server <name>',
      '  (no --epub: Qwen3-ASR sentences) -> Whisper asr job -> clipforge xcheck-words -> clipforge xcheck ->',
      '  clipforge slice --vtt <checked VTT> (excluded cues break runs).',
    ],
  },
  'pack-clips': {
    script: 'pipeline/enhance/pack_clips.py', what: 'only the clips a set uses -> <=2 h enhancer upload parts + clip_map.json',
    required: ['index', 'ids', 'rows-dir', 'masters-map', 'out'], flags: ['prefix', 'part-max-min', 'margin-s', 'sep-s'],
    done: (a) => path.join(String(a.out), 'clip_map.json'),
    help: [
      '  --index <index_final.jsonl>  --ids <ids txt>  --rows-dir <slice rows>  --masters-map <{book: {path}}>  --out <dir>',
      '  [--prefix tr] [--part-max-min 110] [--margin-s 0.5] [--sep-s 1.0]      (--ids once; for two lists, cat them first)',
      '  Use 110 min, not 120: Premiere cut two ~2 h parts short on every export (see splice-tail).',
      '  Owen 2026-12-12: "only send the sections we intend to use through rather than the entire set of books ... merge',
      '  them into a single unit with a cut map so we can break them apart again ... in 2 hour segments ... make sure we',
      '  arent including the music at the start of each book". Each row\'s cut, widened by --margin-s, overlapping spans',
      '  merged; --sep-s silence between spans. Third Reich: 3,951 rows -> 2,918 spans, 31.1 h in 16 x 2 h + 1 short part',
      '  (a whole-book pass is 88 h). Then: enhancer by hand -> band-graft (parts.json in --out) -> unpack-clips.',
    ],
  },
  'unpack-clips': {
    script: 'pipeline/enhance/place_clips.py', what: 'grafted/enhanced packed parts -> each book\'s own timeline, raw elsewhere',
    required: ['map', 'graft-dir', 'out-dir'], flags: ['books'], bools: ['partial'],
    done: (a) => path.join(String(a['out-dir']), 'masters.json'),
    help: [
      '  --map <pack-clips clip_map.json>  --graft-dir <band-graft out-dir>  --out-dir <dir>  [--books tc,tp] [--partial]',
      '  -> <book>_graft_44k.flac (raw master at 44.1 kHz, every span replaced by its grafted audio, 10 ms crossfades,',
      '  streamed in 10-min blocks, duration checked) + masters.json for encode_rows --masters-map. A book waits until',
      '  all its spans\' parts are grafted, unless --partial.',
    ],
  },
  'splice-tail': {
    script: 'pipeline/enhance/splice_tail.py', what: 'a return that stopped short + its separately enhanced tail -> one full return',
    required: ['part', 'main', 'tail', 'tail-start', 'out'], done: (a) => String(a.out),
    help: [
      '  --part <upload part wav>  --main <the short return>  --tail <the enhanced tail>  --tail-start <samples>  --out <wav>',
      '  Premiere stopped tr_part09/10 (1:59:56 / 1:59:53) 7.9 s / 52 s short on every export, re-exports included',
      '  (2026-12-12); parts 1:59:59 long were fine, so it is not a hard 2 h cap, but pack with --part-max-min 110 to stay',
      '  clear. Owen: "give me the last piece that is missing as separate files ... then we can splice them on". Cut the',
      '  tail with 30 s of overlap before where the return stops; both are aligned to the original, spliced with a',
      '  100 ms crossfade mid-overlap, level-checked; the output is the part length on its own timeline. Then',
      '  band-graft picks it up as the newest return for that part.',
    ],
  },
  'band-graft': {
    script: 'pipeline/enhance/band_graft.py', what: 'the original below the crossover + only the enhancer\'s rebuilt top band',
    required: ['parts-json', 'returns-dir', 'out-dir'], flags: ['crossover', 'match-band', 'taps', 'pieces'],
    done: (a) => path.join(String(a['out-dir']), 'graft_report.json'),
    help: [
      '  --parts-json <split-parts parts.json>  --returns-dir <the enhancer\'s exports>  --out-dir <grafted 44.1 kHz parts>',
      '  [--crossover 10500] [--match-band 6000,10000]',
      '',
      '  WHAT FOR: a book whose audio stops at ~11 kHz (every Third Reich copy: Audible, the 48 kHz "master", the mp3',
      '  set; above it -81..-95 dB). A voice trained on it renders dull next to the Adobe-rebuilt voices (Mistborn,',
      '  deathstalker: -48..-56 dB at 14-20 kHz). Premiere Enhance Speech rebuilds the band, but its whole output',
      '  sounded "hollow" (Owen 2026-12-12; Maxine did the same in 2026-09). The graft keeps the recording untouched',
      '  below the crossover and takes ONLY the rebuilt air. Owen: "that definitely sounds superior" / "this is a',
      '  valuable technique". Maxine Studio Voice did NOT rebuild the band (-82 -> -77 dB); Premiere did (-> -52).',
      '',
      '  THE ROUND TRIP (Third Reich 2026-12-12 is the worked example; E:/training/_campaigns/2026-12-12-tr-premiere):',
      '    1. clipforge pack-clips ... --out <dir>/upload --part-max-min 120   (ONLY the training set\'s clips, ~2 h parts)',
      '         or, for whole books: clipforge split-parts --master <book master> --out <dir>/<book>/parts --part-min 120',
      '    2. BY HAND, Premiere, one part at a time: import partNN.wav -> Essential Sound -> Dialogue -> Enhance ->',
      '         ENHANCE (wait for it to finish; an export before that is the untouched input - happened once,',
      '         residual -57 dB) -> export WAV (AAC works but adds 1024 samples of priming; the graft measures it).',
      '         The file name must keep "partNN" (e.g. partNN.wav, partNN_1.wav); put it in <book>/returns.',
      '    3. clipforge band-graft --parts-json <book>/parts/parts.json --returns-dir <book>/returns --out-dir <book>/graft',
      '         any time: grafts every part that is back, lists the ones still out, skips ones already done.',
      '         Per part: lag at 3 windows (must agree within 2 ms), level-match over 6-10 kHz, linear-phase',
      '         crossover. graft_report.json: lag, gain, air before/after (expect ~-80 -> ~-52 dB).',
      '    4. packed: clipforge unpack-clips --map <dir>/upload/clip_map.json --graft-dir <dir>/graft --out-dir <dir>/masters',
      '       whole books: clipforge join-parts --parts-json <book>/parts/parts.json --parts-dir <book>/graft --out <flac>',
      '         either way: each book on its original timeline (duration checked), so its VTT and slice rows still fit;',
      '         encode from it (encode_rows --masters-map <dir>/masters/masters.json).',
    ],
  },
  'join-parts': {
    script: 'pipeline/enhance/concat_parts.py', what: 'returned parts -> one master, duration-checked',
    positional: ['parts-json', 'parts-dir', 'out'], done: (a) => a.out,
    help: [
      '  --parts-json <parts.json from split-parts>  --parts-dir <dir with the returned part files>  --out <flac>',
      '  Every part must be within 1 ms of its source duration and the whole within 10 ms, or it exits non-zero.',
    ],
  },
  'eq-match': {
    script: 'pipeline/rvc/eq_master.py', what: 'match a master\'s speech spectrum to a reference, sample-exact',
    required: ['master', 'out'], flags: ['ref', 'curve', 'block-s', 'overlap-s', 'strength', 'max-db', 'headroom-db'],
    done: (a) => a.out,
    help: [
      '  --master <audio>  --out <flac>  --ref <dir of reference wavs>  [--strength 1.0] [--max-db 10] [--block-s 540]',
      '  The mistborn rule (2026-09-23, Owen: "EQ sounds fine"): the reference is 12 x 30 s from EACH book\'s RAW master,',
      '  so every book lands on the set\'s own mean tone. Premiere Enhance darkens the top end by 2-8 dB; this puts it',
      '  back. Zero-phase FIR per block, loudness-neutral, clamped.',
      '  [--headroom-db N] comes off the WHOLE master (default 0 with --ref, 2 with --curve). Blocks are never levelled on',
      '  their own (until 2026-10-23 a hot block was turned down alone: a level step per seam). If the log says samples',
      '  clipped, raise --headroom-db and re-run. Lossy sources decode over 0 dBFS: decode to float, never straight to int.',
    ],
  },
  'invented': {
    script: 'pipeline/enhance/find_invented.py', what: 'sounds an enhancer added to pauses -> the sentences touching them',
    required: ['pairs', 'offsets', 'book', 'out'], flags: ['max-listen'],
    then: (a) => a.vtt ? ['pipeline/enhance/invented_to_cues.py', ['--book', a.book, '--vtt', a.vtt, '--dir', a.out]] : null,
    extra: ['vtt'], done: (a) => path.join(a.out, a.book + '_invented.json'),
    help: [
      '  --pairs "<input.wav>|<export.wav>[,...]"  --offsets <book-timeline start (s) of each pair, comma list>',
      '  --book <id>  --out <dir>  [--vtt <book vtt>: also map every event to cues and ADD them to <book>_exclude_ids.txt]',
      '  A 10 ms frame is invented when the INPUT is quiet (< speech - 40 dB) and the EXPORT is > 20 dB above it and',
      '  above speech - 45 dB; runs >= 80 ms are events. <book>_invented_listen.wav plays input then export for each.',
      '  It caught the "Breeze shook his head" artifact exactly (4n.90). Both sentences around each event go.',
    ],
  },
  'openers': {
    script: 'pipeline/enhance/openers.py', what: 'epigraphs + chapter starts (+ enhancer seams) -> cue ids to exclude',
    required: ['book', 'vtt', 'master', 'out'], flags: ['parts', 'window'], done: (a) => path.join(a.out, a.book + '_exclude_ids.txt'),
    help: [
      '  --book <id>  --vtt <vtt>  --master <audio on the vtt timeline>  --out <dir>  [--parts <parts.json>] [--window 12]',
      '  A chapter-start cue is 3+ ALL-CAPS words after a chapter number or at the start of the cue; its epigraph is the',
      '  cues back to the chapter break, which is found in the AUDIO (the longest pause ending at a cue onset). With',
      '  --parts, every cue within 2 s before / 15 s after each part join goes too (the enhancer\'s file-start artifact).',
      '  Built for Sanderson\'s epigraphs; check the per-chapter report before trusting it on another book.',
    ],
  },
  'cue-ids': {
    script: 'pipeline/enhance/add_cue_ids.py', what: 'number an un-numbered VTT (for --exclude-cue-ids)',
    positional: ['in', 'out'], done: (a) => a.out,
    help: [
      '  --in <vtt>  --out <vtt>',
      '  slice --exclude-cue-ids matches the identifier line of each cue; a library VTT without one matches NOTHING,',
      '  silently. The numbering is the counter every exclusion tool uses, so their ids address these cues.',
    ],
  },
  'denoise-dir': {
    script: 'pipeline/enhance/roformer_dir.py', what: 'RoFormer denoise every wav in a folder (WSL separator env)',
    positional: ['in', 'out', 'tmp'], wsl: true, done: (a) => a.out,
    help: [
      '  --in <dir of 44.1 kHz wavs>  --out <dir>  --tmp <dir>  --wsl-python <separator env python inside WSL>',
      '  denoise_mel_band_roformer_aufr33_sdr_27.9959.ckpt, the "(dry)" stem - a MASK model (it only keeps or lowers',
      '  what is there; it never invents). Outputs are padded/trimmed to the exact input length (fails past 10 ms).',
      '  Resumable per file. 3090 Ti ~9.7x realtime. Take the shared GPU lock first; nothing else on the card.',
    ],
  },
};

function toWsl(p) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(path.resolve(p));
  return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/') : p;
}

function install(ctx) {
  const { resolveTrainingRoot, resolveTrainingPython, spawnTraining } = ctx;
  const verbs = {};
  for (const [verb, spec] of Object.entries(SPECS)) {
    verbs[verb] = async function (args) {
      const usage = ['clipforge ' + verb + ' - ' + spec.what + '  (' + spec.script + ')', '', ...spec.help].join('\n');
      if (args.help) { console.log(usage); return; }
      const known = new Set([...(spec.required || []), ...(spec.flags || []), ...(spec.bools || []), ...(spec.positional || []),
        ...(spec.extra || []), 'python', 'training-root', 'wsl-python', 'help', '_']);
      const unknown = Object.keys(args).filter((k) => !known.has(k));
      if (unknown.length) throw new Error(verb + ': unknown flag(s) --' + unknown.join(', --') + ' (see: clipforge ' + verb + ' --help)');
      for (const k of [...(spec.required || []), ...(spec.positional || [])]) {
        if (args[k] === undefined || args[k] === true) throw new Error(verb + ': --' + k + ' is required (see: clipforge ' + verb + ' --help)');
      }
      const root = resolveTrainingRoot(args);
      const script = path.join(root, ...spec.script.split('/'));
      if (!fs.existsSync(script)) throw new Error(verb + ': script not found: ' + script);
      const argv = [];
      for (const k of spec.fixed || []) argv.push(k);          // a sub-command the script takes first (xcheck_vtt.py check)
      for (const k of spec.positional || []) argv.push(String(args[k]));
      for (const k of [...(spec.required || []), ...(spec.flags || [])]) {
        if (args[k] !== undefined && args[k] !== true) argv.push('--' + k, String(args[k]));
      }
      for (const k of spec.bools || []) if (args[k]) argv.push('--' + k);
      if (spec.wsl) {
        // The separator env's python INSIDE the guest. No default: a path baked in here is one
        // machine's home directory, and on every other machine it is a wrong path that runs.
        if (args['wsl-python'] === undefined || args['wsl-python'] === true) {
          throw new Error(verb + ': --wsl-python <the separator env python inside WSL> is required');
        }
        const py = String(args['wsl-python']);
        const wargs = ['-e', py, toWsl(script), ...argv.map((v) => (/^[A-Za-z]:[\\/]/.test(v) ? toWsl(v) : v))];
        console.log('[' + verb + '] wsl ' + wargs.join(' '));
        const code = await new Promise((res, rej) => { const c = spawn('wsl', wargs, { stdio: 'inherit' }); c.on('error', rej); c.on('close', res); });
        if (code !== 0) throw new Error(verb + ': exited ' + code);
      } else {
        await spawnTraining(resolveTrainingPython(args, verb), script, argv, path.dirname(script), verb);
      }
      const then = spec.then && spec.then(args);
      if (then) await spawnTraining(resolveTrainingPython(args, verb), path.join(root, ...then[0].split('/')), then[1], path.dirname(script), verb);
      const done = spec.done && spec.done(args);
      if (done && !fs.existsSync(path.resolve(String(done)))) throw new Error(verb + ': produced no ' + done + ' - it did NOT finish');
      if (done) console.log('[' + verb + '] -> ' + done);
    };
  }
  return verbs;
}

module.exports = { install, SPECS };
