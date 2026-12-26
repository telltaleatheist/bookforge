/**
 * foundry-host-queue — BookForge's queue, offered to the hosted Foundry window.
 *
 * ── The ruling ──────────────────────────────────────────────────────────────
 *
 * Owen, 2026-08-18: *"we need to centralize the queue in bookforge. foundry has
 * their own queue but things shouldnt be queued in foundry's queue from within
 * bookforge. we need to centralize the queue."*
 *
 * He had pressed Read on two books in the hosted window, looked in BookForge's
 * queue, and found it empty. It was empty correctly — the work was in Foundry's
 * queue — and one of the two books then sat HELD in a list he was not looking at
 * and evaporated on the next restart, because that list is in memory with no
 * store behind it.
 *
 * ── What crosses, and what does not ─────────────────────────────────────────
 *
 * SCHEDULING CROSSES. EXECUTION DOES NOT. Foundry's runner writes the ledger,
 * fills the bank, rotates the working tree and announces export landings; this
 * side reimplementing any of that is two copies of one truth waiting to disagree.
 * So Foundry hands us the request, we mint the row and decide when, and we call
 * back into `runJob` when its turn comes.
 *
 * ONLY WHAT A PERSON PRESSED IN THE HOSTED WINDOW CROSSES. Work the HOST itself
 * ordered through the mount seam stays on Foundry's internal path, and that line
 * is not a nicety — it is a deadlock this design would otherwise build. Foundry's
 * `exportEpubFromStep` (the call our own Narrate makes to auto-mint an EPUB)
 * ENQUEUES, and awaits its own queue's settle. Route that into our queue and our
 * scheduler is asked to schedule work while inside a call it is itself awaiting;
 * on one gpu resource that is a hard hang. Their agent caught it, and their rule
 * is the fix: by calling them we have already made the scheduling decision, so
 * that export is not "queued in Foundry's queue from within BookForge", it is
 * BookForge's own act being executed. Owen's sentence stays literally true and
 * the loop cannot form. (Agreed on the channel, 2026-08-18, their seq 25.)
 *
 * ── The shapes below are THEIRS, re-declared ────────────────────────────────
 *
 * `foundry-host-nodes.ts` and `foundry-host-status.ts` set the house rule: the
 * published spellings from `foundry-app/shared/types.ts` are written out here
 * rather than imported, so a change on their side is a compile error in a file
 * whose comments say what the field meant, instead of a silent retype.
 */
import * as path from 'node:path';

import {
  appendStep as engineAppendStep,
  cancel as engineCancel,
  enqueue as engineEnqueue,
  onAfterPump,
  onQueueChanged,
  removeStep as engineRemoveStep,
  subtreeSettled as engineSubtreeSettled,
  snapshot,
  start as engineStart,
} from './queue-engine';
import { TERMINAL_STEP_STATUSES } from '../shared/queue/engine-types';
import { GUIDE_CHOICE } from '../shared/pronunciation-guide';
import { appliedStepInfo } from './pronunciation-applied';
import { getFoundryLogger } from './rolling-logger';
import { stepFailure } from './queue-steps/runtime';
import type { QueueJob, QueueStep } from '../shared/queue/engine-types';

