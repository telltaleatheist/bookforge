/**
 * narration-clean-text.ts — the FAILSAFE door onto the narration text cleanup,
 * and the file gate that reads what it left behind.
 *
 * ── The ruling ──────────────────────────────────────────────────────────────
 *
 * Owen, 2026-09-05: *"the cleaning step can be done on an epub because the user
 * might forget it should be done at all, and they'll be asked to do it again. it
 * should replace the epub that's currently there if one already exists. if the
 * user deletes the epub and re-exports, the cleaning job will be lost. that's
 * the cost of doing it to an epub. the user can be informed of it. the bookforge
 * clean text action outside of foundry is a failsafe in case the user forgets
 * and just wants to get it done immediately. it won't be treated as the standard
 * method."*
 *
 * So there are two doors onto ONE pass, and only one of them is standard:
 *
 *   THE STANDARD METHOD — press **Clean text** in the hosted Foundry window. It
 *   is a ledger STEP on the document chain, so everything the user does after it
 *   carries the cleanup along, and every EPUB exported from at-or-under that step
 *   carries the stamp.
 *
 *   THE FAILSAFE — this file. It cleans a finished EPUB and REPLACES IT, for the
 *   user who forgot and wants it done now. A file remembers nothing about how it
 *   was made, so deleting the export and re-exporting from the project loses the
 *   cleanup. That is the cost, it is stated to the user before the run
 *   (`NARRATION_TEXT_FAILSAFE_NOTICE`, shared/processing/narration-text-notice.ts),
 *   and it is why this is a failsafe rather than a method.
 *
 * ── There is ONE implementation of the pass, and it is not here ─────────────
 *
 * Owen ruled on 2026-09-05 that the pass itself moves into the Foundry engine as
 * `foundry clean-text` — Foundry owns `NORMALIZER_VERSION` and
 * `PUNCTUATION_SPEC_VERSION` and is the source the training corpora vendor from.
 * BookForge USED to carry its own copy (`electron/narration-text-pass.ts`,
 * deleted with this change) because the engine had no way to clean an arbitrary
 * EPUB in place. Foundry 1.2.0 (`d6509e7`) shipped that door:
 *
 *   foundry clean-text --epub <in.epub> --out <out.epub>
 *                      --endpoint <url> --model <name>
 *
 * It cleans at TEXT-NODE level and preserves the container, the ids, the spine,
 * the file names, `dc:identifier`, every `data-bf-*` attribute and every unedited
 * byte by construction; the `bookforge:narration-text` OPF meta is its only
 * change to the package document. So this module is a SPAWN and nothing else,
 * and BookForge keeps only what reads the result.
 *
 * ── What is still BookForge's ───────────────────────────────────────────────
 *
 *   - the stamp shape and its parser (`electron/epub-processor.ts`);
 *   - {@link narrationTextGate} below — a FILE's own answer, which is what the
 *     render door and the CLI are handed;
 *   - `narrationTextReadiness` (electron/narration-text-readiness.ts) — a
 *     PROJECT's answer, out of the ledger;
 *   - the ledger row itself (`electron/processing-passes.ts`).
 *
 * The engine has no applied-passes model, so none of that could have gone with
 * the pass.
 */
import { promises as fs } from 'fs';
import * as path from 'path';

// ─────────────────────────────────────────────────────────────────────────────
// The command line
// ─────────────────────────────────────────────────────────────────────────────

/**
 * WHAT RAN A CLEANUP: the Crucible server, the model it resolved for the
 * `clean` act (or the one a person chose), and the endpoint the engine dialled.
 *
 * It replaces the settings this door used to read out of Foundry's
 * `app-settings.json` (`cleanTextModel`, `ollamaUrl`, `vllmUrl`, `llmServer`).
 * Every run has gone to a Crucible since 2026-09-15, which overrode both, so
 * those values described a run that never happened — and the result still
 * reported them, so the CLI said a book was "asked of qwen3.5:9b-q8_0" and the
 * ledger recorded `http://localhost:11434` for a cleanup Crucible ran. Owen,
 * 2026-12-05: *"nothing should use the 27b by name. it should request the
 * largest available model"*; a default model tag is the same defect.
 */
export interface CleanTextRan {
  /** The registered server's name. */
  server: string;
  /** The Crucible model id the engine was told to use. */
  model: string;
  /** `<engine>/v1/openai` — where the engine's requests went. */
  endpoint: string;
}