// ─────────────────────────────────────────────────────────────────────────────
// Foundry's published shapes (foundry-app/shared/types.ts)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `ConversionKind | 'read' | 'env-install' | 'translate' | 'simplify' | 'clean'
 * | 'mint' | 'analysis'`, minus the ones no press in the hosted window sends us.
 *
 * ── `simplify` AND `clean` ARE THE 2026-09-05 SPLIT ─────────────────────────
 *
 * A simplify used to arrive here as `kind: 'translate'` wearing a `rewrite`, and
 * `labelFor` sniffed the field to name the row. Owen ended that on their side —
 * *"it isnt a translate job. naming it translate is deceptive … translate,
 * simplify, and cleanup are all three similar steps"* — so a simplify pressed in
 * a hosted window now sends `kind: 'simplify'` and a narration cleanup sends
 * `kind: 'clean'` (foundry 9f4ee4e; docs/BOOKFORGE-HANDOFF.md, that day's note,
 * which calls the re-vendor REQUIRED rather than recommended for exactly this).
 *
 * A KIND THIS SIDE DOES NOT KNOW IS NOT A CRASH, it is a row that labels itself
 * badly and contends for the wrong pool — which is why both members are added
 * here, in `resourceFor` (queue-steps/foundry-job.ts) and in `labelFor` together.
 *
 * `mint` is theirs and is NOT here: it is not routed across the host queue. The
 * list is what we have seen pressed, and a kind arriving that is not in it is a
 * compile error the day somebody wires it, which is the loud failure this house
 * rule exists for.
 *
 * `analysis-rank` and `analysis` ARRIVED 2026-10-30, as a pair (the ranking, then
 * the check with the ranking's id as its `after`), when Foundry stopped graying
 * Analysis out in a hosted window. They are GPU rows (`resourceFor`), the ranking
 * on the decide class and the check on the analysis class (`crucibleClass`),
 * labelled in `labelFor`; their product is their `outputPath` (the rank file, the
 * report), so `productOf` needs nothing.
 */
export type FoundryJobKind =
  'epub' | 'txt' | 'pdf' | 'read' | 'translate' | 'simplify' | 'clean' | 'clean-triage'
  | 'analysis-rank' | 'analysis';

/**
 * THE THREE TEXT PASSES, as one question — their `isTextPassRequest`.
 *
 * All three write ONE FILE OF PER-BLOCK ANSWERS and no document: a translation,
 * a rewrite and a narration cleanup each produce a records file, and that file
 * is the row's product, its identity and what two rows would collide over. So
 * every place this side asks "what does this job make" asks the family rather
 * than the translation — `productOf` below is where that mattered first.
 */
function isTextPass(kind: FoundryJobKind): boolean {
  return kind === 'translate' || kind === 'simplify' || kind === 'clean';
}

/*
 * NO ENGINE VERSION FLOORS (2026-09-24). Three stood here —
 * `FOUNDRY_VERSION_FOR_CLEAN_TEXT` (1.1.0), `…_CLEAN_TEXT_EPUB` (1.2.0) and
 * `…_CLEAN_TRIAGE` (2.1.0) — each refusing a row whose command the DOWNLOADED
 * engine might not have. The engine is vendored with foundry-app now
 * (electron/foundry-bridge.ts), so it has every command the vendored Foundry
 * schedules, by construction; a floor could only refuse work it can do.
 */

/**
 * ── THE HOSTED CRUCIBLE TEXT ACT: WHO PLACES IT, AND THE ONE THING WE CHECK ─
 *
 * The refusal that stood here (`hostedCrucibleTextActNotVendored`, the
 * `hosted_placement_not_vendored` code) is DELETED, and this block is what
 * replaced it — a deletion with no note is how the next person re-derives the
 * wrong thing.
 *
 * It waited on exactly one property of the VENDORED SUBTREE: that the hosted
 * window could not resolve a Crucible credential, so an act could be composed
 * neither here nor there. Foundry fixed their half at `e096734` and the
 * re-vendor of 2026-09-15 brought it in at `4e0a4cb`. Hosted,
 * `crucibleServers()` now asks `FoundryHost.servers()`, `computeSlots()`
 * DERIVES the slot list from that one registry, and
 * `crucible-dispatch.ts placeOnCrucible` does the whole act: `GET /v1/capability`
 * for the model, `GET /v1/models` and a `load-model` job for residency, the
 * model LEASE, the header map carrying `X-Crucible-Act`, the OpenAI base, and
 * the spawn with `extraEnv`.
 *
 * **SO BOOKFORGE COMPOSES NOTHING ON THIS PATH.** Two composers of one
 * credential is the defect the old refusal existed to avoid, and it stays
 * avoided by this side not doing it: the hosted step no longer resolves a text
 * engine, no longer writes `model`/`ollama` onto the request, and opens no
 * session (crucible opens ONE at a time per server, and Foundry's is the one).
 *
 * ── WHAT BOOKFORGE STILL OWES: THE NAME ───────────────────────────────────
 *
 * The scheduler picks the machine — this app's half of the division (crucible
 * `docs/ARCHITECTURE.md`: the client knows the ORDER and the SERVER, Crucible
 * knows the ENGINE) — and it crosses as {@link FoundryRunJobOptions.waitFor},
 * which their `placedBy` takes VERBATIM and their `slotNamed` then matches
 * **case-sensitively and exactly** against the derived slot list.
 *
 * A name that does not match is, over there, a `wait` — and a detached
 * `runJob` holds no pump slot to give up, so `placeRun`'s `for(;;)` retries it
 * with a backoff FOR EVER and the promise never settles. That is the one hosted
 * failure mode this side can see coming, so it is refused here instead, BY
 * NAME, before the row is handed over.
 *
 * IT IS THE ONLY ONE LEFT. Every other hosted park this seam found is closed on
 * Foundry's side at `1ce539a`: a wait now carries `standing`, required at every
 * site, and a pinned slot that answers with a standing one REFUSES with the
 * server's own reason (a disabled or empty capability row, an unconfigured
 * upstream, either orchestrator refusal). A slot missing from the list stays
 * TRANSIENT by their deliberate choice — correct for a row sitting in their
 * pump, fatal for a detached `runJob` — so this check covers that and nothing
 * else.
 *
 * It is not a second registry and not a second opinion: it is a read of the
 * SAME snapshot this app hands the window through `FoundryHost.servers()`
 * (`electron/crucible/host-registry.ts`), asked one moment earlier. If that
 * read says the window will not be offered this server, the act cannot be
 * placed there, and a refusal is the honest outcome.
 */
export function hostedCrucibleServerNotOffered(
  act: string,
  server: string,
  offered: readonly string[],
  why: string,
): string {
  return (
    `This ${act} was routed to the Crucible server "${server}", and the hosted Foundry window `
    + `will not be offered that server: ${why} `
    + `${offered.length === 0
      ? 'BookForge is offering it no servers at all.'
      : `It is offering these, exactly as spelled: ${offered.join(', ')}.`} `
    + 'That window matches the name it is given against that list EXACTLY — same case, no '
    + 'trimming — and a name it cannot match parks the job for ever rather than failing it, '
    + 'which is why this is refused here instead. Nothing ran, nothing was sent '
    + 'unauthenticated and no model was loaded. Enable or add that server in '
    + 'Settings → Crucible Servers, or queue this act for one of the servers listed above.'
  );
}

/** Their `JobState`. `waiting` has no spelling there, so ours maps onto `queued`. */
export type FoundryJobState = 'held' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/**
 * A request, stored VERBATIM and never normalised on the way in.
 *
 * Foundry composes it from facts this side does not have — the workspace plan,
 * the readings path, the step id minted for a branching re-read — so a field
 * this engine helpfully filled in would be a decision taken by the wrong
 * process. Indexed rather than fully enumerated for the same reason: their
 * request grows fields (it grew `stepId`), and a row that dropped one on the
 * way through would be a run configured by omission.
 */
export interface FoundryJobRequest {
  kind: FoundryJobKind;
  inputPath: string;
  /** Present on a read: the bank this job fills, and its identity. */
  readingsPath?: string;
  /** Present on a rendering: the file it writes. */
  outputPath?: string;
  /**
   * Present on any of the THREE TEXT PASSES — translate, simplify, clean: the
   * one file of per-block answers the run writes, which is its product and its
   * identity. A `clean` names no `outputPath` at all; this is the only thing it
   * makes, and `--stamp` is a receipt the EPUB carries rather than a second
   * product (their `CleanRequest`, foundry-app/shared/types.ts).
   */
  recordsPath?: string;
  /**
   * THE CHAIN, as Foundry composes it onto a row that has not landed yet
   * (Owen's ruling, 2026-09-07: "a grayed out step ... I should be able to run
   * jobs against the grayed out row ... if that item is removed from the queue,
   * anything under it also disappears"). Foundry sets `after` to the ROW ID of
   * the pending row this request follows; `enqueue` appends the step to THAT
   * row's run, under it, so it waits on the row, runs when it lands, and is
   * cancelled or removed with it — the engine's own lineage, nothing invented.
   * `stepId` is the FUTURE ledger step id a text pass mints at press (its
   * pending node wears it); `forStep` is an export's step. All three are copied
   * onto the row verbatim, because Foundry's tree reads rows and nothing else.
   */
  after?: string;
  stepId?: string;
  forStep?: string;
  /**
   * The two facts a PROMISED card's wording needs (foundry@88029f7, "chain
   * anything"): a translation's target language and a rewrite's mode. Copied
   * onto the row as `into` / `mode`; a host that did not would draw the plainer
   * Wave 56 card, and Foundry says so in its own declaration.
   */
  to?: string;
  rewrite?: string;
  [field: string]: unknown;
}

/**
 * Their `JobProgress` (foundry-app/shared/types.ts), mirrored FIELD FOR FIELD.
 *
 * It was `{done?, total?, message?, note?}` here — a shape I invented, which
 * their shelf has never read. Their shelf interpolates `progress.page` and
 * `progress.total`, so a healthy read drew "Reading undefined / undefined
 * pages" (Owen, 2026-08-20) from a row that was, on this side, working
 * perfectly.
 *
 * ALL THREE FIELDS ARE REQUIRED because they are required there. A partial
 * progress is not a weaker statement, it is the undefined again.
 */
export interface FoundryJobProgress {
  /**
   * A count of finished things out of a known total — pages on a read or a
   * rendering, BLOCKS on a translate or a cleanup, which is why `phase` travels
   * with it.
   */
  page: number;
  total: number;
  phase: 'render' | 'read' | 'translate' | 'clean' | 'triage' | 'rank' | 'verify';
}

/** Their `Job` (`FoundryJobRow = Job`), as their shelf draws it. */
export interface FoundryJobRow {
  id: string;
  inputPath: string;
  outputPath: string;
  kind: FoundryJobKind;
  state: FoundryJobState;
  progress: FoundryJobProgress | null;
  title?: string;
  error?: string;
  /** The last line the engine wrote — the job log, one line deep. */
  message?: string;
  /**
   * The last thing the engine said that was NOT a count, cleared the moment a
   * count arrives. Their field, their semantics: it is what tells a person
   * watching a frozen fraction that the engine is talking, not wedged — and a
   * person who believes a job is hung kills it.
   */
  note?: string | null;
  /**
   * THE HOLDER'S OWN SENTENCE, when this row was refused by one rather than
   * broken — Contract 2 of the 2026-09-20 bug hunt.
   *
   * Foundry opens its own Crucible queue session (`crucible-dispatch.ts`), so a
   * `409 server_busy` / `409 session_open` over there arrives on this side as a row
   * in state `failed` carrying prose. Every module that calls OUR bridges
   * already parks on a held card (`busyLineOf`, A5, 2026-09-19); this seam
   * crosses a process boundary as a string and kept the old behaviour, so a
   * hosted Foundry act that met a busy card turned RED in *Needs you* and
   * waited for a Retry press for something nobody did wrong (Q4).
   *
   * Set on the FOUNDRY side (PK5) and simply absent until then, which is the
   * behaviour this build already had. Read in one place — see
   * {@link foundryRowFailure}.
   */
  busyLine?: string;
  parentStep?: string | null;
  /** Their field: an export that is one step's own book (`GenerateRequest.forStep`). */
  forStep?: string;
  /**
   * THE CHAIN, read back off the row — see `FoundryJobRequest.after`. A pending
   * node in Foundry's tree IS a row: `mints` is the ledger step id this row's
   * work will land under (a text pass), `after` the row it waits on. Absent when
   * the request carried neither; never derived here.
   */
  mints?: string;
  after?: string;
  /** Their fields (foundry@88029f7): the promised card says "Translated into
   *  German" / "Simplified — plain terms" off these, never off the title. */
  into?: string;
  mode?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface FoundryRunJobOptions {
  parentStep: string | null;
  signal: AbortSignal;
  /**
   * THE CARD THIS ROW WAS ADMITTED TO — a Crucible server's name, exactly as
   * `FoundryHost.servers()` spells it, or NULL for an act that does not travel.
   *
   * ── It was `waitFor`, and the word was the defect (PK6) ──────────────────
   *
   * `waitFor` was a PREFERENCE over there: the placement was free to re-decide,
   * and with nothing named it fell through to the vendored window's own
   * `newJobsWaitFor` — a machine chosen on a screen nobody opened, which on
   * 2026-09-18 put a read on one engine while this bench drew it on another.
   * A VENUE is a decision already taken. This engine polled the server, reserved
   * the row's lease and charged the slot before the call (§G rulings 7 and 9), so
   * the runner places THERE and takes no second opinion.
   *
   * ── `null` IS A STATED ANSWER, NOT AN ABSENCE ────────────────────────────
   *
   * A rendering does not travel (`foundryJobStep.machines()` says `local` via
   * `resourceFor`), so there is no machine for this side to name and the window's
   * own default is the right one. That is a FACT ABOUT THE KIND and it is stated,
   * because "this does not travel" and "I forgot to say" must not look the same
   * at the seam — which is exactly how a choice made on one screen came to be
   * answered by a setting on another.
   */
  venue: { server: string } | null;
  /**
   * EVERY LINE THE ENGINE WRITES, AS A STRING. Not a parsed object.
   *
   * Their declaration is `onProgress?: (line: string) => void`
   * (foundry-app/electron/job-queue.ts) and it always was. Mine said it handed
   * over a `FoundryJobProgress`, so `progress.done` read `undefined` off a
   * string on every line, `total > 0` never became true, and no hosted read
   * reported a count, a bar or a note from the day the seam landed until
   * 2026-08-21. Foundry answered the question I asked about their engine by
   * quoting their own signature back at me.
   *
   * DECLARED AS A PROPERTY, NOT A METHOD, and that is the part that keeps it
   * fixed: method syntax is checked BIVARIANTLY, so a `(line: string) => void`
   * assigned where a `(p: FoundryJobProgress) => void` is declared typechecks
   * clean. Property syntax under strictFunctionTypes refuses it at the seam
   * mount, which is where the mirror is actually crossed.
   */
  onProgress: (line: string) => void;
  /**
   * THE SAME LINES AGAIN, FOR THE LOG — and it is not a duplicate of the one
   * above.
   *
   * `onProgress` is this app's PARSER: it reads counts out of the line and draws
   * a bar, and a parser has bugs. `onLine` is the copy that goes to a FILE, and
   * Foundry calls it in the parser's own `finally` — so a reporter that throws
   * cannot cost the log the line that explains the failure, which is the shape of
   * the night that left `grep -c '[job]'` answering 0 over every log (P5/F7).
   */
  onLine: (line: string) => void;
  /**
   * WHERE THE RUN WAS PLACED, once, BEFORE the engine is spawned.
   *
   * Foundry opens its own Crucible queue session (`crucible-dispatch.ts`) and
   * until PK6 recorded its claim nowhere this side could read — so a hard kill
   * left the machine held by a process that no longer existed, and the startup
   * sweep, which reads this app's own in-flight ledger, had nothing to find (P8). This is the hook that
   * closes it: `foundry-job.ts` writes the placement into that same ledger and
   * settles it when the outcome arrives.
   */
  onPlaced: (placement: FoundryRunPlacement) => void;
  /**
   * THE BOOK GLOSSARY'S READINGS, for a cleanup or its triage — a
   * `fixed-readings/v1` file this app decided before the run
   * (`electron/narration-glossary.ts`). Their `RunOptions.fixedReadings`: put on
   * the run's own copy of the request and spelled `--fixed-readings`, so the
   * model is never shown a form the whole book already decided. Absent for every
   * other kind, which the runner refuses by name if handed one.
   */
  fixedReadings?: string;
}

/** What {@link FoundryRunJobOptions.onPlaced} carries. Their `RunPlacement`. */
export interface FoundryRunPlacement {
  /** The slot's name, or `''` for a run that was never placed on a machine. */
  server: string;
  /** The model the placement selected, or `''` for a run that meets none. */
  model: string;
  /** The Crucible queue-session id the run holds, or null when it holds none. */
  sessionId: string | null;
  /** Blocks in flight the engine was told to keep. Ruling 4's four, normally. */
  concurrency: number;
}

/**
 * What the mount must offer for a row of ours to be runnable at all.
 *
 * IT RESOLVES WITH THE SETTLED ROW, not with a result of our own devising, and
 * that was Foundry's correction mid-build (channel, 2026-08-19). My first written
 * signature returned `{ok:true} | {ok:false, error}` — two arms for an outcome
 * their `JobState` spells in three. CANCELLED IS NOT FAILED: somebody spent GPU
 * and took it back deliberately, and nothing went wrong. Collapsed into `ok:false`
 * it arrives here indistinguishable from a crash, lands the step as `failed`
 * wearing an error for something nobody did, and — because `retry()` resets
 * failed steps — leaves the scheduler free to restart work the user just stopped.
 *
 * The row already carries `state` and `error`, and it is the same object the rows
 * push carries, so there is ONE description of what happened rather than two that
 * can drift.
 */
export type FoundryRunner =
  (request: FoundryJobRequest, opts: FoundryRunJobOptions) => Promise<FoundryRunOutcome>;

/**
 * WHAT ONE HOSTED RUN ENDED AS — their `RunOutcome`, mirrored arm for arm.
 *
 * ── Why a typed outcome replaced "the settled row" (PK6) ──────────────────
 *
 * The row said `done | failed | cancelled` and said everything else in PROSE, in
 * `error`. Two things this scheduler has to act on were therefore only readable
 * by parsing a sentence:
 *
 *   A CARD THAT IS MERELY BUSY. Foundry holds its own claim on the machine, so a
 *   `409 server_busy` (then `409 leased`, now a session) arrived here as a `failed` row carrying
 *   words — and a row that should have parked and retried itself turned RED in
 *   *Needs you*, waiting for a person to press Retry for something nobody did
 *   wrong (Q4). Contract 2 of the hunt: this is that answer, typed.
 *
 *   THE ENGINE'S LAST WORDS. `row.error` is one overwrite from gone — a
 *   resumable Stop clears it (P6) — so the stderr travels beside the row, for
 *   the log rather than for the row.
 *
 * `wait` CARRIES NO ROW, because nothing ran: no engine, no lease, no product.
 * `standing` is Foundry's own word for a wait only a person can clear (a server
 * switched off, a class that card cannot serve), and it is still a wait — this
 * engine parks and the reach sweep re-asks.
 *
 * CANCELLED IS NOT FAILED, which is the distinction the row carried and this
 * keeps: somebody spent GPU and took it back, and filing that as a failure is
 * how `retry()` restarts work a person just stopped.
 *
 * `parked` IS NOT FAILED EITHER, and it is the fifth arm (Foundry 753dca8,
 * 2026-09-21). The engine RAN — unlike a `wait`, which never reached a card —
 * met the model server's weather, retried it through its own stated budget and
 * exited `ENGINE_PARKED_EXIT` (75, EX_TEMPFAIL) with every page it read banked
 * in the readings file. It carries no row for the reason `wait` carries none:
 * nothing LANDED. What it carries is the engine's own sentence, which names the
 * endpoint and the page and says the resume is free.
 *
 * The defect that bought this arm, measured: on 2026-09-21 page 32 of 329 of
 * *Everyday Denazification* came back `502 ReadError` from a proxy over a stale
 * socket. Foundry ended the run, the queue read the non-zero exit as `failed`,
 * the dispatcher's settle handed the Crucible lease back, Crucible unloaded
 * dots-ocr under the eleven pages still in flight beside the failing worker, and
 * the row turned red in *Needs you* for a socket that was answering again a
 * minute later.
 */
export type FoundryRunOutcome =
  | { outcome: 'done'; row: FoundryJobRow }
  | { outcome: 'failed'; row: FoundryJobRow; error: string; stderrTail: string }
  | { outcome: 'wait'; busyLine: string; standing: boolean }
  | { outcome: 'cancelled'; row: FoundryJobRow }
  | {
    outcome: 'parked';
    /**
     * The engine's own park sentence — the endpoint, the page, and that the
     * banked pages make the resume free. This is what the row wears while it
     * waits, because the engine knows more about why it stopped than we do.
     */
    reason: string;
    /** The last of the engine's stderr, for the log: every weather line before the park. */
    stderrTail: string;
  };

// ─────────────────────────────────────────────────────────────────────────────
// The seam, injected
// ─────────────────────────────────────────────────────────────────────────────

/*
 * INJECTED RATHER THAN IMPORTED, on `setGpuHolderProbe`'s precedent in the engine
 * itself. The mount is loaded by main and cannot be reached from here without a
 * cycle; handing the three functions in at mount time keeps this module testable
 * and keeps main the one place that knows where the subtree sits.
 */
let runner: FoundryRunner | null = null;
let pushRows: ((projectDir: string, rows: readonly FoundryJobRow[]) => void) | null = null;
let sayDrained: (() => void) | null = null;
let formsLister: FoundryFormsLister | null = null;
let formsAtLister: FoundryFormsAtLister | null = null;
let guideAhead: GuideAhead | null = null;
let adjustAfter: AdjustAfter | null = null;

/**
 * APPLY A STEP'S GUIDE TO A CLEANUP OF IT, once that cleanup lands (Owen, 2026-11-02:
 * the guide and the cleanup are one step, and the corrections are a step of their own
 * under the cleaned text). main's `queueAdjustAfterCleanup`: plans the readings pass
 * against the cleanup's PROMISED step `cleanStep` (the ledger id it will land as) and
 * files it under the cleanup's row `under`, so it waits for the cleanup and goes
 * with it. Asynchronous — planning reads the project — so the row is minted first and
 * the pass follows; the cleanup asks `adjustPlanned` before it decides.
 */
export type AdjustAfter = (
  projectDir: string, guide: string, cleanStep: string, under: { jobId: string; stepId: string },
) => Promise<void>;

/** A cleanup row's adjust still being planned, by the row's id. */
const adjustPlans = new Map<string, Promise<void>>();

/**
 * THE PLANNING OF THE ADJUST BEHIND CLEANUP ROW `stepId`, while it is under way. A
 * cleanup that finds none is either planned already (its adjust is a child row) or
 * never had one, and reads its children to tell which.
 */
export function adjustPlanned(stepId: string): Promise<void> | undefined {
  return adjustPlans.get(stepId);
}

/**
 * THE STEP WHOSE GUIDE IS APPLIED AFTER THIS REQUEST, or null: a cleanup (not its
 * check, not a readings pass) the modal sent with a guide choice other than "without",
 * made from a step that is not itself an adjusted one (whose words are already said),
 * and naming the ledger step it will land as.
 */
function adjustGuideOf(request: FoundryJobRequest, projectDir: string): string | null {
  if (request.kind !== 'clean' || request['readingsOnly'] !== undefined) return null;
  const choice = request['hostChoice'];
  if (choice !== GUIDE_CHOICE.use && choice !== GUIDE_CHOICE.build && choice !== GUIDE_CHOICE.rebuild) return null;
  if (typeof request.stepId !== 'string' || request.stepId === '') return null;
  const deferred = request['deferred'] as { from?: unknown } | undefined;
  const at = typeof request['at'] === 'string' ? request['at']
    : typeof deferred?.from === 'string' ? deferred.from : null;
  if (at === null || appliedStepInfo(projectDir, at) !== null) return null;
  return at;
}

/** Plan the adjust behind the cleanup row just minted, and keep the promise for the cleanup to ask. */
function chainAdjust(projectDir: string, guide: string, request: FoundryJobRequest, under: { jobId: string; stepId: string }): void {
  const planning = adjustAfter!(projectDir, guide, request.stepId as string, under)
    .catch((err: unknown) => {
      // The cleanup then writes the guide's readings in itself (foundry-job), and says so on its row.
      getFoundryLogger().error(`[foundry-host-queue] the "Pronunciation adjusted" step after cleanup row ${under.stepId} `
        + `could not be queued: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => { adjustPlans.delete(under.stepId); });
  adjustPlans.set(under.stepId, planning);
}

/**
 * QUEUE A STEP'S PRONUNCIATION GUIDE as its own row (main's `queuePronunciationGuide`),
 * answering the run and the step it went into, so a cleanup told to build the guide
 * first is chained under it in the same run.
 */
export type GuideAhead = (projectDir: string, at: string, startOver: boolean) => { jobId: string; stepId: string };

/**
 * THE PRINTED FORMS OF THE BOOK A CLEANUP WILL READ — their `printedFormsForRun`:
 * the same book the run will be handed, `foundry clean-forms` over it, parsed.
 * What the narration glossary decides readings from.
 */
export type FoundryFormsLister =
  (request: FoundryJobRequest, onLine?: (line: string) => void) => Promise<unknown>;

/**
 * THE PRINTED FORMS OF A BOOK AT ONE STEP of its ledger (null: where it stands) —
 * their `printedFormsAt`, for the pronunciation guide's own step, which is made
 * from the row a person pressed on rather than from a cleanup's request.
 */
export type FoundryFormsAtLister =
  (projectDir: string, at: string | null, onLine?: (line: string) => void) => Promise<unknown>;

export function setFoundrySeam(seam: {
  runJob: FoundryRunner | null;
  setQueueRows: ((projectDir: string, rows: readonly FoundryJobRow[]) => void) | null;
  drained: (() => void) | null;
  printedForms?: FoundryFormsLister | null;
  printedFormsAt?: FoundryFormsAtLister | null;
  guideAhead?: GuideAhead | null;
  adjustAfter?: AdjustAfter | null;
}): void {
  runner = seam.runJob;
  guideAhead = seam.guideAhead ?? null;
  adjustAfter = seam.adjustAfter ?? null;
  formsLister = seam.printedForms ?? null;
  formsAtLister = seam.printedFormsAt ?? null;
  pushRows = seam.setQueueRows;
  sayDrained = seam.drained;
}