/**
 * THE COMMAND LINE THE CLEANUP RUNS.
 *
 * Exported so a keeper can read it without a binary. The endpoint is
 * `<url>/v1/openai` on the Crucible engine and the model is the Crucible id for
 * the `clean` act. `--model` is always sent: on a Crucible the model must equal
 * the resident id or the server answers 409 `model_not_resident` (PHASE2-LLM §5),
 * and naming it is what makes that 409 a statement about the choice.
 *
 * There is no `--server`: Foundry `646e8a1` (v1.3.0) deleted the second dialect
 * and the flag with it.
 *
 * The credential is NOT here and must never be: it travels in the spawn's
 * environment (`FOUNDRY_ENDPOINT_HEADERS`), because a command line is the most
 * copied thing a program has.
 */
export function cleanTextArgs(
  epubPath: string,
  outPath: string,
  crucible: { endpoint: string; model: string },
): string[] {
  /*
   * ── WHAT IT TAKES OUT: the Clean text box's default, spelled ─────────────────
   *
   * Owen, 2026-09-29: the cleanup removes printed references a narrator would not
   * read ("see table 3", "fig. 1-1", "[image]"), the model deciding each, behind a
   * box "that's automatically checked" (Foundry's Clean text dialog). This failsafe
   * door asks nothing, so it takes the box as it opens — ON — and says so on the
   * line rather than leaving it to the engine's default.
   */
  return [
    'clean-text',
    '--epub', epubPath,
    '--out', outPath,
    '--endpoint', crucible.endpoint,
    '--model', crucible.model,
    '--remove-references', 'on',
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// The receipt and the sidecars foundry writes beside --out
// ─────────────────────────────────────────────────────────────────────────────

/** One punctuation span the pass could read but was not allowed to apply. */
export interface PunctuationRefusal {
  key: string;
  file: string;
  find: string;
  replace: string;
  reason: string;
}

/** What `clean-text`'s punctuation stage did, out of `<out>.receipt.json`. */
export interface PunctuationStageRecord {
  spec: string;
  targetsChanged: number;
  spansApplied: number;
  counts: Record<string, number>;
  refused: PunctuationRefusal[];
}

/**
 * `<out>.receipt.json`, as the engine writes it (src/clean/epub.ts).
 *
 * Declared here against Foundry's published shape rather than inferred, for the
 * mount contract's reason: the two repositories do not compile against each
 * other, and a field renamed there must show up as a named refusal rather than
 * as an `undefined` in a ledger row.
 */
export interface CleanTextReceipt {
  normalizerVersion: string;
  punctuationSpec: string;
  model: string;
  at: string;
  /** The EPUB the engine read. */
  source: string;
  punctuation: PunctuationStageRecord;
  /**
   * One row per block, with every proposed edit and the verdict it got —
   * `NumberUnitRecord[]`, the shape `electron/tts-number-normalizer.ts` declares
   * and the engine's vendored copy still writes.
   */
  units: ReadonlyArray<{
    key: string;
    file: string;
    status: string;
    edits: ReadonlyArray<{ find: string; replace: string; status: string; editClass?: string }>;
  }>;
  /** Blocks left exactly as printed, each with the reason. */
  keptAsPrinted: string[];
  unitsAsked: number;
  unitsParseFailed: number;
}

/** Where the stamp sidecar lands. `cleanEpubStampPath`, src/clean/epub.ts. */
export function cleanTextStampSidecar(outPath: string): string {
  return `${path.resolve(outPath)}.stamp.json`;
}

/** Where the receipt lands. src/clean/epub.ts writes `${outPath}.receipt.json`. */
export function cleanTextReceiptPath(outPath: string): string {
  return `${path.resolve(outPath)}.receipt.json`;
}

/** Where the cost cache lands. `cleanEpubBankPath`, src/clean/epub.ts. */
export function cleanTextBankPath(outPath: string): string {
  return `${path.resolve(outPath)}.clean-bank.jsonl`;
}

// ─────────────────────────────────────────────────────────────────────────────
// The spawn
// ─────────────────────────────────────────────────────────────────────────────

export interface CleanTextEpubOptions {
  /** The finished EPUB to clean. Read, never written. */
  epubPath: string;
  /** Where the cleaned EPUB is written. Refused when it is `epubPath`. */
  outPath: string;
  /** Blocks done / blocks total, from the engine's own `clean-text: N/M` line. */
  onProgress?: (done: number, total: number, label: string) => void;
  signal?: AbortSignal;
  /**
   * A Crucible server BY NAME, when the caller has one — the CLI's
   * `--crucible-server`, a queue row's resolved venue.
   *
   * `undefined` means the caller did not say, and the routing record decides
   * (`decideWhereTextActRuns`). It does NOT mean "run locally": there is no
   * local text engine any more (docs/LEGACY-REMOVAL.md), so the act goes to a
   * Crucible server or is refused by name.
   */
  crucibleServer?: string;
  /**
   * Load the act's model on the chosen server before checking residency.
   *
   * The explicit door, never a default — a load evicts whatever is on that
   * card. Wired for the UI/queue gesture that means "load it first".
   */
  loadFirst?: boolean;
  /**
   * The model a person chose for this cleanup in the window that queued it
   * (Owen, 2026-10-25): a local id, proved resident, or `<upstream>/<model>`,
   * forwarded on that account. Absent is AUTOMATIC — the biggest chat model
   * that fits the server's card, up to 35B ({@link resolveCrucibleTextEngine}).
   */
  chosenModel?: string;
}

export interface CleanTextEpubResult {
  outPath: string;
  receipt: CleanTextReceipt;
  /** The stamp the engine wrote into `outPath`'s OPF, read back off the file. */
  stamp: import('./epub-processor.js').NarrationTextStamp;
  /** What ran it, for the log and the ledger. */
  ran: CleanTextRan;
}

/**
 * `clean-text: N/M` — the engine's block counter, and nothing else.
 *
 * The same pattern `foundry-host-queue.ts` already parses for a hosted `clean`
 * row (`parseFoundryProgressLine`), and it is deliberately narrow: `clean-text`
 * writes many other lines on the same prefix — refusals, the bank's line, its
 * final `N blocks, M changed, K edits refused in Ts` — and matching a count out
 * of any of them would draw a bar off a sentence.
 */
export function parseCleanTextProgress(line: string): { done: number; total: number } | null {
  const match = /^clean-text:\s+(\d+)\/(\d+)$/.exec(line.trim());
  if (match === null) return null;
  return { done: Number(match[1]), total: Number(match[2]) };
}

/**
 * Clean a finished EPUB through the engine, and hand back what it wrote.
 *
 * THIS FUNCTION WRITES `outPath` AND NOTHING ELSE. Replacing the export is the
 * caller's act, deliberately: it is the caller that knows which file the ledger
 * names, and a helper that renamed on its own behalf could land a cleaned book
 * over a file nobody asked about.
 *
 * A nonzero exit is thrown WITH THE ENGINE'S OWN STDERR in it. Its refusals are
 * written for a person — "this EPUB carries no foundry stamps, run
 * `foundry epub-stamp`" is the one a publisher's book gets — and paraphrasing
 * them here would cost the user the remedy.
 */
export async function cleanTextEpub(opts: CleanTextEpubOptions): Promise<CleanTextEpubResult> {
  const epubPath = path.resolve(opts.epubPath);
  const outPath = path.resolve(opts.outPath);

  // The engine refuses this too, and so does this side: the input is what a
  // second run would have to read, and a pass that consumed it would make its
  // own result impossible to check. Refused HERE so it costs no spawn.
  if (epubPath === outPath) {
    throw new Error(
      `The narration text cleanup was asked to write its result over the book it is reading `
      + `(${outPath}). The book it read is what every refusal in the receipt is measured against. `
      + 'Nothing was written.');
  }

  const { foundryEngineCommand, measureFoundryContext, runFoundry } = await import('./foundry-bridge.js');
  const { readNarrationTextStamp } = await import('./epub-processor.js');

  // No engine-version gate: the `--epub` failsafe door is in the engine vendored
  // with foundry-app, which is the only engine this app runs (2026-09-24,
  // electron/foundry-bridge.ts). `FOUNDRY_VERSION_FOR_CLEAN_TEXT_EPUB` went with
  // the downloaded one.


  /*
   * ── WHERE THE CLEANUP'S MODEL LIVES — the venue, decided before anything ──
   *
   * The `clean` act is one of the four text acts, and it takes the SAME routing
   * record the render does: the caller's named server, else the one legacy
   * switch, else the ranked list (electron/crucible/text-venue.ts). Decided
   * here, before the receipt is cleared and before anything is spawned, because
   * a refusal must cost no work.
   *
   * THERE IS NO OTHER ANSWER. `decideWhereTextActRuns` returns `where: 'crucible'`
   * or THROWS — `TextActVenue` has one member, and its own words are *"there are
   * no local text engines to fall back to: a text act runs on a Crucible server or
   * not at all."* So `crucible` below is never null, and the local-engine half of
   * this function (Foundry's settings endpoint, and BookForge's own text server
   * bracketed around the run) was DELETED on 2026-09-15 rather than left as a
   * branch nothing can reach.
   *
   * `electron/text-server.ts` itself STAYS. The CLI's clean-lines door
   * (`cli/clean-lines-step.js`) drives it directly rather than through here, and
   * `stopTextServer` is what main calls on quit. What died is this door's bracket,
   * not the server.
   */
  const {
    decideWhereTextActRuns, resolveCrucibleTextEngine, processTextVenueHost, withCrucibleTextActLease,
  } = await import('./crucible/text-venue.js');
  const venueHost = processTextVenueHost();
  const venue = await decideWhereTextActRuns(opts.crucibleServer, venueHost);
  const crucible = await resolveCrucibleTextEngine(
    'clean',
    venue.server,
    venueHost,
    // `spawn`: THIS door owns the spawn and hands `runFoundry` an explicit
    // `env` below, so the credential reaches that child and no other.
    {
      headerReach: 'spawn',
      ...(opts.loadFirst === true ? { loadFirst: true } : {}),
      ...(opts.chosenModel === undefined || opts.chosenModel === '' ? {} : { model: opts.chosenModel }),
    },
  );

  // A stale sidecar from a previous run at this name would be read back as this
  // run's receipt if the engine died before writing its own. Removed first, so
  // "the receipt is missing" is reachable and means what it says.
  await fs.rm(cleanTextReceiptPath(outPath), { force: true });
  await fs.rm(cleanTextStampSidecar(outPath), { force: true });
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  const args = cleanTextArgs(epubPath, outPath, { endpoint: crucible.endpoint, model: crucible.model });
  console.log(
    `[NARRATION-TEXT] ${[foundryEngineCommand().command, ...foundryEngineCommand().args].join(' ')} ${args.join(' ')} — `
    // The header map is rendered by the ONE function that can: the credential
    // is `Bearer ****<last 4>`. Nothing else in this file may print it.
    + `crucible "${crucible.server}" (${venue.because}), act ${crucible.act}, `
    + `headers ${crucible.maskedHeaders}`);

  /*
   * NOTHING IS STARTED OR STOPPED FOR THIS RUN, and there is no longer a branch
   * in which something would be.
   *
   * The arbiter and the text-server bracket that used to sit here existed
   * because Foundry never starts a server and BookForge's own had to be brought
   * up for it. A Crucible is a service that is already running, owned by nobody
   * here, and starting llama-server beside it would put two models on one card —
   * so the bracket was already inert on every Crucible run. Since
   * `decideWhereTextActRuns` has no other answer, "every run" is every run, and
   * the whole of it came out on 2026-09-15: the lazy `require('./text-server.js')`,
   * `textServerRoute`, `ensureTextServer`, the `bracketed` flag and the
   * `noteTextQueueBusy`/`noteTextQueueIdle` pair.
   *
   * What went with it, and is not owed anywhere else: `keepWarmMinutes` was read
   * ONLY by the idle note, and the queue-busy signal it raised was about a card
   * this run does not touch.
   */
  console.log(
    `[NARRATION-TEXT] [crucible] the ${crucible.act} act runs on "${crucible.server}" `
    + `(${crucible.endpoint}); BookForge starts and stops nothing for this run.`);

  /*
   * ── ONE LEASE FOR THE WHOLE CLEAN ───────────────────────────────────────
   *
   * Owen, 2026-09-14: *"Models should always be unloaded when we're done with
   * them. Every time."* A Crucible now unloads the resident model the moment no
   * job, no lease, no streaming session and no chat hold it — and this engine's
   * work arrives there as hundreds of ordinary chat completions, each of which
   * holds nothing. Without the lease the model would be unloaded and reloaded
   * between blocks of one book. It is taken around THIS spawn because this spawn
   * is exactly the span in which this app intends more requests.
   *
   * Unconditional since 2026-09-15. It used to be the second arm of a ternary
   * whose first arm was a local run that leased nothing; there is no local run.
   */
  const spawnEngine = (): ReturnType<typeof runFoundry> => runFoundry(args, {
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    /*
     * THE CREDENTIAL, ON THIS CHILD AND NO OTHER. `runFoundry` merges this
     * over the inherited environment for one spawn, which is the contract's
     * "stripped from the environment of any child that does not need it"
     * made mechanical (crucible docs/PHASE7-LANES.md §7.1(B)).
     */
    env: crucible.env,
    onProgress: (line) => {
      const counted = parseCleanTextProgress(line);
      if (counted !== null) {
        opts.onProgress?.(counted.done, counted.total, 'Cleaning the text');
        return;
      }
      // Everything else the engine says goes to the log verbatim: its refusals
      // name a block and a reason, and summarising them here would lose the one
      // thing a person reviewing a cleanup needs.
      console.log(`[NARRATION-TEXT] ${line}`);
    },
  });
  /*
   * ── THE CONTEXT THIS BOOK NEEDS, MEASURED BEFORE THE MODEL LOADS ──────────
   *
   * Owen, 2026-11-12: "measure every time. We don't need 16k if the paragraphs
   * are all small. This should apply to Bookforge as well." The engine plans
   * this exact run with `--measure-context` (writing nothing, asking no server)
   * and the session asks Crucible to load the model at that context. A book the
   * rules finish alone states none.
   */
  opts.onProgress?.(0, 0, 'Measuring the context this book needs');
  const contextTokens = await measureFoundryContext(args, {
    env: crucible.env,
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  });
  console.log(contextTokens === undefined
    ? '[NARRATION-TEXT] the rules settle every block, so the session states no context'
    : `[NARRATION-TEXT] the largest request needs ${contextTokens} tokens; the model loads at that`);
  const result = await withCrucibleTextActLease(crucible, spawnEngine, contextTokens);

  if (result.code !== 0) {
    throw new Error(
      `foundry clean-text exited ${result.code} and cleaned nothing. What it said:\n`
      + `${(result.stderr || result.stdout).trim()}`);
  }

  const receiptPath = cleanTextReceiptPath(outPath);
  let receipt: CleanTextReceipt;
  try {
    receipt = JSON.parse(await fs.readFile(receiptPath, 'utf8')) as CleanTextReceipt;
  } catch (err) {
    throw new Error(
      `foundry clean-text reported success and its receipt at ${receiptPath} cannot be read `
      + `(${(err as Error).message}). The receipt is what the ledger row is written from, so `
      + 'nothing is recorded for a run nobody can review.');
  }
  if (typeof receipt.normalizerVersion !== 'string'
    || typeof receipt.punctuationSpec !== 'string'
    || typeof receipt.punctuation !== 'object' || receipt.punctuation === null) {
    throw new Error(
      `foundry clean-text's receipt at ${receiptPath} does not carry the versions and the `
      + 'punctuation record this app records a cleanup by. The engine\'s receipt shape has moved; '
      + 'read foundry\'s src/clean/epub.ts and electron/narration-clean-text.ts together.');
  }

  // THE OPF STAMP, READ BACK OFF THE FILE the engine actually wrote, not off the
  // sidecar beside it. The sidecar is informational (its positions are the
  // archive's own); the OPF meta is what every consumer downstream reads, and
  // this is where a field renamed on the far side of the seam becomes a named
  // failure rather than a book that reads `stale` forever.
  const stamp = await readNarrationTextStamp(outPath);
  if (stamp === null) {
    throw new Error(
      `foundry clean-text wrote ${outPath} and it carries no bookforge:narration-text stamp. `
      + 'The stamp is the whole of what makes the cleanup persist; a book without one would be '
      + 'offered for cleaning again forever.');
  }

  return {
    outPath, receipt, stamp,
    ran: { server: crucible.server, model: crucible.model, endpoint: crucible.endpoint },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The gate — what a consumer asks of a book before it narrates it
// ─────────────────────────────────────────────────────────────────────────────

/** Why a book may not be narrated yet, or null when it may. */
export type NarrationTextGate =
  | {
    ok: true;
    stamp: {
      normalizerVersion: string;
      punctuationSpec: string;
      model: string;
      /**
       * How many spans the pass could not reach. NOT a refusal — a refused span
       * is a permanent property of that markup and re-running would refuse it
       * again — but a fact every consumer should be able to see rather than
       * infer from a book that reads as clean.
       */
      punctuationRefused: number;
    };
  }
  | { ok: false; state: 'missing' | 'stale'; reason: string };

/**
 * Has this book been through the narration text cleanup, at the versions this
 * build reads text by?
 *
 * The stamp on the file, and nothing else. The ledger says a pass ran on a
 * PROJECT; the render door is handed a FILE — by the queue, by the CLI, by a
 * batch chain on another machine — and the file has to be able to answer for
 * itself.
 *
 * A stamp from an older version is 'stale' and not 'missing', and the difference
 * is the whole of the message: "run it" and "run it again" are different
 * instructions to a user who believes they already did.
 *
 * MOVED HERE from the deleted `electron/narration-text-pass.ts` unchanged. It
 * reads `NORMALIZER_VERSION` and `PUNCTUATION_SPEC_VERSION` out of the two
 * vendored modules that stayed in this repository, which are pinned against
 * Foundry's own copies by `tools/test-foundry-clean-text-vendor.js` — so the
 * versions this gate demands are the versions the engine stamps.
 */
export async function narrationTextGate(bookPath: string): Promise<NarrationTextGate> {
  const { NARRATION_TEXT_STAMP_VERSION, readNarrationTextStamp } =
    await import('./epub-processor.js');
  const { NORMALIZER_VERSION } = await import('./tts-number-normalizer.js');
  const { PUNCTUATION_SPEC_VERSION } = await import('./tts-punctuation.js');
  const book = path.basename(bookPath);
  // A MALFORMED STAMP IS A STALE ONE, not an exception. The reader throws with a
  // precise sentence about the damage — which is right for a reader — but this
  // is a GATE, and a gate that propagates a raw exception out of
  // `prepareNarrationInput` gives the user a stack trace where the actionable
  // sentence belongs (the adversarial review, 2026-09-04). The damage is kept in
  // the reason, so nothing is hidden.
  let stamp;
  try {
    stamp = await readNarrationTextStamp(bookPath);
  } catch (err) {
    return {
      ok: false,
      state: 'stale',
      reason: `${book} carries a narration-text stamp this build cannot read — `
        + `${(err as Error).message} Press "Clean text…" on this book’s version row to clean it again.`,
    };
  }
  if (stamp === null) {
    return {
      ok: false,
      state: 'missing',
      reason: `${book} has not been through the narration text cleanup, so its punctuation is `
        + 'whatever the book printed and its numbers are still digits. '
        + 'Press "Clean text…" on this book’s version row first — it is the step that makes the text the voice reads.',
    };
  }
  if (stamp.stampVersion !== NARRATION_TEXT_STAMP_VERSION) {
    return {
      ok: false,
      state: 'stale',
      reason: `${book} carries a narration-text stamp of shape ${stamp.stampVersion}; this build `
        + `writes shape ${NARRATION_TEXT_STAMP_VERSION}, in which a reading has to be a reading `
        + 'of the token it replaced. Run "Clean text…" on this version row again.',
    };
  }
  if (stamp.normalizerVersion !== NORMALIZER_VERSION
    || stamp.punctuationSpec !== PUNCTUATION_SPEC_VERSION) {
    return {
      ok: false,
      state: 'stale',
      reason: `${book} was cleaned by an older narration text pass `
        + `(${stamp.normalizerVersion}/${stamp.punctuationSpec}; this build runs `
        + `${NORMALIZER_VERSION}/${PUNCTUATION_SPEC_VERSION}), so parts of it would be narrated by `
        + 'rules this build no longer uses. Press "Clean text…" on this book’s version row to '
        + 'clean it again.',
    };
  }
  return {
    ok: true,
    stamp: {
      normalizerVersion: stamp.normalizerVersion,
      punctuationSpec: stamp.punctuationSpec,
      model: stamp.model,
      punctuationRefused: stamp.punctuationRefused,
    },
  };
}