/**
 * The printed-forms lister, or the sentence saying why a glossary cannot be made.
 * A vendored Foundry from before `printedFormsForRun` cannot list them; that is a
 * subtree to refresh, said by name rather than a cleanup run without its glossary.
 */
export function foundryFormsLister(): FoundryFormsLister {
  if (formsLister === null) {
    throw new Error(
      'This version of the Foundry engine cannot list a book\'s printed forms, so BookForge cannot '
      + 'make the narration glossary a cleanup reads. Update Foundry — printedFormsForRun arrives with it.',
    );
  }
  return formsLister;
}

/** The step lister, or the sentence saying the vendored Foundry predates it. */
export function foundryFormsAtLister(): FoundryFormsAtLister {
  if (formsAtLister === null) {
    throw new Error(
      'This version of the Foundry engine cannot list a book\'s printed forms at a step, so BookForge cannot '
      + 'build a pronunciation guide on its own. Update Foundry — printedFormsAt arrives with it.',
    );
  }
  return formsAtLister;
}

/**
 * The runner, or the sentence saying why this row cannot run.
 *
 * ── EVERY LINE IS TEED TO `foundry.log` ON THE WAY PAST ─────────────────────
 *
 * HERE, because this is the ONE door every hosted Foundry run goes through, so
 * nothing has to remember. Until 2026-09-20 the CLI's output lived in the
 * vendored engine's memory and in one row message; the row's message is one
 * line deep and a Stop erases the row's error, so a night of failures left
 * nothing on disk to read in the morning — `grep -c '[job]'` over every log
 * was 0 (P5/F7). A hosted run is a subprocess this app started: its words are
 * this app's to keep.
 *
 * The caller's own `onProgress` is called FIRST and its failure cannot stop
 * the tee, nor the tee the caller: a logger that throws must not fail a book.
 */
export function foundryRunner(): FoundryRunner {
  if (runner === null) {
    throw new Error(
      'This version of the Foundry engine cannot be asked to run one job on demand, so BookForge '
      + 'cannot schedule its work. Update Foundry — the queue seam (runJob) arrives with it.',
    );
  }
  const run = runner;
  return async (request, opts) => {
    const log = getFoundryLogger();
    const said = (line: string): void => {
      try {
        log.info(line, { kind: request.kind, input: request.inputPath });
      } catch { /* the log is never worth a row */ }
    };
    said(`START ${request.kind} ${request.inputPath}`);
    /*
     * THE TEE IS `onLine` NOW, AND THAT IS THE WHOLE IMPROVEMENT. PK4 wrapped
     * `onProgress` here in a try/finally to guarantee the log got the line even
     * when the row's reporter threw; PK6 moved that guarantee INTO the seam, so
     * the sink is Foundry's own `finally` and this side simply declares where the
     * lines go. Both callbacks still cross, because they are two different
     * listeners: one parses counts, one writes a file.
     */
    const outcome = await run(request, { ...opts, onLine: said });
    /*
     * THE LAST THING THE ENGINE SAID, on the way out and only when it went
     * wrong — written at ERROR so it is findable without knowing the job id.
     *
     * `stderrTail` IS WHY THIS IS NOT JUST `row.error`. The row's error is one
     * sentence and a Stop erases it (P6); the tail is the engine's own output,
     * handed over separately for exactly this copy. Both are written: the
     * sentence explains the failure, the tail is what somebody debugs from.
     */
    if (outcome.outcome === 'failed') {
      log.error(`FAILED ${request.kind}: ${outcome.error}`,
        { kind: request.kind, input: request.inputPath, busyLine: outcome.row.busyLine });
      if (outcome.stderrTail.trim().length > 0) {
        log.error(`STDERR ${request.kind}:\n${outcome.stderrTail.trim()}`,
          { kind: request.kind, input: request.inputPath });
      }
    } else if (outcome.outcome === 'wait') {
      /*
       * A WAIT IS NOT A FAILURE AND IS LOGGED AS ITSELF. It is the ordinary
       * shape of a shared card and it is what a person reading the log needs in
       * order to tell "the Mac was busy for an hour" from "the run broke".
       */
      said(`WAIT ${request.kind}: ${outcome.busyLine}${outcome.standing ? ' (standing)' : ''}`);
    } else if (outcome.outcome === 'parked') {
      /*
       * A PARK IS NOT A FAILURE AND IS LOGGED AS ITSELF, beside WAIT and not
       * beside FAILED — at INFO, because nothing is wrong: the engine met the
       * server's weather, spent its retry budget on it and banked what it read.
       *
       * THE STDERR TAIL IS WRITTEN TOO, and this is where a park differs from a
       * wait: the engine RAN, so its output holds every weather line before the
       * park — the 502s, the reconnects, the page each one was on — and that is
       * the whole of what somebody debugging a flaky endpoint reads. At ERROR
       * for the same reason the failure's tail is: findable without a job id.
       */
      said(`PARKED ${request.kind}: ${outcome.reason}`);
      if (outcome.stderrTail.trim().length > 0) {
        log.error(`STDERR ${request.kind} (parked):\n${outcome.stderrTail.trim()}`,
          { kind: request.kind, input: request.inputPath });
      }
    } else {
      said(`${outcome.outcome.toUpperCase()} ${request.kind}`);
    }
    return outcome;
  };
}

/**
 * WHAT A SETTLED FOUNDRY ROW MEANS TO THE QUEUE — a park or a failure.
 *
 * ONE place decides, because the decision is a rule and not a line of glue:
 * a row refused by a HOLDER (`busyLine`) is a row waiting for a card, which
 * parks and retries itself; a row that broke is a failure a person must read.
 * `foundry-job.ts` used to mint a bare `Error` from `row.error`, so both
 * arrived as red rows in *Needs you* (Q4, Contract 2).
 *
 * The label is this side's name for the act, used only when Foundry said
 * nothing at all — their sentence always wins, because the engine knows more
 * about why it stopped than we do.
 */
export function foundryRowFailure(
  outcome: { row?: FoundryJobRow; error?: string; busyLine?: string },
  label: string,
): Error {
  return stepFailure(
    outcome.error ?? outcome.row?.error ?? `${label} failed, and Foundry did not say why.`,
    outcome.busyLine ?? outcome.row?.busyLine,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Our row <-> their row
// ─────────────────────────────────────────────────────────────────────────────

/** What a `foundry-job` step carries. Read by the step module and by `rows`. */
export interface FoundryJobStepConfig {
  type: 'foundry-job';
  request: FoundryJobRequest;
  parentStep: string | null;
  projectDir: string;
  label: string;
}

function configOf(step: QueueStep): FoundryJobStepConfig | null {
  if (step.type !== 'foundry-job') return null;
  const config = step.config as unknown as FoundryJobStepConfig;
  // projectDir is checked BESIDE request, not assumed: rows minted before the
  // wiring supplied it (Foundry has only ever called enqueue with two
  // arguments — found live 2026-08-19, when one such row made every
  // queue:changed listener pass crash at fold(undefined) and the Foundry shelf
  // went silent for the life of the step). A config without it is treated as
  // not a Foundry row: it still runs and settles in OUR queue and tray; it
  // just cannot be filed under a project it never named.
  return config?.request && typeof config.projectDir === 'string' ? config : null;
}

/**
 * The PROJECT a request belongs to, derived from the files it names — the same
 * rule Foundry's own `projectDirOf` applies (first path segment under the
 * projects root), because the two sides must file one request under one
 * project.
 *
 * ── Why this exists ─────────────────────────────────────────────────────────
 *
 * Our seam declared `enqueue(request, parentStep, projectDir)`; Foundry's code
 * has only ever CALLED `enqueue(request, parentStep)` — it derives the project
 * from the request internally and never promised a third argument. The
 * mismatch sat unnoticed because the keeper called our signature rather than
 * theirs, and fired on the first live routed enqueue (2026-08-19). The wiring
 * in main.ts now derives before our module, through this function.
 *
 * THROWS when no named file lives under the projects root: a request that
 * cannot be filed under a project is refused at the door with the paths in the
 * sentence, not enqueued under `undefined` to crash every snapshot push after.
 */
export function projectDirFromRequest(
  projectsRoot: string,
  request: FoundryJobRequest,
): string {
  const candidates = [request.outputPath, request.readingsPath, request.inputPath];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.length === 0) continue;
    const inside = path.relative(projectsRoot, path.resolve(candidate));
    if (inside.length === 0 || inside.startsWith('..') || path.isAbsolute(inside)) continue;
    const first = inside.split(path.sep)[0];
    if (first === undefined || first.length === 0) continue;
    return path.join(projectsRoot, first);
  }
  throw new Error(
    `This ${request.kind} request names no file inside the Foundry projects folder `
    + `(${projectsRoot}), so it cannot be filed under a project. It named: `
    + `${candidates.filter((c): c is string => typeof c === 'string').join(', ') || 'nothing'}.`,
  );
}

/**
 * Our status, in their vocabulary.
 *
 * `waiting` becomes `queued`, which is the only lossy pair and is honest: their
 * shelf's distinction is person-vs-machine ("held means waiting for you, queued
 * means waiting for the machine"), and a step waiting on a parent is waiting for
 * the machine. There is nothing for a person to do about it either way.
 */
function stateOf(step: QueueStep): FoundryJobState {
  switch (step.status) {
    case 'held': return 'held';
    case 'waiting': return 'queued';
    case 'queued': return 'queued';
    case 'running': return 'running';
    case 'done': return 'done';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
  }
}

/**
 * One of our steps as their shelf draws it.
 *
 * THE ID IS THE STEP'S, not the job's. A hosted read is one step of one run —
 * which is exactly what their row models — and every gesture they send back
 * (cancel, remove) names what they were given.
 */
/**
 * A line the engine wrote → a count, or null because it was not one.
 *
 * A MIRROR OF `parseProgressLine` (foundry-app/electron/engine.ts), kept here
 * rather than imported. The vendored subtree is a SEALED snapshot reached
 * through exactly one door — `mount.ts` — and `parseProgressLine` is not on it;
 * requiring `foundry-app/dist/electron/engine.js` by path would work today and
 * would make a private function of theirs into an unannounced dependency they
 * could break without knowing (the same refusal as `networkPathBehind`,
 * channel 2026-08-19). `tools/test-foundry-progress.js` reads THEIR file and
 * fails if these patterns drift from it, so the copy cannot rot in silence.
 *
 * The order is theirs and each step of it is load-bearing:
 *
 *  1. `page 3/317: rendered` — a rendering counting what it writes. Ungated,
 *     because the line carries no command prefix.
 *  2. `translate: block 412/2081 (…)` — BLOCKS, not pages, matched on the word
 *     `block` so the retry notices (`attempt 2/3`) cannot be read as progress.
 *     `simplify:` is the SAME line under the act's own name: Foundry `646e8a1`
 *     (`src/translate/act.ts`) prefixes every line of a `--rewrite` run with
 *     `simplify`, on Owen's ruling that *"they can't lie to the user and say a
 *     translate job is running when it's actually a simplify job"*. Both are
 *     accepted and both answer `phase: 'translate'` — the phase names the SHAPE
 *     of the progress (blocks of a text act) and the row's own kind names the
 *     act, which is exactly how the vendored function reads it. Without this
 *     alternation a hosted Simplify's bar stops dead at the first block and
 *     every line of its progress falls through as plain log text.
 *  3. `clean-text: 412/2081` — the one pattern with no noun to match on, and so
 *     the discipline is spelled the other way round: the fraction is anchored to
 *     the END of the line. `clean-text` says what it counts only in its FINAL
 *     line (`clean-text: 412 blocks, 87 changed, 3 edits refused in 91s`), and a
 *     `\b` here would read "412 blocks, 87 changed" as 412 of 87 and drive the
 *     bar past its own end at the moment the run finished.
 *  4. `analyze: rank 141/141 …` / `analyze: verify 3/20 (…)` — matched on the
 *     two stage words specifically, because `analyze` prints many other numbers
 *     (reuse counts, floor survivors) that are not progress. The stage word is
 *     captured: rank and verify are two bars there, not one that resets.
 *  5. The `vlm-read:` / `vlm-convert:` GATE, and only then a page count. Without
 *     the gate `attempt 2/3` renders as 67% and the bar leaps because an answer
 *     was RETRIED — which is the whole reason their function exists.
 *  6. The PARENTHESISED form before the bare one, because `page 143 (7/180)`
 *     also contains `page 143` and would be read by the second pattern as a
 *     count of 143 out of nothing.
 */
export function parseFoundryProgressLine(line: string): FoundryJobProgress | null {
  const trimmed = line.trim();

  const rendered = /^page\s+(\d+)\/(\d+):\s+rendered$/.exec(trimmed);
  if (rendered) {
    return { phase: 'render', page: Number(rendered[1]), total: Number(rendered[2]) };
  }

  const block = /^(?:translate|simplify):\s+block\s+(\d+)\/(\d+)\b/.exec(trimmed);
  if (block) {
    return { phase: 'translate', page: Number(block[1]), total: Number(block[2]) };
  }

  const checking = /^(?:translate|simplify):\s+checking passage\s+(\d+)\/(\d+)\b/.exec(trimmed);
  if (checking) {
    return { phase: 'triage', page: Number(checking[1]), total: Number(checking[2]) };
  }

  const cleaned = /^clean-text:\s+(\d+)\/(\d+)$/.exec(trimmed);
  if (cleaned) {
    return { phase: 'clean', page: Number(cleaned[1]), total: Number(cleaned[2]) };
  }

  // The cleanup's triage (foundry c7bcb1a): `clean-triage: <n>/<m>`, anchored at
  // both ends — its summary lines (`… position(s) in 90 group(s)`, `312 of 2081
  // position(s) need cleaning`) are notes, not counts.
  const triaged = /^clean-triage:\s+(\d+)\/(\d+)$/.exec(trimmed);
  if (triaged) {
    return { phase: 'triage', page: Number(triaged[1]), total: Number(triaged[2]) };
  }

  const analyzing = /^analyze:\s+(rank|verify)\s+(\d+)\/(\d+)\b/.exec(trimmed);
  if (analyzing) {
    return {
      phase: analyzing[1] === 'rank' ? 'rank' : 'verify',
      page: Number(analyzing[2]),
      total: Number(analyzing[3]),
    };
  }

  if (!trimmed.startsWith('vlm-read:') && !trimmed.startsWith('vlm-convert:')) return null;

  /*
   * THE ENDPOINT ROUTE: `vlm-read: page 143 (7/180) — 4,212 chars, …`. The
   * numerator is PAGES COMPLETED and is monotonic; the leading 143 is the page
   * NUMBER and arrives out of order, because this route reads N at a time. The
   * denominator is the post-`--skip-pages` count, so the pair is a true
   * fraction of the work.
   */
  const viaEndpoint = /\bpage\s+\d+\s+\((\d+)\/(\d+)\)/.exec(trimmed);
  if (viaEndpoint) {
    return { phase: 'read', page: Number(viaEndpoint[1]), total: Number(viaEndpoint[2]) };
  }

  /*
   * THE LOCAL ROUTE: `vlm-read: page 12/180 — 1650x2200, …`. Here the numerator
   * is THE PAGE NUMBER — a POSITION, not a count of work done — and the
   * denominator is the whole document rather than the pages this run was asked
   * for. CONSEQUENCE, KEPT DELIBERATELY: a `--skip-pages` run stops short of
   * its own denominator and the bar never lands on full, on a job that finished
   * correctly. Foundry's own shelf accepts the same short landing; the
   * alternative is a bar that reports a different quantity on each route, which
   * is worse than one that stops early.
   */
  const local = /\bpage\s+(\d+)\/(\d+)\b/.exec(trimmed);
  if (local) {
    return { phase: 'read', page: Number(local[1]), total: Number(local[2]) };
  }

  return null;
}

/**
 * What this step has to say about itself in THEIR shape, or null.
 *
 * Null is the honest answer for a row that has said nothing — nothing counted —
 * because their shelf draws "no progress yet" differently from "0 of 0", and an
 * object of undefineds is how the second got shown for the first.
 *
 * A ROW WITH ONLY A MESSAGE STILL HAS NO PROGRESS. `message` and `note` are
 * fields of the ROW there, not of the count, and folding prose into this object
 * is what made it possible to return a progress with no numbers in it at all.
 */
function progressOf(step: QueueStep): FoundryJobProgress | null {
  const page = step.metrics.chunksCompletedInJob;
  const total = step.metrics.totalChunksInJob;
  const phase = step.progress.foundryPhase;
  if (page === undefined || total === undefined || phase === undefined) return null;
  return { page, total, phase };
}

function rowOf(step: QueueStep): FoundryJobRow {
  const config = configOf(step);
  const request = config?.request;
  return {
    id: step.id,
    inputPath: String(request?.inputPath ?? ''),
    // WHAT THE ROW MAKES, in Foundry's own words (`productOf`, their job-queue):
    // a read's bank, a text pass's RECORDS file, a rendering's file. Unfolded —
    // this is the path they read back, and `projectDirOf` on their side files
    // the row under its project by it. It used to be `readingsPath ?? outputPath`,
    // and a clean carries neither: the row went over as outputPath '' and their
    // `shelfJobsFor(projectDir)` dropped it before a promised card could be
    // derived from it — Owen pressed Clean text on 2026-09-07 and no greyed step
    // appeared, over a row that was running the whole time.
    outputPath: request === undefined ? '' : productPathOf(request),
    kind: (request?.kind ?? 'read') as FoundryJobKind,
    state: stateOf(step),
    /*
     * THEIR COUNTS, HANDED BACK IN THEIR SHAPE. This field was filled from a
     * progress object of my own invention, and their shelf reads `page` and
     * `total` off it, so a healthy read displayed "Reading undefined /
     * undefined pages" (Owen, 2026-08-20). The step module now parses the
     * engine's own lines (queue-steps/foundry-job.ts) and the numbers go home
     * the way they arrived.
     *
     * NULL WHEN NOTHING HAS BEEN COUNTED, rather than an object full of blanks:
     * a row that has not started has no progress, which is a different fact
     * from a row at zero, and their shelf can draw the difference.
     */
    progress: progressOf(step),
    title: config?.label,
    error: step.error,
    message: step.progress?.message,
    /*
     * THE NOTE IS `detail`, and the two are the same idea arrived at twice: the
     * last thing said that was NOT a count, cleared by the next count. Ours
     * already carries exactly that (StepProgress.detail — "what the stage is
     * doing when its own percentage cannot move for minutes") and already has
     * the clearing semantics, since reporting `detail: null` erases it while
     * omitting the field leaves it alone.
     *
     * NULL, NOT UNDEFINED, when there is nothing to say — their field is
     * `note?: string | null` and null is its resting state.
     */
    note: step.progress?.detail ?? null,
    parentStep: config?.parentStep ?? null,
    ...(typeof request?.forStep === 'string' ? { forStep: request.forStep } : {}),
    ...(typeof request?.stepId === 'string' ? { mints: request.stepId } : {}),
    ...(typeof request?.after === 'string' ? { after: request.after } : {}),
    ...(typeof request?.to === 'string' ? { into: request.to } : {}),
    ...(typeof request?.rewrite === 'string' ? { mode: request.rewrite } : {}),
    createdAt: Date.parse(step.addedAt),
    startedAt: step.startedAt ? Date.parse(step.startedAt) : undefined,
    finishedAt: step.finishedAt ? Date.parse(step.finishedAt) : undefined,
  };
}

function foundrySteps(): { job: QueueJob; step: QueueStep }[] {
  const out: { job: QueueJob; step: QueueStep }[] = [];
  for (const job of snapshot().jobs) {
    for (const step of job.steps) if (configOf(step) !== null) out.push({ job, step });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// The queue Foundry is handed
// ─────────────────────────────────────────────────────────────────────────────

export const foundryHostQueue = {
  /**
   * Mint the row. SYNCHRONOUS, which is the guarantee their shelf needs.
   *
   * Their `enqueue` returns the row immediately and deliberately — "pressing Add
   * cannot leave a moment where nothing has appeared" — and ours does too
   * (`queue-engine.enqueue` builds, pushes, notifies and returns, awaiting
   * nothing; persistence is a separate call no enqueuer waits on).
   *
   * THE PUMP IS DEFERRED, and that is not an implementation detail. Our enqueue
   * ends `changed(); pump();` inline, and pump runs synchronously into a step
   * module's first await — so without deferring, this call would re-enter Foundry
   * through `runJob` before it had returned the row Foundry is waiting for. See
   * EnqueueOptions in queue-engine.ts.
   *
   * A ROW FOUNDRY HANDS US TAKES THE ENGINE'S OWN THREE-WAY ANSWER: it joins a
   * queue that is already moving, and waits for Start on one that is idle. This
   * door passes no `release` at all, which is how it asks for that answer
   * (`queue-engine.enqueue`).
   *
   * IT TOOK TWO RULINGS TO GET HERE, and they are not in conflict — the second
   * one contains the first.
   *
   * Reads used to arrive HELD, inherited from Foundry, whose reasoning was that
   * hours of GPU must never be spent by the act of configuring them. That is
   * sound IN FOUNDRY'S OWN PANE, where Add and Start are two gestures a step
   * apart in one window: adding composes a batch, Start commits to it. Owen,
   * 2026-08-21: "it wont be in the bookforge queue unless i intentionally,
   * specifically sent it there because its ready. if it makes it to the
   * bookforge queue, it means its ready to run." He had added a VLM read,
   * watched the card sit empty behind a finished TTS job, and started it by
   * hand: queue running, GPU idle, nothing ahead of it, and the work sat. So
   * this door began passing `release: true` and EVERYTHING arrived released.
   *
   * Two days later the engine learned the distinction that ruling was actually
   * drawing. Owen, 2026-08-23: "I shouldn't have to hit start if the queue is
   * moving. If I add something to the queue but it isn't already moving, don't
   * start it until I hit start." `queue-engine.enqueue` grew the three-way rule
   * around `queueIsMoving()` — and this door's `release: true`, written before
   * it existed, went straight past it.
   *
   * WHICH IS THE BUG OWEN HIT ON 2026-09-11: "when i add a cleaning job, it
   * automatically starts it instead of just adding it to the queue as
   * expected." Composing work is not the moment it commits the GPU; an idle
   * queue's first row still waits for Start, exactly as a row added through
   * BookForge's own door does. The August case is served unchanged, because
   * that queue WAS moving — a TTS job had just cleared it and the run was
   * live, so the read joins the run and nothing is asked of him twice.
   *
   * A held step is invisible to the pump BY DESIGN (it only ever claims
   * `queued`), which is why this is the whole of the decision: there is no
   * other path by which a held row gets picked up, and no path by which a
   * released one does not.
   */
  enqueue(
    request: FoundryJobRequest,
    parentStep: string | null,
    projectDir: string,
    /**
     * FILED UNDER A STEP OF A RUN OF OURS, when given: the pronunciation guide's
     * Apply, chained under the guide row that writes its readings (main's
     * `queuePronunciationGuide`). Foundry never passes it.
     */
    under?: { jobId: string; stepId: string },
  ): FoundryJobRow {
    /*
     * TWO ROWS WRITING ONE FILE IS THE WORST OUTCOME AVAILABLE, so a second press
     * for the same product returns the row that is already there.
     *
     * THE RULE CAME WITH THE SCHEDULING. Foundry's own enqueue deduped on the
     * output path — "the second run overwrites the first while the first is still
     * reading, and the file on disk ends up neither" — and once a press routes
     * here, that guard only exists if this side keeps it. They flagged the
     * obligation rather than assuming I would notice (channel, 2026-08-19); it
     * would otherwise have been a hole nobody owned, which is the characteristic
     * way a responsibility gets lost when it crosses a seam.
     *
     * THE OUTPUT IS THE IDENTITY, theirs exactly: a read is identified by the
     * BANK it fills (`readingsPath`), a rendering by the file it writes. The same
     * book made into an EPUB and into a PDF is two different files and therefore
     * two honest rows.
     *
     * NON-TERMINAL ONLY. A finished row is history, and pressing Read again on a
     * book whose read is done is a person asking for it to be done AGAIN — which
     * is a legitimate act and gets its own row.
     */
    /*
     * A PROMISED PASS IS IDENTIFIED BY WHAT IT FOLLOWS AND WHAT IT IS, not by
     * its product: a deferred pass carries a PLACEHOLDER records path minted per
     * press (foundry@88029f7 — `pending-<id8>`), so two presses of Simplify on
     * one greyed row would be two products and two rows writing one file once
     * the names resolve. Foundry's standalone queue answers a double press with
     * one row by asking the rows for (after, kind, into-or-mode) before it asks
     * the product path (`pendingChained`, their job-queue.ts); this is the same
     * question, asked here, so both queues give one answer.
     */
    if (typeof request.after === 'string' && request.after !== '') {
      for (const { step } of foundrySteps()) {
        if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
        const held = configOf(step)!.request;
        if (held.after !== request.after || held.kind !== request.kind) continue;
        if (held.to !== request.to || held.rewrite !== request.rewrite) continue;
        return rowOf(step);
      }
    }
    const identity = productOf(request);
    if (identity !== '') {
      for (const { step } of foundrySteps()) {
        if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
        if (productOf(configOf(step)!.request) === identity) return rowOf(step);
      }
    }

    const label = labelFor(request);
    const config: FoundryJobStepConfig = {
      type: 'foundry-job',
      request,
      parentStep,
      projectDir,
      label,
    };

    if (under !== undefined) {
      const step = engineAppendStep(under.jobId, {
        type: 'foundry-job',
        label,
        config: config as unknown as Record<string, unknown>,
        sourceRef: { kind: 'none' },
        parentStepId: under.stepId,
      }, { deferPump: true });
      return rowOf(step);
    }

    /*
     * A REQUEST THAT FOLLOWS A PENDING ROW JOINS THAT ROW'S RUN, under it.
     *
     * Owen, 2026-09-07: queue a clean-up, get a greyed row where its output will
     * land, run an export against the greyed row, narrate against the greyed
     * export — and if the clean-up is removed "or otherwise gets lost along the
     * way, everything under that grayed out chain also gets removed."
     *
     * The engine already has all of that for steps of ONE run: `parentStepId`
     * holds a step `waiting` until its parent is `done`, `cascadeCancel` takes a
     * cancelled or failed parent's subtree with it, and `removeStep` (added for
     * this) takes a removed one's. So a chained request is not a new kind of
     * row; it is `appendStep` onto the run that owns the row it follows. The
     * row id IS the step id (rowOf), which is why `after` can name it directly.
     *
     * REFUSED BY NAME when the row is gone: a request composed against a row
     * that was removed before the press landed would otherwise be filed as a
     * fresh run with no parent and RUN, exporting a book nobody cleaned. And
     * refused when the row has already failed or been cancelled — appendStep
     * says so itself, in the parent's own words.
     */
    /*
     * THE GUIDE FIRST, AS ITS OWN ROW (Owen, 2026-11-01: *"make sure the user knows
     * the pronunciation guide has to be processed before cleaning"*). The cleanup
     * modal said so on the request (`hostChoice`, shared/pronunciation-guide.ts):
     * the guide is queued under its step, and this row is chained under the guide,
     * so the queue shows both and the cleanup reads a guide that is finished. The
     * cleanup half of a checked pair follows its check, which is already behind the
     * guide, so only the first row of a pair takes it.
     */
    /*
     * AND THE GUIDE LAST, AS ITS OWN STEP (Owen, 2026-11-02): a cleanup with a guide
     * protects the guide's places and is followed by the readings pass that writes
     * them in as "Pronunciation adjusted" under the cleaned text. Refused before
     * anything is queued when the door is missing, so a refusal leaves nothing half done.
     */
    const adjustGuide = adjustGuideOf(request, projectDir);
    if (adjustGuide !== null && adjustAfter === null) {
      throw new Error('This cleanup was asked to apply its pronunciation guide afterwards, and this app was mounted '
        + 'without the door that queues it. Nothing was queued.');
    }
    const hostChoice = request['hostChoice'];
    const guideFirst = (request.kind === 'clean' || request.kind === 'clean-triage')
      && (hostChoice === GUIDE_CHOICE.build || hostChoice === GUIDE_CHOICE.rebuild);
    const followsCheck = typeof request.after === 'string'
      && foundrySteps().some(({ step }) => step.id === request.after && configOf(step)!.request.kind === 'clean-triage');
    if (guideFirst && !followsCheck) {
      if (guideAhead === null) {
        throw new Error('This cleanup was asked to build its pronunciation guide first, and this app was mounted '
          + 'without the door that queues one. Nothing was queued.');
      }
      const deferred = request['deferred'] as { from?: unknown } | undefined;
      const at = typeof request['at'] === 'string' ? request['at']
        : typeof deferred?.from === 'string' ? deferred.from : null;
      if (at === null) {
        throw new Error(`This ${request.kind} names no step it is made from, so its pronunciation guide has nowhere to be `
          + 'built. Nothing was queued: press it again from one of the book\'s steps.');
      }
      const ahead = guideAhead(projectDir, at, hostChoice === GUIDE_CHOICE.rebuild);
      const step = engineAppendStep(ahead.jobId, {
        type: 'foundry-job',
        label,
        config: config as unknown as Record<string, unknown>,
        sourceRef: { kind: 'none' },
        parentStepId: ahead.stepId,
      }, { deferPump: true });
      if (adjustGuide !== null) chainAdjust(projectDir, adjustGuide, request, { jobId: ahead.jobId, stepId: step.id });
      return rowOf(step);
    }

    if (request.after !== undefined) {
      if (typeof request.after !== 'string' || request.after === '') {
        throw new Error(
          `This ${request.kind} request follows ${JSON.stringify(request.after)}, which is not a `
          + 'row id. `after` names the pending row the request is chained onto, or is absent.',
        );
      }
      const followed = foundrySteps().find(({ step }) => step.id === request.after);
      if (!followed) {
        throw new Error(
          `This ${request.kind} request follows row ${request.after}, which is not in the queue — `
          + 'it was removed, or finished and was cleared, before the press landed. Nothing was '
          + 'queued: run it from the landed step instead of from a row that is gone.',
        );
      }
      const step = engineAppendStep(followed.job.id, {
        type: 'foundry-job',
        label,
        config: config as unknown as Record<string, unknown>,
        sourceRef: { kind: 'none' },
        parentStepId: followed.step.id,
      }, { deferPump: true });
      if (adjustGuide !== null) chainAdjust(projectDir, adjustGuide, request, { jobId: followed.job.id, stepId: step.id });
      return rowOf(step);
    }

    const job = engineEnqueue({
      title: bookOf(request),
      documentPath: request.inputPath,
      documentLabel: fileOf(request),
      steps: [{
        type: 'foundry-job',
        label,
        config: config as unknown as Record<string, unknown>,
        sourceRef: { kind: 'none' },
      }],
    }, { deferPump: true });

    const step = job.steps[0];
    if (!step) {
      throw new Error('The queue minted a Foundry run with no step, which cannot happen.');
    }
    if (adjustGuide !== null) chainAdjust(projectDir, adjustGuide, request, { jobId: job.id, stepId: step.id });
    return rowOf(step);
  },

  /** Their shelf's gestures, forwarded. The rows are ours to move. */
  async cancel(id: string): Promise<void> { await engineCancel({ stepId: id }); },
  /*
   * A ROW IS A STEP, and removing it removes everything chained under it —
   * Owen's ruling (2026-09-07), and `removeStep`'s. This used to forward to
   * `remove(jobId)` with a STEP id (every Foundry run was one job of one step,
   * and nothing pressed it), which the engine refuses as "no run" — so the
   * shelf's Remove has never removed anything through this door. Now it does.
   */
  async remove(id: string): Promise<void> { await engineRemoveStep(id); },
  start(): void { engineStart(); },

  /**
   * Sweep the settled rows — their `queue:clear-finished`, which hosted must
   * sweep OURS or it clears an empty local list while the rows stay on screen.
   *
   * FOUNDRY'S ROWS ONLY, which is a deliberate narrowing of our own
   * `clearFinished()`. That one sweeps every finished job in BookForge's queue,
   * and a press on Foundry's shelf must not silently clear a narration history in
   * a window the user is not looking at. The button sweeps what the shelf draws.
   *
   * ACROSS ALL PROJECTS rather than the open one, matching their own local
   * semantics (their `clearFinished` is global over their queue). Flagged to them
   * on the channel — if their shelf means "this book's finished rows", this takes
   * a projectDir and nothing else changes.
   */
  async clearFinished(): Promise<void> {
    for (const { step } of foundrySteps()) {
      if (!TERMINAL_STEP_STATUSES.has(step.status)) continue;
      /*
       * NOT SWEPT WHILE SOMETHING PENDING STILL HANGS UNDER IT. A landed
       * clean-up with an export waiting on it is the shape Owen's chains make
       * (2026-09-07); sweeping the root would take the export with it
       * (`removeStep`), turning "clear the finished rows" into "cancel my
       * queued work". The root is swept once its whole chain has settled.
       * Iterated over a snapshot, so a subtree already removed with its root
       * is not asked about again.
       */
      const still = foundrySteps().some((s) => s.step.id === step.id);
      if (!still || !engineSubtreeSettled(step.id)) continue;
      await engineRemoveStep(step.id);
    }
  },

  /**
   * Every Foundry row for one project, in the order this queue holds them.
   *
   * THE WHOLE SET, every time — `setHostNodes`' rule in the other direction. A
   * row that has left this list has left it, and a merge would keep a finished
   * read on their shelf forever because nothing ever said the word "delete".
   */
  rows(projectDir: string): readonly FoundryJobRow[] {
    const want = fold(projectDir);
    return foundrySteps()
      .filter(({ step }) => fold(configOf(step)!.projectDir) === want)
      .map(({ step }) => rowOf(step));
  },
};

/** Windows spells one path three ways; one project must not be two lists. */
function fold(p: string): string { return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); }

/**
 * WHAT THIS REQUEST MAKES — the thing two rows would collide over.
 *
 * A read's product is its BANK and a rendering's is its file, which is the same
 * split `rowOf` reports as `outputPath`. Folded, because a dedupe that compared
 * two spellings of one Windows path would let the collision through it exists to
 * prevent. Empty for a request naming neither, which is deduped against nothing
 * rather than against everything.
 */
function productPathOf(request: FoundryJobRequest): string {
  const product = request.kind === 'read'
    ? request.readingsPath
    : isTextPass(request.kind) ? request.recordsPath : request.outputPath;
  return typeof product === 'string' ? product : '';
}

function productOf(request: FoundryJobRequest): string {
  /*
   * KEYED OFF THE KIND, not off which field happens to be present, and the first
   * cut got this wrong in a way only a test found: it read
   * `readingsPath ?? outputPath`, and A RENDERING CARRIES BOTH — it READS the
   * bank and WRITES the file. So every rendering deduped against the read that
   * fills the same bank and was handed that read's row back, which would have
   * made "Export" after a read silently return the reading's row and start
   * nothing. Same split `rowOf` reports, for the same reason.
   */
  /*
   * AND A TEXT PASS PRODUCES ITS RECORDS, which is the family's answer rather
   * than the translation's. A translate, a simplify and a clean each write one
   * file of per-block answers and no document, so `recordsPath` is what collides
   * — their `productOf` (foundry-app/electron/job-queue.ts) says the same words.
   * A `clean` carries no `outputPath` AT ALL, so reading one here would give it
   * an empty identity and dedupe it against nothing: two presses of Clean text
   * on one book would be two rows both writing the same records file, which is
   * precisely the collision this function exists to prevent.
   */
  const product = productPathOf(request);
  return product !== '' ? fold(product) : '';
}

/**
 * What the row is called, in BookForge's queue and on their shelf — THE ACT,
 * and only the act.
 *
 * THE ACT WINS OVER THE BOOK for the rows that have a choice to explain, which is
 * their own rule (`titleForTextPass`, foundry-app/electron/job-queue.ts): three
 * buttons now produce a text pass over one book, and three identically named rows
 * would leave somebody deciding which to Start by guessing.
 *
 * THE BOOK IS NOT IN IT (Owen, 2026-09-22: *"after clean text it says the book
 * name. thats unnecesasry."*). The file used to ride beside the act because this
 * one string was the step's label AND the run's title, and the run's title is
 * what BookForge's queue heads a book's card with — so the card read "Clean text
 * — Pursuit of Power…" over a ladder whose first step said the same thing again.
 * The two are separate now, the way every native run has them: the run is titled
 * with the book ({@link bookOf}) and the step with what it does.
 */
function labelFor(request: FoundryJobRequest): string {
  switch (request.kind) {
    case 'read': return 'Read the pages';
    /*
     * "Clean text" IS OWEN'S OWN WORD, said the same in all three places a person
     * meets it (2026-09-05): Foundry's tile, its queue row, and — as "Cleaned for
     * narration" — the step in the history. A fourth spelling here would be this
     * side renaming an act it does not own.
     */
    case 'clean': return 'Clean text';
    /*
     * Foundry's own row title for it (CLEAN_TRIAGE_TITLE, their job-queue), so the
     * step reads the same in the hosted window and in this queue.
     */
    case 'clean-triage': return 'Clean text — triage';
    // The analysis pair (foundry 2026-10-30): every sentence scored on a decide
    // model, then each ranked passage checked, landing a report on its own step.
    case 'analysis-rank': return 'Analysis — ranking';
    case 'analysis': return 'Analysis';
    case 'simplify': return 'Simplify';
    /*
     * A SIMPLIFY USED TO BE A TRANSLATE STEP WEARING A REWRITE, and until foundry
     * 9f4ee4e that is how one arrived here — so keying the label off `kind` alone
     * called every simplify a translation (Owen, 2026-08-29). It has its own kind
     * now and the arm above names it, but the sniff STAYS: a queue.json written
     * before that split still holds `kind: 'translate'` rows carrying a `rewrite`,
     * and this is what those rows are. Reading a stored row for what it says is
     * not a fallback; guessing at one that says nothing would be.
     */
    case 'translate': return typeof request.rewrite === 'string'
      ? 'Simplify'
      : 'Translate';
    default: return `Make the ${request.kind.toUpperCase()}`;
  }
}

/**
 * The book a Foundry run is about — the input file's name without its
 * extension, which is the project's own `stem` (`project.json`): the name the
 * book was imported under, and the one a person recognises on the card.
 *
 * What the RUN is titled with, beside `documentLabel` (the file itself), the way
 * native runs are — never the act, which is the step's ({@link labelFor}).
 */
function bookOf(request: FoundryJobRequest): string {
  const file = fileOf(request);
  const dot = file.lastIndexOf('.');
  return dot > 0 ? file.slice(0, dot) : file;
}

/** The input file's name — the run's `documentLabel`. Either separator: a request can come from either machine. */
function fileOf(request: FoundryJobRequest): string {
  const file = String(request.inputPath ?? '').split(/[\\/]/).pop() ?? '';
  if (file === '') {
    throw new Error(
      `This ${request.kind} request names no input file, so its run has no book to be titled with.`,
    );
  }
  return file;
}

// ─────────────────────────────────────────────────────────────────────────────
// Telling Foundry what changed
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Whether any Foundry-executed step is RUNNING — the whole of the idle rule.
 *
 * ── Why RUNNING and not "running or queued" ─────────────────────────────────
 *
 * Foundry tears down or keeps warm its vLLM reading server off this signal, and
 * it asked for the narrower rule with a case that settles it: a read queued
 * behind two hours of TTS. On "running or queued" we would never say idle, so a
 * twenty-gigabyte reading server would sit holding VRAM for the whole narration —
 * against the card this centralization exists to protect, and possibly against
 * the narration fitting at all. On "running only" the timer expires, the VRAM
 * goes, and the queued read pays ONE model reload when its turn comes. A reload
 * is minutes; the alternative is hours, and they are the wrong hours.
 *
 * The back-to-back case is covered by them rather than by us: A ends, we say
 * idle, they arm a keep-warm timer, B starts a second later and their own
 * `noteQueueBusy` cancels it. Busy stays theirs; only drain is ours to report.
 */
function anyFoundryStepRunning(): boolean {
  return foundrySteps().some(({ step }) => step.status === 'running');
}

/**
 * EDGE-TRUTHFUL. Said once when the last Foundry step stops running, and not
 * again until one runs and stops once more.
 *
 * A heartbeat would be this side polling a fact it already knows, and a repeated
 * idle would re-arm their keep-warm timer over and over — which is the opposite
 * of the thing the narrow rule was chosen for.
 */
let wasRunning = false;

/**
 * Arm the two pushes. Called once, from main, after the mount is up.
 *
 * IDEMPOTENT, and that is a guard rather than a convenience: both listeners
 * below are appended to sets the engine never clears, so a second arming would
 * push every project's rows twice and say "drained" twice for one drain — which
 * on Foundry's side is a keep-warm timer armed, cancelled and armed again. There
 * is one caller today; this makes a second one harmless instead of subtle.
 */
let armed = false;

export function watchFoundryQueue(): void {
  if (armed) return;
  armed = true;
  /*
   * IDLE IS ASKED AFTER THE PUMP HAS DECIDED, not when the queue changed.
   *
   * The first cut read it from `onQueueChanged` and that was wrong in the
   * ORDINARY case rather than an edge one. `changed()` fires the moment a step
   * settles, before the scheduler has looked at what is queued behind it — so two
   * reads batched would have gone: A settles, nothing is running yet because B is
   * still queued, we say idle, and Foundry stops its reading server OUTRIGHT
   * (their default keepServerWarmMinutes is 0 — no timer, an immediate
   * stopServer). The pump then launches B, which pays a full model reload. N
   * reads become N model starts.
   *
   * After the decision the same predicate is right everywhere: a Foundry step was
   * launched (not idle, the batch pays one start), something else was launched
   * with a read queued behind it (idle — free the VRAM for the narration, and the
   * read pays one reload when its turn comes, which is the case the narrow rule
   * was chosen for), or nothing was launched (idle).
   *
   * It also closes the `deferPump` window for free: nothing can emit in the gap
   * between a row being minted and the pump running.
   */
  onAfterPump(() => {
    const running = anyFoundryStepRunning();
    if (wasRunning && !running) {
      wasRunning = false;
      if (sayDrained !== null) sayDrained();
    } else if (!wasRunning && running) {
      wasRunning = true;
    }
  });

  onQueueChanged(() => {
    if (pushRows === null) return;
    /*
     * One push per project that has rows — AND ONE EMPTY PUSH, ONCE, for a
     * project that has just stopped having them.
     *
     * ── Why the empty edge is not "broadcasting the absence of news" ──────────
     *
     * The first cut pushed only projects that HAD rows, by analogy with
     * `setHostNodes`: a tree asks about a book when it opens one, so pushing
     * emptiness at books nobody mentioned would be noise. Foundry's agent found
     * the flaw in their own analogy (channel, 2026-08-19): the host-nodes tree is
     * per-project, but THE QUEUE SHELF IS NOT. It mirrors one global list —
     * `api.queue.onChanged((jobs) => this.all.set(jobs))`, every job in the
     * process, no project filter — because "what is this machine doing" is the
     * question it exists to answer.
     *
     * Against a replace-what-you-are-told mirror, silence is not neutral. Book
     * A's last Foundry row settles and is swept, A drops out of the map, nothing
     * is pushed for A — and A's stale rows sit on their shelf for the life of the
     * window, because a mirror that is never told is never corrected.
     *
     * So emptiness is pushed exactly ONCE, on the falling edge, and never again
     * until that project has rows to lose. Same discipline as the idle signal and
     * for the same reason: it is the one piece of news the other side cannot
     * infer, and repeating it would be a heartbeat.
     */
    const byProject = new Map<string, { dir: string; rows: FoundryJobRow[] }>();
    for (const { step } of foundrySteps()) {
      const dir = configOf(step)!.projectDir;
      // Folded, because Windows spells one path three ways and two spellings
      // would push two lists for one book — each replacing the other.
      const key = fold(dir);
      const held = byProject.get(key);
      if (held) held.rows.push(rowOf(step));
      else byProject.set(key, { dir, rows: [rowOf(step)] });
    }

    for (const [key, { dir, rows }] of byProject) {
      pushed.set(key, dir);
      pushRows(dir, rows);
    }
    for (const [key, dir] of [...pushed]) {
      if (byProject.has(key)) continue;
      pushed.delete(key);
      pushRows(dir, []);
    }
  });
}

/**
 * The projects we have pushed a non-empty list for, and the spelling we pushed
 * it under.
 *
 * Held so the falling edge can be seen at all: "this project has no rows" is only
 * news the first time, and the pushed spelling is kept rather than re-derived so
 * the empty list lands on the same key the rows did.
 */
const pushed = new Map<string, string>();
