/**
 * queue-engine — the work, owned by MAIN.
 *
 * ── Why it is here and not in the renderer ──────────────────────────────────
 *
 * The scheduler used to be a 5,373-line Angular service. Everything wrong with
 * that arrangement follows from one fact: the thing deciding what runs was in a
 * process that can be reloaded, closed, or opened twice.
 *
 *  - A renderer reload orphaned the GPU. The e2a workers kept rendering, and the
 *    only thing that knew they existed was gone; the row froze at whatever
 *    percentage was on screen.
 *  - Every extra window booted its OWN scheduler. A Listen window loaded the
 *    same service, read the same `queue.json`, and its debounced auto-save wrote
 *    over the queue the user was watching. `app:show-book-conversion` carries the
 *    comment that names this: "a second window enqueueing into its own copy
 *    would write a queue file over the one the user is watching."
 *  - Progress arrived on eight per-bridge channels with eight wire shapes, each
 *    parsed by its own handler in the renderer, every one of them mainWindow-only.
 *
 * Main runs the bridges. Main is where the decision belongs. The renderer holds
 * a MIRROR, pushed whole on every change — the same posture foundry's job-queue
 * takes, for the same reason.
 *
 * ── What this file is and is not ────────────────────────────────────────────
 *
 * It is the state, the scheduler, the persistence and the cancel registry. It is
 * NOT the work: every job type lives in `queue-steps/<type>.ts` and is REGISTERED
 * here. That is what lets this file be tested without Electron — the keeper
 * suite registers three fake modules and a temp directory, and exercises
 * ordering, chaining, slots, cancellation, persistence and migration against the
 * real scheduler.
 *
 * Nothing in here imports `electron`. `configure()` is given the state directory,
 * and `onChanged` is where the broadcast is wired — main knows whether anybody is
 * listening; the engine does not.
 *
 * ── The rules ───────────────────────────────────────────────────────────────
 *
 * A step is runnable when: the queue is running, the step is `queued`, its parent
 * is `done`, and a slot of its resource is free. One GPU, two CPU.
 *
 * A GPU step additionally has to get past ADMISSION, and admission can say wait:
 *
 *  - `%APPDATA%\BookForge\external-gpu-job.lock` exists. Something outside this
 *    app — a training chain, a CLI render — is using the card and said so. The
 *    queue holds, and the step's message says what it is holding for. This is new
 *    behaviour and it is deliberate: previously the queue started anyway and two
 *    processes fought over the same VRAM.
 *  - the gpu-arbiter reports a holder that is not one of ours (llama's cleanup
 *    model, a clipforge chain). Same treatment.
 *
 * It CHECKS the arbiter rather than acquiring it, because the bridges acquire it
 * themselves (parallel-tts-bridge calls `acquireGpu`). An
 * engine that took the lock first would hand the bridge a
 * deadlock against its own scheduler.
 */
import { promises as fs } from 'node:fs';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  jobStatus,
  RETIRED_JOB_TYPES,
  SOURCE_PARENT,
  STAGED_JOB_TYPES,
  TERMINAL_STEP_STATUSES,
  type ArtifactKind,
  type ArtifactRef,
  type FoundryJobLineage,
  type GpuThermalReading,
  type GpuThermalSummary,
  type JobStageProgress,
  type JobType,
  type QueueJob,
  type QueueSnapshot,
  type QueueStep,
  type ServerReach,
  type ServerShadow,
  type StepMetrics,
  type StepProgress,
  type StepResource,
  type StepStatus,
  type ActiveBatchProgress,
  type PrepSubProgress,
} from '../shared/queue/engine-types';
/*
 * THE PER-ROW ROUTING VOCABULARY AND ITS ONE DECISION, kept pure and shared so
 * the renderer's picker and this scheduler cannot drift on what `any` means or
 * on what a hold says. See that file's header for the whole model.
 */
import {
  describeVoiceIdentity, voiceAtServer, type VoiceAtServer, type VoiceIdentity, type VoiceRowFacts,
} from '../shared/crucible/voice-identity';
import {
  decideWaitFor,
  holdBusy,
  RETIRED_LOCAL_NARRATOR_VENUE,
  WAIT_FOR_ANY,
  type ServerState,
  type WaitForServer,
} from '../shared/queue/wait-for';
/*
 * ONE SLOT SET PER MACHINE — the capacity model, pure and shared so the bench
 * and this scheduler count the same slots. crucible `docs/PHASE7-LANES.md`
 * §2.4; see that file's header for why the counts are of BOOKFORGE's own work
 * and never of a server's capacity.
 */
import {
  cloudLaneOf,
  gpuHoldCharges,
  gpuHoldOf,
  gpuHoldWords,
  boundServerOf,
  onItsCard,
  runHasStarted,
  runWantsItsCard,
  isCloudLane,
  isTravellingGpuStep,
  longformAlignCharged,
  LONGFORM_ALIGN_SET,
  slotSetForStep,
  serverOfCloudLane,
  slotSetOccupancy,
  slotSets,
  slotsOf,
  LOCAL_WORK_SET,
  WAIT_STEP_CAP,
  type EngineUpstreams,
  type SetOccupancy,
  type SlotSet,
} from '../shared/queue/slot-sets';
import {
  crucibleServedClassesOf, crucibleServesClass,
  onCrucibleRecordChanged,
} from './crucible/routes';
import { isUpstreamModelId } from './crucible/text-acts';
import { engineLanes } from './crucible/engine-lanes';
import { JOB_GERUND } from '../shared/queue/job-words';
// The rate anchor's rule lives beside the window it opens — see `rateAnchor`.
import { rateAnchor, rateSeriesChanged, type RateAnchor } from '../shared/queue/rate-window';
import { stopSentence, userStopped, type StopReason } from '../shared/queue/stop-reason';
/*
 * THE ONE RULE FOR "WHICH PROJECT IS THIS ROW ABOUT", borrowed from the step
 * modules rather than restated here. It is a pure function over a config and an
 * artifact (no Electron, no window), which is why the engine can import it from
 * `queue-steps/runtime` without the cycle that module's other exports would
 * imply — everything it imports is `import type`.
 */
import { busyLineOf, projectDirForStep, removedLineOf, transientLineOf } from './queue-steps/runtime';
/*
 * WHERE A FAILURE GOES SO IT IS STILL THERE TOMORROW.
 *
 * The queue's own account of a failure lived in exactly two places, and both
 * were erasable: the dev terminal, and `step.error` — which a Retry press or a
 * resumable stop used to delete (bug hunt 2026-09-20, F7/P6). So the night a
 * Foundry clean died on an ENOENT left nothing on disk at all. The rolling
 * logger is the durable third: `~/Library/Logs/BookForge/bookforge.log`, the
 * file `initializeLoggers` opens at startup.
 *
 * Safe for the keepers, which is why it is imported rather than wired through
 * a host: `getMainLogger()` constructs a logger that touches no filesystem
 * until `init()` has opened its stream, and an uninitialised one writes to the
 * console only.
 */
import { getMainLogger } from './rolling-logger';
import { renameWithRetry } from './fs-retry';

// ────────────────────────────────────────────────────────────────────────────
// The step-module contract
// ────────────────────────────────────────────────────────────────────────────

/** A progress report from a running step. Merged onto the step by `report`. */
export interface StepReport {
  percent?: number;
  message?: string;
  /**
   * What the running stage is doing.
   *
   * OMITTED means "no opinion, leave it alone" — a one-off event (a download
   * note) carries none, and blanking on every unrelated emit would flicker the
   * line away mid-run. `null` means "there is nothing to say now", and CLEARS
   * it.
   *
   * The distinction is load-bearing and was missing: with `undefined` serving
   * both roles, a detail could be set and never removed. "Loading model
   * weights…" is set when a worker starts loading and cleared when it finishes
   * — and the clear was dropped, so the queue announced that a model was
   * loading for the entire nine hours after it had loaded (Owen, 2026-08-19).
   */
  detail?: string | null;
  /** Stage bars. Nullish-kept, for the same reason. */
  stages?: JobStageProgress[];
  /**
   * The batch currently decoding. REPLACED, not kept — pass `null` to clear.
   * A landed batch must not leave a full secondary bar under a chunk bar that is
   * moving again.
   */
  activeBatch?: ActiveBatchProgress | null;
  /** Counted work inside the preparing stage. REPLACED, not kept — see above. */
  prep?: PrepSubProgress | null;
  /**
   * Which pass a Foundry row's counts are counting. Set on every count, because
   * a run can change pass mid-flight (the endpoint route rasterises the whole
   * book before it reads it) and a stale phase would label pages as blocks.
   */
  foundryPhase?: 'render' | 'read' | 'translate' | 'clean' | 'triage' | 'rank' | 'verify';
  /** Measurements. Merged key by key; a key that is absent is left alone. */
  metrics?: Partial<StepMetrics>;
}

export interface StepRunContext {
  readonly jobId: string;
  readonly stepId: string;
  readonly step: QueueStep;
  readonly job: QueueJob;
  /**
   * What this step reads: its parent's output, or its own `sourceRef` when the
   * parent is SOURCE. Never null — a step with neither is refused at compose
   * time, so a module may rely on this.
   */
  readonly input: ArtifactRef;
  readonly signal: AbortSignal;
  report(update: StepReport): void;
  /**
   * THE CARD IS FREE AND THIS STEP IS NOT DONE — give the GPU slot back now.
   *
   * ── The defect (measured on the Mac, 2026-09-19) ─────────────────────────
   *
   * A narration run is already two rows — the render on the GPU, the assembly
   * on the CPU — and the hand-off between them works: `reassembly` claimed its
   * CPU slot 1 ms after the narration settled. What did not work is the END of
   * the render row. Crucible unloaded the voice at 12:57:49, the post-render
   * alignment failed at 12:58:03 (`tts.log`), and the row held the GPU slot
   * until 13:05:42 — seven minutes and thirty-eight seconds in which the only
   * thing happening was `cacheSessionToProject` copying the rendered sentences
   * onto the library volume. Owen: *"it just sits in the gpu slot for another
   * 10 minutes after alignment fails. a timeout? it takes up the slot."* It was
   * not a timeout. The card was free and the next book could not have it.
   *
   * ── Why this is not a second owner of the resource ──────────────────────
   *
   * {@link StepModule.resource} answers *what does this step contend for, given
   * its config*, and it is asked once, before the step runs. That single answer
   * is a LIE for a step whose card work ends before the step does, and no
   * config can fix it: the same narration row is GPU work for its render and
   * local file work for its publish. This is the same owner — the module —
   * answering the same question at the one moment the answer changes. The
   * engine still owns the accounting; nothing else may write `step.resource`.
   *
   * ONE DIRECTION ONLY. A step may give the card back; it may never take it
   * again, because nothing re-admits a running step and a step that re-claimed
   * would be a second render on a card the pump has already given away.
   *
   * WHAT IT DOES: the step is recharged to this machine's CPU pool (its
   * `venue` is cleared with its `resource` — see {@link QueueStep.venue}) and
   * the pump runs. The step keeps running and settles exactly as it would have.
   * It is RECORDED into the CPU pool rather than admitted to it: the work is
   * already happening, and the count is what stops the pump starting a third
   * CPU job on top of it.
   *
   * WHAT IT NO LONGER DOES (Owen, 2026-09-20): free the card for another book.
   * A book is atomic on the card — `gpuHoldOf` keeps the run's slot charged
   * until its last GPU step is terminal — so what this hands back is the POOL
   * ENTRY, not the machine. A run of two GPU steps used to give the card away
   * here and then queue for it again behind its own tail; see `handOverGpuSlot`.
   *
   * `reason` is said in the log and is the step's own words for why the card is
   * free — "the render and the alignment have settled".
   */
  releaseGpu(reason: string): void;
}

export interface StepModule {
  readonly type: JobType;
  /**
   * The artifact kind this step reads — or a LIST of the kinds it legitimately
   * takes, or null when it reads whatever it is pointed at and validating the
   * kind would be a lie (a pass reads the project's book, which the project owns
   * rather than the previous step).
   *
   * A list is not the same statement as null. Null switches the check off; a
   * list keeps it and widens it, which is what the two enhancement passes need —
   * each reads a narration's session when it goes first and the other pass's
   * sentences when it goes second, and nothing else.
   */
  readonly consumes: ArtifactKind | readonly ArtifactKind[] | null;
  readonly produces: ArtifactKind;
  /**
   * Which pool this step contends for, given its config. A function because the
   * answer depends on the config: a translate pass against Claude is network
   * latency and belongs in the cpu pool; the same pass against Ollama is the GPU.
   */
  resource(config: Record<string, unknown>): StepResource;
  /**
   * WHICH MACHINES THIS STEP CAN RUN ON (crucible `docs/PHASE7-LANES.md` §4).
   *
   * Absent means `local`, and defaulting to `local` is the whole safety
   * property: **a step that has not been taught to travel does not travel.** A
   * module that spawns a python env here keeps behaving exactly as it does now,
   * and registering a Crucible server can never silently break a render. The
   * alternative default would hand a locally-spawning step a remote machine,
   * and it would either fail on a path that does not exist or — far worse — run
   * locally while occupying a remote slot.
   *
   * A function of the config for `resource`'s reason: the same step can be a
   * different thing depending on what it was asked to do.
   */
  machines?(config: Record<string, unknown>): 'local' | 'any';
  /**
   * DOES THIS STEP'S WORK REACH A CRUCIBLE AS A RUN OF CHAT COMPLETIONS against
   * one resident model?
   *
   * Read by the scheduler for exactly ONE decision: when the step in front of
   * this one finishes, may the run's Crucible lease be KEPT OPEN for it, or must
   * it be given back? A row that cleans and then simplifies holds one lease
   * across both; a row that cleans and then assembles gives the card back the
   * moment the cleaning is done, because an hour of ffmpeg has no business
   * holding somebody's model (`electron/crucible/lease.ts`, ONE LEASE PER ROW).
   *
   * Default FALSE, and that is the safe direction: an undeclared step ends the
   * run of acts, which is exactly today's behaviour — a lease per act. Declaring
   * it wrongly true would hold a card across work that does not use it.
   *
   * Asked of the CONFIG because a step's provider is a config field: the same
   * translation row leases against `crucible` and leases nothing against Claude.
   *
   * **NOT SUFFICIENT ON ITS OWN for a step that has not started** — which card
   * a queued step would take is `crucibleClass` on the row's server, and the
   * comparison is {@link nextActWouldUseHeldCard}. It IS sufficient for a step
   * that is RUNNING: that act is using the card right now.
   */
  leasesModel?(config: Record<string, unknown>): boolean;
  /**
   * EVERY GPU SUBMIT THIS STEP MAKES WAITS IN THE SERVER'S OWN LINE (crucible
   * docs/QUEUE.md, v1.0.71): its Crucible door submits with `queue`
   * (`shared/crucible/server-queue.ts CRUCIBLE_BATCH_QUEUE`) and holds no
   * lease, chat or stream session that would be refused instead. Such a step
   * is not parked app-side on a card another client is using — it launches
   * and takes its place in that server's FIFO (`WaitForFacts.queuesOnServer`).
   * Absent: the pre-queue behaviour, a busy card parks the row.
   */
  queuesOnServer?(config: Record<string, unknown>): boolean;
  /**
   * THE VOICE THIS STEP RENDERS (BF-16), or undefined for a step that renders none. Present, it turns
   * on admission's voice filter: the step runs only on a server whose live row for the id is this
   * voice and can load it (Owen's ruling 5, `shared/queue/wait-for.ts`). `identity` absent is a row
   * that named the voice by id alone. A config that cannot say is refused by the module, by name.
   */
  voiceNeeded?(config: Record<string, unknown>): { voice: string; identity?: VoiceIdentity } | undefined;
  /*
   * THERE IS NO `leasedModel` HOOK ANY MORE, AND ITS ABSENCE IS THE RULING.
   *
   * It asked a module WHICH model id its act would lease, and the scheduler
   * kept the row's lease only when that id equalled the open lease's subject.
   * Phase 15 took the answer away from this side: the id for an act is the
   * SERVER's (`GET /v1/capability`'s `selected` for the class,
   * `crucible/text-venue.ts` `crucibleActModel`, the one owner), so every
   * module answered `null` and `null` never equals a subject. The comparison
   * therefore matched NOTHING — which is how `pause()` came to close the lease
   * of a step that was still running (bug hunt 2026-09-19, §H).
   *
   * What replaced it is {@link StepModule.crucibleClass} on the row's server —
   * see {@link nextActWouldUseHeldCard} for why the class stands in for the id
   * and what still catches a class whose model moved underneath it.
   */
  /**
   * WHICH CRUCIBLE CAPABILITY CLASS THIS STEP IS, or `null` when it is none.
   *
   * crucible `docs/PHASE15-HOST.md` §5.3: an engine can be configured to
   * forward one of the four llm classes — `clean translate simplify analysis`
   * — to Anthropic, OpenAI or a remote Ollama on the operator's account. A run
   * that goes that way holds no card anywhere, so it takes the engine's
   * `[cloud]` lane instead of its GPU slot (`shared/queue/slot-sets.ts`).
   *
   * To ask "is this row's class routed upstream on the machine it was just
   * placed on" the pump needs the CLASS, and only the step module knows it: a
   * `translation` step is `translate`, a `pass` step is its kind's act, a
   * render is none of them. Declared here rather than derived from the step
   * TYPE in the engine, which would be a fifth private copy of an
   * act-to-step mapping (crucible ARCHITECTURE.md R1) and would be wrong the
   * first time a pass kind moved.
   *
   * `null` — the default, by absence — means "not a routable class", and every
   * such step keeps the venue's GPU slot exactly as before. MUST NOT THROW and
   * must not reach the network: it is called synchronously inside the pump.
   */
  crucibleClass?(config: Record<string, unknown>): string | null;
  /**
   * THE MODEL A PERSON CHOSE FOR THIS STEP in the modal that configured it
   * (Owen, 2026-10-25: *"put the option the user can pick in a dropdown on the
   * modal that configures the job"*), or `null` for the server's own pick. An
   * `<upstream>/<model>` id is forwarded by the server on its account and holds
   * no card, which is the one thing the scheduler reads it for: such a step
   * takes its engine's `[cloud]` lane. MUST NOT THROW and must not reach the
   * network, for `crucibleClass`'s reason.
   */
  chosenModel?(config: Record<string, unknown>): string | null;
  /**
   * Whether stopping this step leaves work that can be picked up. TTS does — the
   * rendered sentences are on disk and a resume skips them — so a stop leaves the
   * step HELD and interrupted rather than cancelled.
   */
  readonly stopIsResumable?: boolean;
  run(ctx: StepRunContext): Promise<ArtifactRef>;
  /**
   * Stop the running work. The abort signal fires either way.
   *
   * The STEP is handed over as well as its id, because not every bridge is keyed
   * by job id: a document stage is claimed by PROJECT, and the project is on the
   * config. A module that had only the id would have to keep a registry of its
   * own to find it again.
   *
   * `opts.reason` is WHOSE GESTURE this is — a person, or the app closing — and
   * it is passed down because a module's own bridge words the stop for the user
   * (`stopParallelConversion` emits the progress line the row keeps). A module
   * that does not word anything ignores it; absent means the same thing it did
   * before this argument existed, a user Stop.
   */
  cancel(stepId: string, step: QueueStep, opts?: { reason: StopReason }): void | Promise<void>;
}

const modules = new Map<JobType, StepModule>();

export function registerStepModule(mod: StepModule): void {
  if (modules.has(mod.type)) {
    throw new Error(`Two step modules claim the job type "${mod.type}". One type, one runner.`);
  }
  modules.set(mod.type, mod);
}

/** For the keeper suite, which registers fakes against a fresh engine. */
export function clearStepModules(): void {
  modules.clear();
}

function moduleFor(type: JobType): StepModule {
  const mod = modules.get(type);
  if (!mod) {
    throw new Error(
      `Nothing in this build knows how to run a "${type}" step, so it cannot be scheduled.`,
    );
  }
  return mod;
}

// ────────────────────────────────────────────────────────────────────────────
// Composition input
// ────────────────────────────────────────────────────────────────────────────

export interface StepSpec {
  type: JobType;
  label: string;
  config: Record<string, unknown>;
  /**
   * Index into THIS spec's `steps` array of the step this one reads. Absent means
   * it reads `sourceRef` — a file the user picked, not a file a step will write.
   */
  parentIndex?: number;
  sourceRef?: ArtifactRef;
  /** Overrides what the module would choose. Used by nothing today; here so a
   *  caller that knows better than the config can say so explicitly. */
  resource?: StepResource;
}

export interface JobSpec {
  title: string;
  projectId?: string;
  documentPath?: string;
  documentLabel?: string;
  /**
   * Set when Foundry ordered this run — see {@link FoundryJobLineage}.
   *
   * CAPTURED AT COMPOSE TIME AND NEVER AFTERWARDS. The invoke that opened the
   * narration modal is the only moment the ledger step is known; by the time a
   * step is running there is nothing left to ask.
   */
  foundry?: FoundryJobLineage;
  steps: StepSpec[];
  /**
   * Whether these steps are runnable the moment they exist. THREE-WAY.
   *
   * `true` — runnable whatever the engine is doing, for work whose ordering was
   * ITSELF the scheduling decision. NO DOOR IN THE APP PASSES IT TODAY: the
   * Foundry host queue did until 2026-09-11, and dropped it because passing it
   * was how a clean-text press started itself on an idle queue (see the ruling
   * in `enqueue` below, and in `foundryHostQueue.enqueue`); main's narration
   * door has only ever used the ordinary one. It stays because the case is
   * real — a caller that can honestly say the press WAS the scheduling — and
   * because `false` is meaningless without it.
   *
   * `false` — held, explicitly. Composing a run must not be the moment it commits
   * the GPU: this is how "queue these four and run them overnight" stays a thing
   * this app can do, and how a plan is parked beside a queue that is already
   * running.
   *
   * `undefined` — the ordinary door, and it follows the engine: held while it is
   * idle (Start is still the gesture that begins the session's work), runnable
   * while it runs (a run added behind a running one joins the run — Owen,
   * 2026-08-23; see the rule in `enqueue`).
   */
  release?: boolean;
}

/** A step appended to a job that already exists — the parent may not have run. */
export interface AppendStepSpec extends Omit<StepSpec, 'parentIndex'> {
  /** An existing step's id, or SOURCE_PARENT. */
  parentStepId: string;
  /**
   * THE SAME STATEMENT {@link JobSpec.release} MAKES, asked at this door.
   *
   * It is here because the staging rule is here too: an append can be the moment
   * a run first acquires a step that asks for a card (`appendStep`'s staging
   * block), and a caller that has already made the scheduling decision must be
   * able to say so at BOTH doors rather than only at the one that happened to be
   * written first. Nothing passes it today, exactly as nothing passes `JobSpec`'s.
   */
  release?: boolean;
}

// ────────────────────────────────────────────────────────────────────────────
// Engine state
// ────────────────────────────────────────────────────────────────────────────

interface EngineConfig {
  /** Where the state file lives — `app.getPath('userData')` in the app. */
  stateDir: string;
  /**
   * Where the RETIRED renderer blob lives, for the one-time migration. Same
   * directory in the app; separate so the keeper suite can point at a fixture.
   */
  legacyQueueFile?: string;
}

let config: EngineConfig | null = null;
let jobs: QueueJob[] = [];
let running = false;
/**
 * IS THE APP ON ITS WAY OUT — set once by {@link shutdown} and never cleared.
 *
 * It is the default half of {@link StopReason}: from the moment `before-quit`
 * has told this engine the app is closing, a stop that reaches `cancel()`
 * without naming a reason is the CLOSE, not a person. Nothing in the quit chain
 * can enumerate every door a stop might come through in the seconds that
 * follow — the renderer is still alive and its window still has buttons — so
 * the fact lives on the process rather than being threaded through callers
 * (bug hunt 2026-09-20, S12; the bridge keeps the twin of this flag for the
 * same reason).
 */
let closing = false;
let listeners: Array<(snapshot: QueueSnapshot) => void> = [];

/** One entry per RUNNING step. The whole cancel story, in one place. */
interface RunningStep {
  jobId: string;
  stepId: string;
  type: JobType;
  abort: AbortController;
  resource: StepResource;
  /** Set when the user asked for this to stop, so the outcome is read as a stop. */
  stopRequested: boolean;
  /**
   * WHOSE GESTURE the stop above was, carried from the door that asked for it
   * to `settleStep`, which is where the step records it. Absent until something
   * asks to stop.
   */
  stopReason?: StopReason;
  /**
   * The press was a STOP (the work is to be kept), not a removal — `cancel`'s
   * `resumable` option. Read by `settleStep` to send the run back to Pending.
   */
  stopKeepsRun?: boolean;
}
const runningSteps = new Map<string, RunningStep>();

function stateFile(): string {
  if (!config) {
    throw new Error('The queue engine was used before it was configured with a state directory.');
  }
  return path.join(config.stateDir, 'queue-engine.json');
}

function legacyFile(): string {
  if (!config) {
    throw new Error('The queue engine was used before it was configured with a state directory.');
  }
  return config.legacyQueueFile ?? path.join(config.stateDir, 'queue.json');
}

// ────────────────────────────────────────────────────────────────────────────
// Publication
// ────────────────────────────────────────────────────────────────────────────

/**
 * Where the queue publishes. Called with the WHOLE list on every change — the
 * renderer patches nothing, it replaces, so there is no way for a mirror to
 * drift from the truth by missing one event.
 */
export function onQueueChanged(listener: (snapshot: QueueSnapshot) => void): () => void {
  listeners.push(listener);
  return () => { listeners = listeners.filter((l) => l !== listener); };
}

/**
 * What a step that just ended has to say to the rest of the app.
 *
 * Separate from `onQueueChanged` because it is an EVENT and not a state: linking
 * the finished audio into the project, filing its analytics and refreshing the
 * shelf must happen once, on the transition, and a listener that had to diff two
 * snapshots to find that transition would fire twice the first time it lost one.
 */
export interface StepFinished {
  jobId: string;
  stepId: string;
  type: JobType;
  label: string;
  projectId?: string;
  success: boolean;
  /**
   * What the step SETTLED AS, which `success` cannot express.
   *
   * `success` is a boolean over three outcomes: it finished, it failed, or the
   * USER STOPPED IT. A stop settles as `held` + `wasInterrupted` — resumable,
   * deliberate, and not news — but it reported `success: false` with no error,
   * so every listener that branched on the boolean announced "Run failed … no
   * reason given" for a button the user had just pressed themselves.
   *
   * Carried as the status rather than a `stopped` flag because the status is the
   * fact; a flag would be this one consumer's question baked into the event.
   */
  status: StepStatus;
  outputPath?: string;
  error?: string;
  analytics?: unknown;
  completionNotes?: string[];
}

let finishListeners: Array<(event: StepFinished) => void> = [];

/** A run that left BookForge because a person removed its job from a Crucible's line. */
export interface ServerRemoval { jobId: string; title: string; stepLabel: string; line: string }

let serverRemovalListeners: Array<(event: ServerRemoval) => void> = [];

/**
 * Told when a run is removed because its Crucible job was taken out of the
 * server's line by a person (see the removed arm in `settleStep`). Main turns it
 * into a notice; the engine itself knows nothing about windows.
 */
export function onRunRemovedByServer(listener: (event: ServerRemoval) => void): () => void {
  serverRemovalListeners.push(listener);
  return () => { serverRemovalListeners = serverRemovalListeners.filter((l) => l !== listener); };
}

function announceServerRemoval(event: ServerRemoval): void {
  for (const listener of serverRemovalListeners) {
    try { listener(event); } catch (err) { console.error('[QUEUE-ENGINE] a server-removal listener threw:', err); }
  }
}

export function onStepFinished(listener: (event: StepFinished) => void): () => void {
  finishListeners.push(listener);
  return () => { finishListeners = finishListeners.filter((l) => l !== listener); };
}

function announceFinished(event: StepFinished): void {
  for (const listener of finishListeners) {
    try {
      listener(event);
    } catch (err) {
      console.error('[QUEUE-ENGINE] a step-finished listener threw:', err);
    }
  }
}

/**
 * EVERY SLOT SET THAT EXISTS RIGHT NOW, composed from the routing record and
 * what is running.
 *
 * Asked on every snapshot rather than cached, so a server enabled a second ago
 * has its lane before the next pump. The routing read behind `host.routing()`
 * is itself cached (`electron/queue-ipc.ts`), so this is a map over three rows.
 */
function currentSlotSets(): SlotSet[] {
  const occupied: string[] = [];
  for (const job of jobs) {
    for (const step of job.steps) {
      if (step.status !== 'running') continue;
      const id = slotSetForStep(job, step);
      if (id !== null && !occupied.includes(id)) occupied.push(id);
    }
  }
  /*
   * A HELD CARD IS NOT ADDED TO `occupied`, and that is deliberate (2026-09-20).
   *
   * `occupied` keeps a switched-off server's set on the bench while something of
   * ours is still there (§4.3), and it is keyed by the SET a step is charged to.
   * A hold is keyed by the run's assigned SERVER NAME (`gpuHoldOf`), and the two
   * are the same string for every ordinary registration but not for an
   * orchestrator alias, where `engineLaneId` folds the name onto the engine's
   * lane. Pushing the raw name here would draw a second, empty row for the same
   * card — which is exactly what `slot-sets`' own keeper caught. The gap it
   * leaves is the pre-existing one: a server switched off in the seconds between
   * two of a book's GPU acts loses its row until the next act starts, the same
   * as a queued travelling row of that run has always behaved.
   */

  let rankedServers: { name: string; enabled: boolean }[] = [];
  //: Still derived, for the upstream and role reads below — those are asked of
  //: the servers the queue may actually use.
  let enabledServers: string[] = [];
  const host = crucibleHost;
  if (host !== null) {
    try {
      const record = host.routing();
      // THE RANKED ARRAY, WHOLE AND IN ORDER. Splitting it into on/off lists is
      // what made a card jump when its switch was flipped: two lists cannot
      // interleave, so every disabled row landed after every enabled one.
      rankedServers = record.ranked.map((row) => ({ name: row.name, enabled: row.enabled }));
      enabledServers = rankedServers.filter((row) => row.enabled).map((row) => row.name);
    } catch {
      /*
       * A CORRUPT ROUTING RECORD IS REFUSED AT ADMISSION, in `routing.ts`'s own
       * words, and every travelling row carries them (`crucibleAdmission`). The
       * bench still has to draw, so it draws the sets that need no record —
       * whatever is running, the legacy spawn, and BookForge's own work. It
       * does not invent a server, and no claim can go to one it cannot name.
       */
    }
  }

  /*
   * ONE ENTRY PER ENABLED SERVER, always, because `slotSets` refuses a name it
   * was told nothing about.
   *
   * ── THE CLOUD LANE IS DRAWN FOR OUR OWN WORK, NOT FOR A SERVER ROUTE ──────
   *
   * It used to be drawn when a server routed one of its classes upstream —
   * Owen, 2026-10-18: *"only draw the lane when one route is actually set to
   * upstream"*, after a bench showed two "routed elsewhere" slots that nothing
   * could fill. On 2026-10-25 the route left the server and became the JOB's
   * choice (*"put the option the user can pick in a dropdown on the modal that
   * configures the job"*), so the same ruling now reads: draw the lane while a
   * step of ours that is not finished has chosen an upstream model. With none,
   * no server has a lane and the bench is as clean as the 10-18 ruling wanted;
   * with one, every enabled server has the lane it could be admitted into,
   * because which server a waiting row lands on is not decided until it does.
   */
  const cloudWanted = jobs.some((job) => job.steps.some((step) => {
    if (TERMINAL_STEP_STATUSES.has(step.status)) return false;
    const chosen = modules.get(step.type)?.chosenModel?.(step.config ?? {}) ?? null;
    return chosen !== null && isUpstreamModelId(chosen);
  }));
  const upstreamsNow: EngineUpstreams = cloudWanted ? 'routed' : 'none';
  const upstreams: Record<string, EngineUpstreams> = {};
  for (const name of enabledServers) upstreams[name] = upstreamsNow;

  /*
   * …AND WHICH OF THEM HAS A CARD AT ALL. A registered address can be an
   * ORCHESTRATOR (crucible PHASE17 §1) — zero job types, one engine managed,
   * capability read through to it — and a GPU row for one is a lane the
   * scheduler could claim into that nothing can serve. Owen, 2026-09-15:
   * *"crucible on windows is a passthrough orchestrator so it shouldnt show
   * up."* Same record, same reason it is read here and not through the host.
   */
  const lanes = engineLanes(rankedServers, undefined, occupied.map((id) => serverOfCloudLane(id) ?? id));
  const roles = lanes.roles;
  rankedServers = lanes.ranked;
  for (const row of rankedServers) if (row.enabled) upstreams[row.name] = upstreamsNow;

  /*
   * AND WHETHER THE LEGACY GPU ROW EXISTS AT ALL — read off the same jobs the
   * `occupied` pass above reads, with `slotSetForStep`, so the row is present
   * for exactly the steps this scheduler would send there. Owen, 2026-09-15:
   * *"without a crucible server, there is no gpu slot, because bookforge
   * shouldnt know how to drive gpu work in-app."*
   *
   * Computed here rather than inside `slotSets` because that module takes facts
   * and never a snapshot — which is what keeps it drivable by a keeper with no
   * engine — and computed with the shared function rather than by listing the
   * step kinds, so this and the bench cannot disagree about a row.
   */
  return slotSets({
    rankedServers,
    upstreams,
    roles,
    occupied,
    alignerCharged: longformAlignCharged({ jobs }),
  });
}

/**
 * EVERY REGISTERED SERVER AND WHETHER IT IS ANSWERING, for the snapshot.
 *
 * The scheduler has always known this — `serverState` is what `decideWaitFor`
 * reads to hold a row whose machine is down — and until now it was the only
 * reader. So the queue page drew a lane per engine with no idea whether the
 * engine was there, and an operator whose Mac was asleep saw a healthy-looking
 * lane and books that never started.
 *
 * Read from {@link serverState} and NOT from a second cache. One observation,
 * one owner: a page that polled on its own would show a different answer from
 * the one admission is acting on, and the two would disagree exactly when it
 * mattered.
 *
 * `[]` when no routing host is wired, or when the record will not parse. That
 * is not a fallback hiding a bug: this is what a surface DRAWS, the decision it
 * belongs to is made in `crucibleAdmission`, which refuses BY NAME in both
 * cases and puts the record's own repair sentence on every travelling row, and
 * throwing here would take the whole snapshot — and with it the bench, the
 * plans and the history — down over a list of machines.
 */
function currentServerReach(): ServerReach[] {
  const host = crucibleHost;
  if (host === null) return [];
  let ranked: readonly WaitForServer[];
  try {
    ranked = host.routing().ranked;
  } catch {
    return [];
  }
  return ranked.map((row) => {
    const state = serverState(row.name);
    /*
     * `enabled` is the OPERATOR'S switch and `reach` is the MACHINE'S answer,
     * side by side and never folded together. A disabled server is reported
     * `unknown` because nothing asks it — which is the truth, not a gap — and a
     * surface that turned "unreachable" into "off" would disable hardware
     * nobody chose to disable.
     */
    // What this engine has published it will serve, for the bench's drop
    // refusal. Empty until coordination reads it, so nothing is refused on a
    // fresh launch (`crucible/routes.ts`, `crucibleServedClassesOf`).
    const served = crucibleServedClassesOf(row.name);
    // The last shadow the poll saw, while the server is enabled. A disabled
    // server is not polled, so anything remembered about it is stale.
    const shadow = row.enabled ? (lastShadows.get(row.name) ?? null) : null;
    const base = { name: row.name, enabled: row.enabled, servedClasses: served, shadow };
    switch (state.kind) {
      case 'ready': return { ...base, reach: 'ready' as const, detail: null };
      case 'unreachable':
        return { ...base, reach: 'unreachable' as const, detail: state.detail };
      case 'busy':
        return { ...base, reach: 'busy' as const, detail: state.line };
      default: return { ...base, reach: 'unknown' as const, detail: null };
    }
  });
}

export function snapshot(): QueueSnapshot {
  // A deep-enough copy: the mirror must not be able to reach back into the truth.
  return {
    running,
    slotSets: currentSlotSets(),
    servers: currentServerReach(),
    ...(gpuThermal === null ? {} : { gpuThermal: { ...gpuThermal } }),
    jobs: jobs.map((job) => ({
      ...job,
      steps: job.steps.map((step) => ({
        ...step,
        progress: { ...step.progress },
        metrics: { ...step.metrics },
        output: step.output ? { ...step.output } : undefined,
      })),
    })),
  };
}

/**
 * Progress is coalesced; structure is not.
 *
 * A run emits hundreds of progress lines a minute and every one of them would
 * otherwise be a whole-list broadcast and a whole-file write. Ten a second is
 * faster than a screen refreshes and cheap enough to persist. A STRUCTURAL change
 * — a step started, finished, was cancelled, a job was added — publishes and
 * writes immediately, because those are the facts a crash must not lose.
 */
const PROGRESS_FLUSH_MS = 100;
const PROGRESS_PERSIST_MS = 2000;
let progressDirty = false;
let progressTimer: ReturnType<typeof setTimeout> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Admission is the one refusal nothing else re-triggers. Every other "not yet"
 * resolves through a state change that calls pump() — a step lands, a slot
 * frees, the user presses Start. The external GPU lock and a foreign arbiter
 * holder clear WITHOUT touching this engine: the training chain deletes its
 * lock file and nothing here hears it. So a pump that refused a step on
 * admission arms a recheck, and the recheck disarms itself the first time
 * nothing is being held back.
 */
let admissionRecheckMs = 15_000;
let admissionRecheckTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * THE BOOK'S OWN PREVIOUS ACT IS STILL CLOSING — a cool-off of seconds, and it
 * is emphatically not the 15 s one above.
 *
 * Owen's ruling of 2026-09-20 keeps a book's card across its GPU steps
 * (`gpuHoldOf`), so the only thing that can refuse the next act on that machine
 * is the act before it, on the same book, finishing its teardown — Crucible
 * unloading a voice, a row lease closing. That is seconds away and nothing
 * about the server is wrong, so the row is re-asked on a short cadence.
 *
 * NOTHING SERVER-WIDE IS WRITTEN FOR IT. `busyHolds` is keyed by server and
 * means *somebody holds that machine*; our own tail is not somebody, and
 * recording it there would hold every OTHER book off a card that is about to be
 * free — and for fifteen seconds rather than two.
 */
let heldJobRecheckMs = 2_000;
let heldTailRecheckTimer: ReturnType<typeof setTimeout> | null = null;
/** stepId → the moment it may be tried again. Cleared when it is. */
const heldTailParks = new Map<string, number>();

/**
 * A STEP HELD OFF FOR ONE ADMISSION TICK AFTER A TRANSPORT FAILURE — Contract
 * 1 of the bug hunt, 2026-09-20 (C1/Q3).
 *
 * Keyed by STEP and not by server, which is the whole distinction from
 * `busyHolds`: a `409` is a fact about a MACHINE that every book bound for it
 * shares, and a reset socket is a fact about one conversation. Holding a
 * server off because one row's stream dropped would park every other book on a
 * jam nobody reported.
 *
 * The pump reads it for steps of EVERY resource — a transport failure is not
 * about a card — and `launch` clears it, so a step that starts leaves nothing
 * behind in the map.
 */
const transientParks = new Map<string, number>();

/**
 * THE BENCH IS COMPOSED FROM A RECORD THAT LEARNS, SO IT REPUBLISHES WHEN IT
 * DOES.
 *
 * ── The defect, measured 2026-09-15 ────────────────────────────────────────
 *
 * Owen's bench drew eight slots where four belong — `local` and `mac` each with
 * a phantom `— routed elsewhere` lane — while `GET /api/queue/snapshot` against
 * the SAME running process answered three sets and no lane. The renderer asks
 * for one snapshot as it boots and then only ever replaces it from this
 * publication (`QueueService`). Every other publication is a STRUCTURAL change
 * in the queue: a step landed, a run was added, Start was pressed. With an empty
 * queue there are none, ever.
 *
 * And the facts the bench is composed from are not the queue's. Whether an
 * engine has an upstream, and whether an address is an engine at all, are learnt
 * a second or two after the window opens — coordination and the start-up reads —
 * and every one of them is `unknown` until then, which deliberately DRAWS the
 * row and the lane. So the first snapshot is the conservative one by design, and
 * before this nothing ever replaced it.
 *
 * ── Why this and not an earlier read ───────────────────────────────────────
 *
 * Moving the reads before the window would only narrow the window: one of them
 * is a file, but the rest are HTTP to a WSL guest and a Mac, and a machine that
 * is asleep answers when it answers. `unknown → draw it` stays the rule (it is
 * what stops a running upstream-routed row being stranded by a hidden lane); the
 * fix is that the moment it stops being unknown is a moment the bench hears
 * about. Nothing polls: the record announces, and it announces only when an
 * ANSWER changes.
 *
 * A pump is deliberately NOT started from here. A row held at admission because
 * a route was `unknown` is already re-tried by `admissionRecheckTimer`, which
 * exists for exactly the refusals nothing else re-triggers; starting work from a
 * record listener would give this module a second door into the scheduler.
 */
let unsubscribeCrucibleRecord: (() => void) | null = null;

function watchCrucibleRecord(): void {
  if (unsubscribeCrucibleRecord !== null) unsubscribeCrucibleRecord();
  unsubscribeCrucibleRecord = onCrucibleRecordChanged(() => { publish(); });
}

/**
 * PUSH THE SNAPSHOT WITHOUT CHANGING THE QUEUE — for a fact the queue carries
 * but does not own.
 *
 * The registry and the rank record are those facts: they live in their own
 * files (`electron/crucible/{servers,routing}.ts`), they ride on the snapshot
 * as `slotSets` and `servers` so the bench can draw them, and adding, removing,
 * re-ranking or switching a machine alters nothing in `jobs[]`. `changed()`
 * would be wrong — it PERSISTS, and writing `queue-engine.json` because
 * somebody registered a server that is not in it is a file write for nothing,
 * on the same main thread a render is reporting progress to.
 *
 * Same reason `watchCrucibleRecord` publishes rather than `changed()`s when the
 * capability record learns something.
 */
export function publishSnapshot(): void {
  publish();
}

function publish(): void {
  // Whatever just changed may have moved the queue between polling tiers.
  retuneReachSweep();
  const snap = snapshot();
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch (err) {
      console.error('[QUEUE-ENGINE] a queue:changed listener threw:', err);
    }
  }
}

function touchProgress(): void {
  progressDirty = true;
  if (!progressTimer) {
    progressTimer = setTimeout(() => {
      progressTimer = null;
      if (!progressDirty) return;
      progressDirty = false;
      publish();
    }, PROGRESS_FLUSH_MS);
    if (typeof progressTimer.unref === 'function') progressTimer.unref();
  }
  if (!persistTimer) {
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void persist();
    }, PROGRESS_PERSIST_MS);
    if (typeof persistTimer.unref === 'function') persistTimer.unref();
  }
}

function changed(): void {
  progressDirty = false;
  publish();
  void persist();
}

// ────────────────────────────────────────────────────────────────────────────
// Persistence
// ────────────────────────────────────────────────────────────────────────────

const STATE_VERSION = 1;

/**
 * WRITE THE FILE WHOLE OR NOT AT ALL — and leave exactly ONE tmp name behind
 * while doing it.
 *
 * ── The fixed name (bug hunt 2026-09-20, Q10/P7) ────────────────────────────
 *
 * This minted `${target}.tmp-${pid}-${Date.now()}` — unique per write — so a
 * process killed between the open and the rename orphaned a file FOREVER, and
 * nothing ever swept them: 17 of them in userData, 12 zero-byte, three
 * complete snapshots, one of them 63 KB against a live file of 45 KB. A fixed
 * `${target}.tmp` self-heals, because the next write truncates it — and the
 * uniqueness bought nothing, since {@link persist} serialises every write
 * through one promise chain, so two of them cannot be in flight at once.
 * `in-flight-ledger.ts` has spelt it this way all along.
 *
 * ── The fsync ───────────────────────────────────────────────────────────────
 *
 * A rename is atomic against a CRASH and says nothing about a power cut: the
 * directory entry can land while the file's own blocks are still in the page
 * cache, leaving a correctly-named empty queue. The library's rule is the
 * stricter one (write to staging, fsync, move), and the queue — which holds
 * the record of a nine-hour narration's resume point — is not owed less.
 */
async function atomicWrite(target: string, content: string): Promise<void> {
  const tmp = `${target}.tmp`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const handle = await fs.open(tmp, 'w');
  try {
    await handle.writeFile(content, 'utf-8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameWithRetry(tmp, target);
}

/**
 * THE ORPHANS OF THE OLD UNIQUE-NAMED WRITES, swept once per configure.
 *
 * Every one of them is dead by construction — `loadState` reads `stateFile()`
 * exactly and nothing else ever looks at a `.tmp-*` — so there is no file here
 * whose loss could cost anything, and leaving them was 17 files and counting
 * in a directory an operator reads when something has gone wrong.
 *
 * `.corrupt-*` is NOT swept: that is a preserved queue somebody may want to
 * read, and it is named so it survives.
 *
 * Best-effort and never a gate: a sweep that threw would take startup down
 * over litter (`startQueueEngine` is awaited, main.ts).
 */
async function sweepOrphanedTmpWrites(): Promise<void> {
  const target = stateFile();
  const dir = path.dirname(target);
  const prefix = `${path.basename(target)}.tmp-`;
  try {
    for (const name of await fs.readdir(dir)) {
      if (!name.startsWith(prefix)) continue;
      await fs.unlink(path.join(dir, name)).catch(() => { /* gone already */ });
    }
  } catch { /* no directory yet, or unreadable: nothing to sweep */ }
}

let persisting: Promise<void> = Promise.resolve();

/** Write the whole state. Serialized: two writes must not interleave a rename. */
export function persist(): Promise<void> {
  if (!config) return Promise.resolve();
  const body = JSON.stringify({
    version: STATE_VERSION,
    running,
    jobs,
    savedAt: new Date().toISOString(),
  }, null, 2);
  persisting = persisting
    .then(() => atomicWrite(stateFile(), body))
    .catch((err) => { console.error('[QUEUE-ENGINE] could not write the queue state:', err); });
  return persisting;
}

// ────────────────────────────────────────────────────────────────────────────
// Composition
// ────────────────────────────────────────────────────────────────────────────

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
}

function buildStep(
  spec: StepSpec | AppendStepSpec,
  parentStepId: string,
  held: boolean,
): QueueStep {
  const mod = moduleFor(spec.type);
  if (parentStepId === SOURCE_PARENT && !spec.sourceRef) {
    throw new Error(
      `The ${spec.label} step reads no earlier step, so it needs a source to read — `
      + 'and none was given.',
    );
  }
  return {
    id: newId('step'),
    type: spec.type,
    label: spec.label,
    config: spec.config,
    parentStepId,
    sourceRef: spec.sourceRef,
    resource: spec.resource ?? mod.resource(spec.config),
    travels: mod.machines !== undefined && mod.machines(spec.config) === 'any',
    // The class the module names for a Crucible, copied on so the scheduler and
    // the bench read it without the registry. Absent when the module names none.
    ...(mod.crucibleClass?.(spec.config) ? { crucibleClass: mod.crucibleClass(spec.config)! } : {}),
    status: held ? 'held' : (parentStepId === SOURCE_PARENT ? 'queued' : 'waiting'),
    progress: {},
    metrics: {},
    addedAt: new Date().toISOString(),
  };
}

/**
 * What a step will read, as a list — one entry for the ordinary case, several
 * for a step that genuinely takes either of two artifacts.
 *
 * The two enhancement passes are the case that needed this: a denoise reads a
 * narration's SESSION when it runs first and another pass's SENTENCES when it
 * runs second, and so does a conversion, because the user picks which of the two
 * goes first (Owen's ruling, 2026-08-29). Saying only one of the kinds would
 * refuse half of the orders the dialog can express; saying `null` — the escape
 * `reassembly` uses — would switch the check off for a step that really does
 * have a rule about what it can read.
 */
function consumedKinds(mod: StepModule): readonly ArtifactKind[] | null {
  if (mod.consumes === null) return null;
  return typeof mod.consumes === 'string' ? [mod.consumes] : mod.consumes;
}

/** "a sentences", or "a sentences or an audio-session" — the wanted half of the
 *  refusal, phrased the same whether one kind is legitimate or several. */
function kindsPhrase(kinds: readonly ArtifactKind[]): string {
  return kinds.map((k) => `a ${k}`).join(' or ');
}

/** Refuse a chain whose steps cannot read each other, at COMPOSE time. */
function checkLineage(child: QueueStep, parent: QueueStep | null): void {
  const mod = moduleFor(child.type);
  const kinds = consumedKinds(mod);
  if (kinds === null) return;
  if (kinds.length === 0) {
    throw new Error(
      `${child.label} declares that it reads nothing at all, which no step may do: a step that `
      + 'takes no input cannot be scheduled behind anything. This is a bug in its step module.',
    );
  }
  if (!parent) {
    const kind = child.sourceRef?.kind;
    if (kind === undefined || !kinds.includes(kind)) {
      throw new Error(
        `${child.label} reads ${kindsPhrase(kinds)}, and it was pointed at `
        + `${kind ? `a ${kind}` : 'nothing'}.`,
      );
    }
    return;
  }
  const parentMod = moduleFor(parent.type);
  if (!kinds.includes(parentMod.produces)) {
    throw new Error(
      `${child.label} reads ${kindsPhrase(kinds)}, and ${parent.label} writes `
      + `${parentMod.produces === 'none' ? 'nothing another step can read' : `a ${parentMod.produces}`}.`,
    );
  }
}

/** Put a whole run in the queue. Held unless the caller says otherwise. */
/**
 * Options for a caller that cannot be re-entered.
 *
 * `deferPump` — mint the row, notify, and decide what runs on a LATER turn.
 *
 * ── The one caller that needs it, and why it is not the default ─────────────
 *
 * `enqueue` ends with `changed(); pump();`, inline, same tick. `pump()` calls
 * `void launch(...)`, and `launch` runs synchronously as far as
 * `await mod.run(ctx)` — which itself runs synchronously as far as the module's
 * first await. So a step can begin EXECUTING inside the enqueue that created it.
 *
 * For every caller in this app that is exactly right: the press wants the work
 * started, and the stack it started on is this one.
 *
 * It is wrong for the Foundry host queue (electron/foundry-host-queue.ts). There,
 * enqueue is called BY Foundry, from inside its own IPC handler, and the step
 * this engine would pick runs by calling back INTO Foundry (`runJob`). Pumping
 * inline re-enters Foundry from inside its own enqueue, before that call has even
 * returned the row it is waiting for. Foundry's agent refused the mirror of this
 * on their side — `exportEpubFromStep` enqueues, so a host act that called it
 * from inside our scheduler would have the scheduler awaiting itself — and this
 * is the same bug with the arrow reversed (agreed on the channel, 2026-08-18).
 *
 * DEFERRED, NOT SKIPPED. The pump still happens, on a clean stack, one turn
 * later; the row is still minted synchronously, which is the guarantee Foundry's
 * shelf actually needs ("pressing Add cannot leave a moment where nothing has
 * appeared").
 */
export interface EnqueueOptions {
  deferPump?: boolean;
}

/**
 * Is the queue MOVING — is there live work here right now?
 *
 * Not `running`, which is a latch: Start sets it and only Pause clears it, so it
 * stays true over a queue that finished everything hours ago. Both halves are
 * needed. Paused with work still queued is not moving (the person took the card
 * back on purpose). Un-paused with nothing left to do is not moving either — it
 * is a queue that has simply stopped, and the next thing added to it deserves
 * the same Start press the first thing did.
 *
 * `waiting` counts: a step whose parent is still rendering is work in flight, and
 * a chain's last step must not read as an idle queue while its first one runs.
 * Nothing dead counts — done, failed, cancelled and held are all resting states.
 */
function queueIsMoving(): boolean {
  if (!running) return false;
  for (const job of jobs) {
    for (const step of job.steps) {
      if (step.status === 'running' || step.status === 'queued' || step.status === 'waiting') {
        return true;
      }
    }
  }
  return false;
}

export function enqueue(spec: JobSpec, opts?: EnqueueOptions): QueueJob {
  if (!spec.steps || spec.steps.length === 0) {
    throw new Error('A queued run with no steps would do nothing, so it is not queued.');
  }
  /*
   * A RUN ADDED TO A QUEUE THAT IS ALREADY MOVING JOINS THE RUN.
   *
   * Owen, 2026-08-23, having queued Wool behind For the Soul of the People:
   * "it finished TTSing and cleared the GPU slot, and assembly entered the CPU
   * slot. I expected wool to take the GPU slot." It did not, and the scheduler
   * was not why — the slot rule had already done its half (assembly took a CPU
   * slot 1 ms after the narration settled, `queue-steps/reassembly.ts`). Wool
   * was simply never RUNNABLE: every enqueue landed `held`, and held steps are
   * never claimed, so the trilogy sat on the shelf behind a press.
   *
   * `held` had one rule — "released only if the caller said so" — and it was
   * answering a question nobody asked twice. Composing a run must not commit the
   * GPU, which is true while the queue is idle: that is what Start is FOR, and a
   * queue that ran the moment you added to it would take the card out from under
   * a person still deciding. But a queue that is MOVING has already been told to
   * go, and each addition restates that. Owen's words, and they are the rule:
   * "I shouldn't have to hit start if the queue is moving. If I add something to
   * the queue but it isn't already moving, don't start it until I hit start."
   *
   * MOVING, not merely un-paused. The distinction is the whole of this decision.
   * `running` is a latch: Start sets it, only Pause clears it, so a queue that
   * drained hours ago is still `running` with nothing in it. Keying off the latch
   * would spin the card up for a book added the next morning, which is the exact
   * surprise the held default exists to prevent. So the question asked is "is
   * there live work here" — anything running, or claimed and about to be.
   *
   * So the rule is three-way, and only the middle one is new:
   *   release === true   → runnable, whatever the engine is doing. No door
   *                        passes it now. The Foundry host queue's did, written
   *                        two days BEFORE this rule existed and never revisited
   *                        against it, which is how "add a cleaning job" started
   *                        one on an idle queue (Owen, 2026-09-11); it now passes
   *                        nothing and takes the answer below, which serves the
   *                        August case too because that queue was moving
   *   release === false  → held, explicitly. STAGING SURVIVES: this is how you
   *                        park a plan beside a live queue, and the keeper's
   *                        "Planned book" is exactly that case
   *   release undefined  → runnable if the queue is moving, held if it is not
   *
   * Not touched, deliberately: `held` is ALSO the resting state of an interrupted
   * step ("Press Start to pick it up from where it got to", the load path). That
   * meaning belongs to a step that already ran and is nobody's business here —
   * this decides the status of a step being born, and a brand-new step has no
   * interrupted past to resume.
   */
  const held = spec.release === undefined ? !queueIsMoving() : spec.release !== true;
  const job: QueueJob = {
    id: newId('job'),
    projectId: spec.projectId,
    // Verbatim, and only when there is one: the field's absence is what tells
    // the node pusher this run belongs on no tree.
    ...(spec.foundry === undefined ? {} : { foundry: spec.foundry }),
    title: spec.title,
    documentPath: spec.documentPath,
    documentLabel: spec.documentLabel,
    steps: [],
    createdAt: new Date().toISOString(),
  };

  spec.steps.forEach((stepSpec, index) => {
    const parentIndex = stepSpec.parentIndex;
    if (parentIndex !== undefined) {
      if (parentIndex < 0 || parentIndex >= index) {
        throw new Error(
          `The ${stepSpec.label} step names step ${parentIndex} as its parent, which is not `
          + 'an earlier step of this run.',
        );
      }
    }
    const parent = parentIndex === undefined ? null : job.steps[parentIndex];
    const step = buildStep(stepSpec, parent ? parent.id : SOURCE_PARENT, held);
    checkLineage(step, parent);
    job.steps.push(step);
  });

  /*
   * WHICH SERVER THIS BOOK WAITS FOR, written HERE and written VISIBLY.
   *
   * §4.2.1a: the default is a setting, and the row displays what it will do.
   * Only a run that carries a step which can travel gets the field at all — a
   * pass, an assembly and a VLM read have no Crucible question to answer, and
   * a field on those would be a value nothing reads (the representable state
   * §4.2.3 spent two drafts removing).
   *
   * `null` from the host means there was nothing to name. The field stays
   * ABSENT and admission says so by name; it is not defaulted to `any`, which
   * would be a silent routing decision nobody made.
   */
  if (crucibleHost !== null && jobTravels(job)) {
    const wanted = crucibleHost.defaultWaitFor();
    if (wanted !== null) job.waitFor = wanted;
  }

  /*
   * ── ADDING A BOOK PUTS IT IN PENDING ────────────────────────────────────────
   *
   * Owen's ruling of 2026-09-15 (`docs/PENDING-QUEUE-AND-GPU-DIAL.md` §1): a
   * book is STAGED before it runs, and Pending is where its server is chosen
   * while nothing about it is committed. See {@link QueueJob.pending} for what
   * that costs and what enforces it.
   *
   * ── Which runs, and why not all of them ─────────────────────────────────────
   *
   * The ones that carry a {@link STAGED_JOB_TYPES} step — a book being
   * NARRATED. Its own note says why that is narrower than "every run that can
   * travel", and the short of it is that a Foundry-ordered text act travels as
   * well, and staging one would put a Send-to-queue gate in front of a button
   * pressed in another application's window. Pending is where tonight's render
   * waits while a person decides which card; it is not a second confirmation on
   * every pass.
   *
   * It is deliberately NOT the same predicate that gates `waitFor` two lines
   * above. Every staged run travels, so it always has a picker to draw, but the
   * converse does not hold and treating them as one fact is exactly the mistake
   * the keeper caught.
   *
   * ── `release: true` still means what it says ────────────────────────────────
   *
   * That flag is a caller stating THE PRESS WAS THE SCHEDULING DECISION (see
   * {@link JobSpec.release}); staging such a run would be this engine overruling
   * a caller that had already answered the question Pending is for. No door in
   * the app passes it today, so today every added book stages.
   *
   * The steps are `held` either way — `held` is computed above from the
   * three-way rule and a pending run is all-held by construction, because
   * `spec.release !== true` is exactly the condition that makes `held` true
   * whenever the queue is idle AND the condition that makes it true here.
   * A pending run composed while the queue was MOVING is the one case where the
   * two differ, and this settles it: the steps are forced held, because a staged
   * book that started itself would be Pending in name only.
   */
  if (jobIsStageable(job) && spec.release !== true) stageRun(job);

  jobs.push(job);
  changed();
  if (opts?.deferPump === true) setImmediate(() => pump());
  else pump();
  return job;
}

/**
 * Hang a step off a job that already exists — INCLUDING off a step that has not
 * run yet.
 *
 * This is the act the old queue could not express. A user who has narrated a book
 * and now wants it assembled chains Assemble onto the narration; if the narration
 * is still queued, the assemble step is `waiting` and the engine resolves its
 * input from the narration's OUTPUT when that lands. The old queue had to be
 * handed the session paths at enqueue time, before the session existed, which is
 * why the reassembly row carried an empty `sessionId` and re-discovered it with a
 * four-attempt retry ladder at run time.
 */
export function appendStep(jobId: string, spec: AppendStepSpec, opts?: EnqueueOptions): QueueStep {
  const job = requireJob(jobId);
  const parentStepId = spec.parentStepId;
  let parent: QueueStep | null = null;
  if (parentStepId !== SOURCE_PARENT) {
    parent = job.steps.find((s) => s.id === parentStepId) ?? null;
    if (!parent) {
      throw new Error(
        `This run has no step "${parentStepId}", so nothing here can be the one the new `
        + 'step reads.',
      );
    }
    if (parent.status === 'failed' || parent.status === 'cancelled') {
      throw new Error(
        `${parent.label} ${parent.status === 'failed' ? 'failed' : 'was cancelled'}, so it will `
        + 'never write the thing this step would read.',
      );
    }
  }
  // A step appended to a run the user already released is released too: they
  // pressed Start for this run, and holding the new step would leave it sitting
  // behind a queue that is already moving.
  const jobIsHeld = jobStatus(job) === 'held';
  // Asked BEFORE the push, because the whole question below is whether this
  // append is what made the answer change.
  const wasStageable = jobIsStageable(job);
  const step = buildStep(spec, parentStepId, jobIsHeld);
  checkLineage(step, parent);
  if (parent && parent.status === 'done') step.status = jobIsHeld ? 'held' : 'queued';
  job.steps.push(step);
  // A run that acquires its first travelling step acquires the question with
  // it. Same rule as `enqueue`, and never overwritten: a run that already has
  // an answer keeps it, because appending is not a re-routing.
  if (crucibleHost !== null && job.waitFor === undefined && step.travels === true) {
    const wanted = crucibleHost.defaultWaitFor();
    if (wanted !== null) job.waitFor = wanted;
  }

  /*
   * ── AND THE STAGING QUESTION, WHICH THIS APPEND CAN HAVE CHANGED THE ANSWER TO
   *
   * `enqueue` used to be the only place the question was ever asked, and that
   * was true only while a run's FIRST step was the one that decided it. On
   * 2026-09-19 the narration run grew a `prepare` row in front of the render —
   * CPU, `travels: false`, not a {@link STAGED_JOB_TYPES} member — and a
   * composer that created the run from that first step and appended the rest was
   * therefore composing a run that was not stageable at birth and was never
   * asked again. Measured on 2026-09-21: job_mubw3zxx ("Mutineer's Moon")
   * created 23:42:22Z, `pending` never set, `waitFor` defaulted to
   * `crucible@my-pc-wsl`, prepare started 23:43:00Z on a server nobody chose.
   *
   * The renderer's door now enqueues a narration WHOLE, which is the real fix.
   * This is the rule's second owner, so the next composer that arrives a step at
   * a time cannot un-stage a book in silence: the same question, the same
   * staging, asked at the only other door that can add a travelling step.
   *
   * ── WHY IT IS ASKED SO NARROWLY ────────────────────────────────────────────
   *
   * `!wasStageable` — a run that was ALREADY stageable has already answered it,
   * and a chained request joins its run's decision rather than asking twice about
   * one book (docs/PENDING-QUEUE-AND-GPU-DIAL.md, §What "adding a book" means).
   *
   * Nothing may have STARTED. Staging holds every step, and a step that is
   * running cannot be held — reaching into one would be rewriting the status of
   * work already on a card. If something has started, this book already went
   * somewhere, which is precisely the race the whole-run enqueue exists to
   * avoid; it is logged by name rather than papered over, because a book that
   * reached a card without a Send press is a defect in whoever composed it.
   */
  if (!wasStageable && spec.release !== true && !isPending(job) && jobIsStageable(job)) {
    const live = job.steps.find((s) => s.status !== 'held' && s.status !== 'queued'
      && s.status !== 'waiting');
    if (live) {
      console.warn(
        `[QUEUE-ENGINE] ${job.title} acquired its first travelling step (${step.label}) after `
        + `${live.label} was already ${live.status}, so it cannot be staged — a running step is `
        + 'not one this engine may hold. This run went to a machine without a Send to queue '
        + 'press; whatever composed it must enqueue the whole run at once.');
    } else {
      stageRun(job);
    }
  }

  if (job.finishedAt) job.finishedAt = undefined;
  changed();
  // Deferred on the same reasoning as `enqueue`'s: the Foundry host queue
  // appends a CHAINED row from inside Foundry's own enqueue, and an inline pump
  // could start some other queued row — re-entering Foundry through `runJob` —
  // before this call has returned the row Foundry is waiting for.
  if (opts?.deferPump === true) setImmediate(() => pump());
  else pump();
  return step;
}

// ────────────────────────────────────────────────────────────────────────────
// THE DOORS THAT DISPOSE OF THE ACT A LEASE WAS KEPT FOR
// ────────────────────────────────────────────────────────────────────────────
//
// ── The defect ─────────────────────────────────────────────────────────────
//
// `settleStep` keeps a row's Crucible lease open across a seam for exactly ONE
// reason: the step that just landed has a child that leases the SAME model
// (`leaseWantedAfter`). Four more doors then make that reason false and used to
// say nothing — Stop (`cancel` → `settleNotStarted` → `cascadeCancel`), Remove
// (`remove`), Remove-one-step (`removeStep`) and Pause (`pause`).
//
// `withRowLease` named the TTL as the backstop for exactly this. It is not one,
// and under sessions (Crucible 1.0.76) it is still not: a held session is
// TOUCHED while this process lives (`electron/crucible/lease.ts`), so it never
// idles out. Stop a `clean → simplify` row after `clean` lands and the machine
// stays held by this app until BookForge quits — every other client waiting
// behind a session nothing is using.
// The app blocking itself is the same failure the model-identity half of this
// seam was added to end, arriving through a different door.
//
// ── The rule ───────────────────────────────────────────────────────────────
//
// A lease is kept for an act that is ABOUT TO START. Every door that takes
// that act away, or defers it without end, gives the card back — through
// `closeRow`, which is `closeCrucibleRowLease`, which is the one owner. There
// is no second release path here and must never be: a row's lease is held in
// one map and given back by one function.

/**
 * IS THIS ROW'S OPEN LEASE STILL WANTED — asked of the whole row.
 *
 * The row-wide mirror of {@link leaseWantedAfter}, which a door cannot use:
 * `leaseWantedAfter` asks about the children of *the step that just settled*,
 * and a door settles nothing. So this asks the same question of every step of
 * the run.
 *
 * ── A RUNNING STEP ALWAYS KEEPS IT (Owen's ruling 2, 2026-09-19) ───────────
 *
 * *"If the next step is guaranteed to use the currently loaded model, we can
 * leave it loaded"* — and a step that is ALREADY RUNNING on that card is the
 * one case where the guarantee needs no comparison at all: the act is using
 * the lease at this instant, and `pause()` deliberately does not stop it.
 * Taking the protection out from under a live run is the eviction the lease
 * exists to prevent.
 *
 * This was the defect (bug hunt 2026-09-19, §H). The running branch sat behind
 * a model-identity check that had matched nothing since phase 15 — every
 * module answered `null` for the id — so `pause()` reached
 * `closeRowLeasesTheQueueWillNotStart` and closed the lease of a step that was
 * mid-act. The identity check moved to where it belongs: the steps that have
 * not started.
 *
 * WHAT IT DELIBERATELY WILL NOT SAY YES TO, so that it can never keep a lease
 * `leaseWantedAfter` would have released:
 *
 *  - a step that would take a DIFFERENT card ({@link nextActWouldUseHeldCard}).
 *  - a step BEHIND work that has not landed. An act queued behind an hour of
 *    ffmpeg was never what the lease was kept for, and holding somebody's model
 *    across that assembly is the thing ONE LEASE PER ROW rules out by name.
 *    So a step that is not running counts only when its parent is `done`.
 *  - a step the queue is not claiming. While `running` is false nothing is
 *    admitted, so the next act starts when a person presses Start and not
 *    before — an unbounded hold on a card, which is a different sentence from
 *    "it is next".
 */
function rowLeaseStillWanted(job: QueueJob, held: HeldRowLease): boolean {
  for (const step of job.steps) {
    if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
    const mod = modules.get(step.type);
    if (mod?.leasesModel?.(step.config ?? {}) !== true) continue;
    if (runningSteps.has(step.id)) return true;
    if (!running) continue;
    if (!nextActWouldUseHeldCard(job, step, held)) continue;
    const parent = parentOf(step);
    if (parent === null || parent.status === 'done') return true;
  }
  return false;
}

/**
 * WOULD THIS NOT-YET-STARTED STEP TAKE THE CARD THE ROW IS ALREADY HOLDING?
 *
 * ── Why the CLASS stands in for the model id (2026-09-19) ──────────────────
 *
 * A lease is on a MODEL and a server holds one, so the honest question is "is
 * the next act's model the model on this card". This side cannot ask it: since
 * phase 15 the id for an act is the SERVER's answer — `GET /v1/capability`'s
 * `selected` for the class, resolved inside `reserveCrucibleRowLease` — and
 * this function is called synchronously inside `settleStep`, in front of a step
 * that has not started, from a module that may not reach the network
 * (`queue-engine.ts` holds no HTTP). The hook that used to answer it
 * (`leasedModel`) therefore answered `null` for every module, which never
 * equalled anything and released every time.
 *
 * So the comparison is made in the terms both sides really have: the CLASS on
 * the SERVER. One server maps one class to one model, so same class + same
 * machine IS the same card — and the server itself owns that mapping, which is
 * the R1 reason not to keep a table of it here.
 *
 * WHAT CATCHES THE CASE THE CLASS CANNOT SEE: an operator repointing a class
 * at another model between two acts. Then the held lease is on the old id and
 * the act asks for the new one — and `withRowLease` (crucible/lease.ts)
 * compares the real ids, releases the old lease and takes the new one, in that
 * order. A stale keep costs the gap, never a `409 leased` this app hands
 * itself.
 *
 * `waitForResolved` is the row's machine — written the moment the card is
 * taken and never rewritten (`assignRunVenue`). An UNPLACED row does not veto:
 * it is a row whose lease was taken inside the act rather than by admission
 * (a build with no `reserveRow`), and both acts resolve their venue by the same
 * rule from the same record, so the next one lands on the same machine — and
 * if it does not, `withRowLease` swaps the lease as above.
 */
function nextActWouldUseHeldCard(job: QueueJob, step: QueueStep, held: HeldRowLease): boolean {
  if (job.waitForResolved !== undefined && job.waitForResolved !== held.server) return false;
  /*
   * ANY session-taking act on the same machine (Crucible 1.0.76): the row's
   * hold is a queue SESSION now, and a session can change model mid-way, so a
   * simplify after a clean on the same server keeps it even when the server
   * picks another model for it. Only a different machine ends it.
   */
  return leaseActOf(step) !== null;
}

/**
 * Give this run's lease back unless something of it still wants the card.
 *
 * A no-op for a run holding none, which is every run that never spoke to a
 * Crucible. `void`, not awaited, for `settleStep`'s reason: the release is a
 * DELETE over the network, these doors are read synchronously by their callers
 * on the next line, and `release()` never throws.
 */
function closeRowLeaseIfUnwanted(job: QueueJob): void {
  if (crucibleLeaseHost === null) return;
  const held = crucibleLeaseHost.leaseHeld(job.id);
  if (held === null) return;
  if (rowLeaseStillWanted(job, held)) return;
  void crucibleLeaseHost.closeRow(job.id);
}

/**
 * The queue has stopped claiming work: give back every card being held for an
 * act that will now start only when a person presses Start.
 *
 * Every row, not one — `running` is the whole queue's dial, so a book on the
 * Mac holding a 27B for its next act is as parked as the one the operator was
 * looking at. A row whose act is mid-run keeps its lease; see
 * {@link rowLeaseStillWanted}.
 */
function closeRowLeasesTheQueueWillNotStart(): void {
  if (crucibleLeaseHost === null) return;
  for (const job of jobs) closeRowLeaseIfUnwanted(job);
}

/** Every step under `stepId` in this run, transitively, by `parentStepId`. */
function descendantsOf(job: QueueJob, stepId: string): QueueStep[] {
  const under = new Set<string>([stepId]);
  const out: QueueStep[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of job.steps) {
      if (under.has(step.id) || !under.has(step.parentStepId)) continue;
      under.add(step.id);
      out.push(step);
      grew = true;
    }
  }
  return out;
}

/**
 * Take ONE STEP out of the queue — AND EVERYTHING UNDER IT.
 *
 * Owen's ruling (2026-09-07), for the chains Foundry composes onto a row that
 * has not landed yet: "if that item is removed from the queue, anything under
 * it also disappears." A step under a removed one would wait forever on a
 * parent that no longer exists, and `parentOf` answering null for it would
 * let the pump claim it as if it had no parent at all — running a clean-up's
 * export on a book that was never cleaned. So the subtree goes with the step,
 * transitively, and anything of it that is running is stopped first, exactly
 * as `remove` stops a run's steps. A run left with no steps is removed too.
 *
 * `remove(jobId)` stays for the Queue page, where the unit is the whole run.
 */
export async function removeStep(stepId: string): Promise<void> {
  const found = findStep(stepId);
  if (!found) throw new Error(`There is no step "${stepId}" in the queue.`);
  const { job } = found;
  const going = [found.step, ...descendantsOf(job, stepId)];
  for (const step of going) {
    if (step.status !== 'running') continue;
    const live = runningSteps.get(step.id);
    if (!live) continue;
    live.stopRequested = true;
    try {
      await moduleFor(step.type).cancel(step.id, step);
    } catch (err) {
      console.error(`[QUEUE-ENGINE] ${step.label} did not stop cleanly on removal:`, err);
    }
    live.abort.abort();
    runningSteps.delete(step.id);
  }
  const gone = new Set(going.map((s) => s.id));
  // Every park these rows were carrying goes with them — see `forgetStepParks`.
  for (const id of gone) forgetStepParks(id);
  job.steps = job.steps.filter((s) => !gone.has(s.id));
  if (job.steps.length === 0) jobs = jobs.filter((j) => j.id !== job.id);
  // The subtree went with the step, so the act the row's lease was being kept
  // for may have gone with it. Asked AFTER the filter, of what is left.
  closeRowLeaseIfUnwanted(job);
  changed();
  pump();
}

/** Is every step under `stepId` (transitively) already settled? */
export function subtreeSettled(stepId: string): boolean {
  const found = findStep(stepId);
  if (!found) throw new Error(`There is no step "${stepId}" in the queue.`);
  return descendantsOf(found.job, stepId).every((s) => TERMINAL_STEP_STATUSES.has(s.status));
}

function requireJob(jobId: string): QueueJob {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) throw new Error(`There is no run "${jobId}" in the queue.`);
  return job;
}

function findStep(stepId: string): { job: QueueJob; step: QueueStep } | null {
  for (const job of jobs) {
    const step = job.steps.find((s) => s.id === stepId);
    if (step) return { job, step };
  }
  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// Control
// ────────────────────────────────────────────────────────────────────────────

/**
 * Release what is HELD and start claiming work.
 *
 * Releases everything held AT THIS MOMENT and nothing else — a run added after
 * the press is held again, because Start means "run what is here" and a button
 * that silently also armed the future would make the next enqueue a surprise.
 *
 * ── WHAT AN UNTARGETED PRESS PICKS UP, AND WHY (2026-09-20, S12) ────────────
 *
 * A row the APP'S CLOSING interrupted is released; a row a PERSON stopped is
 * not. The two look identical on disk — both `held`, both `wasInterrupted` —
 * and telling them apart is the whole of {@link QueueStep.stopReason}.
 *
 * The Sep 19 ruling that a launch must not restore `running` ("coming back up
 * claiming the GPU is the app deciding for the user") is about THE APP'S OWN
 * LAUNCH, and it is untouched: nothing here runs at startup. This is the
 * opposite moment. The person pressing Running IS the decision the ruling
 * reserves for them, and a row the close interrupted is one they never asked to
 * stop — so leaving it held made Running a button that started the queue and
 * skipped the two books in it, which is what Owen met on 2026-09-20: *"I
 * started the queue again … it isn't accepting anything even though some in the
 * queue are assigned to it."*
 *
 * A row they stopped BY HAND is the other half of the same respect: they took
 * the card back on purpose, and its own ▶ (a targeted press, which releases
 * whatever it names) is the gesture that undoes that. `StepStatus`' words for
 * `held` — *needs an explicit gesture to run again* — are finally true of the
 * only row they were ever written about.
 */
export function start(target?: { jobId?: string; stepId?: string }): void {
  release(target);
  running = true;
  changed();
  pump();
}

/**
 * Held → queued, for one step, one job, or everything.
 *
 * ── A STAGED RUN IS NOT RELEASED, and which way it refuses depends on the ask ─
 *
 * A pending run's steps are `held` — that is what "nothing is committed" is made
 * of — so without this they would be swept up by the whole-queue Start and land
 * `queued` inside a run `pump` skips by name. The row would sit released,
 * unclaimed, with nothing able to say why.
 *
 *  - UNTARGETED (the toolbar's Start): pending runs are simply not "what is
 *    here". Start means *run what is in the queue*, and a staged book is not in
 *    it yet; sweeping it in would make Send to queue a button that can be
 *    bypassed by accident.
 *  - TARGETED (Start pressed on one book or one step): REFUSED BY NAME. Silently
 *    doing nothing to a book somebody pressed Start on is the failure this whole
 *    page exists to remove.
 *
 * ── AND A ROW SOMEBODY STOPPED BY HAND IS NOT "WHAT IS HERE" EITHER ────────
 *
 * Same shape, same reason, one band further in: an untargeted press is a
 * statement about the QUEUE, and a row the user stopped is one they took out of
 * it deliberately. A TARGETED press releases it — that is the explicit gesture
 * `StepStatus` promises — which is why the test is inside the loop rather than
 * on the whole call. See {@link start} for the ruling this reads against.
 */
export function release(target?: { jobId?: string; stepId?: string }): void {
  if (target?.jobId !== undefined || target?.stepId !== undefined) {
    const owner = target.jobId !== undefined
      ? jobs.find((job) => job.id === target.jobId)
      : findStep(target.stepId as string)?.job;
    if (owner !== undefined && isPending(owner)) {
      throw new QueueRoutingRefusal(
        'still_pending',
        `${owner.title} is in Pending — it has not been sent to the queue, so there is nothing `
        + 'here to start. Choose its server and press Send to queue.',
      );
    }
  }
  const untargeted = target?.jobId === undefined && target?.stepId === undefined;
  const affected: QueueStep[] = [];
  for (const job of jobs) {
    if (isPending(job)) continue;
    if (target?.jobId && job.id !== target.jobId) continue;
    for (const step of job.steps) {
      if (target?.stepId && step.id !== target.stepId) continue;
      if (step.status !== 'held') continue;
      // See the second note above: a hand-stopped row waits for its own press.
      // A row the CLOSE interrupted is not one of these and is swept up here.
      if (untargeted && userStopped(step)) continue;
      affected.push(step);
    }
  }
  for (const step of affected) {
    step.status = parentOf(step)?.status === 'done' || step.parentStepId === SOURCE_PARENT
      ? 'queued'
      : 'waiting';
  }
  if (affected.length > 0) changed();
}

/**
 * Stop claiming work. Does NOT stop what is already running — you stop those one
 * at a time and deliberately, because each of them is minutes of GPU that
 * restarting would spend again.
 */
export function pause(): void {
  running = false;
  // A DEFERRED ACT IS NOT A NEXT ACT. Nothing is admitted while the dial is
  // off, so a lease being held for the step after the one that just landed is
  // holding a 9–27 GB model until somebody presses Start — and the heartbeat
  // means the ttl will never take it back. A run that is already moving keeps
  // its lease: `pause()` does not stop those.
  closeRowLeasesTheQueueWillNotStart();
  changed();
}

export function isRunning(): boolean {
  return running;
}

/**
 * Stop a step, or every live step of a job.
 *
 * A step whose module says its stop is RESUMABLE lands `held` with
 * `wasInterrupted` — it is exactly a step that is present, will not be
 * auto-picked, and needs an explicit gesture. That is what makes a stopped
 * narration resumable: nothing revives `cancelled`, and marking a stop as a
 * failure is what once left a stopped job unresumable forever.
 */
export async function cancel(
  target: { jobId?: string; stepId?: string },
  reason = 'Stopped by the user.',
  /**
   * THIS PRESS PROMISES A RESUME — pass `true` from a Stop, never from a remove.
   *
   * STATED BY THE CALLER, not derived from `stopIsResumable`. This door serves
   * TWO gestures: the Stop button, which promises the work already done is kept,
   * and `removeJob`'s branch for one step of a multi-step run, which is a
   * removal. Reading the module's flag would have answered "resumable" for both
   * — and a removal that quietly preserved a half-read bank is the same class of
   * mistake in the other direction.
   *
   * Defaults to FALSE for the reason stated on {@link setResumableStopReason}:
   * absent means cancel, on both sides of the seam.
   */
  opts?: {
    resumable?: boolean;
    /**
     * WHOSE GESTURE THIS IS — `'user'` for every button, `'closed'` when the
     * app is ending. Absent means {@link closing}'s answer, which is `'user'`
     * for the whole of a normal session and `'closed'` from the moment
     * `shutdown()` has run. It decides the SENTENCE the row wears and whether
     * an untargeted Start will pick the row back up (`release`).
     */
    stopReason?: StopReason;
  },
): Promise<void> {
  const stopReason: StopReason = opts?.stopReason ?? (closing ? 'closed' : 'user');
  const targets: Array<{ job: QueueJob; step: QueueStep }> = [];
  if (target.stepId) {
    const found = findStep(target.stepId);
    if (!found) throw new Error(`There is no step "${target.stepId}" in the queue.`);
    targets.push(found);
  } else if (target.jobId) {
    const job = requireJob(target.jobId);
    for (const step of job.steps) {
      if (!TERMINAL_STEP_STATUSES.has(step.status)) targets.push({ job, step });
    }
  } else {
    throw new Error('Cancelling needs to be told what to cancel.');
  }

  /*
   * EVERY STOP IS WRITTEN DOWN, hop by hop, in bookforge.log (Owen, 2026-09-22:
   * he pressed Stop on God's People on the Mac, confirmed, and "it didnt do
   * anything after that". The step stayed `running`, no DELETE ever reached the
   * Mac, and nothing anywhere said why — this whole path logged to the main
   * process's console, which on an ordinary launch is written nowhere. A stop
   * that can vanish without a trace cannot be debugged, so each hop is on disk.
   */
  const log = getMainLogger();
  const unstoppable: string[] = [];
  log.info(`[QUEUE] Stop asked (${stopReason}${opts?.resumable ? ', resumable' : ''}) for `
    + (target.stepId ? `step ${target.stepId}` : `run ${target.jobId}`)
    + `: ${targets.length} step(s) — ${targets.map(({ step }) => `${step.label} [${step.status}]`).join(', ')}`);

  for (const { job, step } of targets) {
    if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
    if (step.status === 'running') {
      const live = runningSteps.get(step.id);
      if (!live) {
        /*
         * A RUNNING STEP THIS ENGINE HOLDS NO HANDLE FOR, which it cannot stop.
         * It used to fall through silently — the stop "succeeded" and nothing
         * happened. Refused BY NAME instead, so the press says so.
         */
        const sentence = `${job.title} — ${step.label} reads running, but this app holds no live `
          + 'handle for it, so there is nothing here to stop. It may be finishing on its own; if '
          + 'it is still running on a Crucible server, stop it there.';
        log.error(`[QUEUE] ${sentence}`, { stepId: step.id });
        unstoppable.push(sentence);
        continue;
      }
      {
        live.stopRequested = true;
        // Recorded BEFORE the module is asked to stop: the module's own bridge
        // can settle the step inside that await, and `settleStep` reads this.
        live.stopReason = stopReason;
        live.stopKeepsRun = opts?.resumable === true;
        log.info(`[QUEUE] Stopping ${job.title} — ${step.label} (${step.type}, ${step.id})`);
        const t0 = Date.now();
        try {
          await moduleFor(step.type).cancel(step.id, step, { reason: stopReason });
          log.info(`[QUEUE] ${step.label} (${step.id}) stop returned after `
            + `${Math.round((Date.now() - t0) / 1000)}s`);
        } catch (err) {
          console.error(`[QUEUE-ENGINE] ${step.label} did not stop cleanly:`, err);
          log.error(`[QUEUE] ${step.label} (${step.id}) did not stop cleanly: `
            + `${err instanceof Error ? err.message : String(err)}`);
        }
        // The ONE abort in this file that may be anything but bare — see
        // `setResumableStopReason`. A run stopped here can be started again, so
        // a hosted engine is told to keep what it has; everything else this
        // engine cancels is on its way out of the queue.
        live.abort.abort(opts?.resumable === true ? resumableStopReason : undefined);
      }
      // The finish path (settleStep) writes the terminal state when run() returns.
      continue;
    }
    // Not started: it is cancelled here and now, and so is everything under it.
    settleNotStarted(job, step, reason);
  }
  /*
   * A STOP OR A REMOVE DOES NOT IDLE THE QUEUE (Owen, 2026-09-21).
   *
   * Until tonight this door ended with `running = false` under the rule "you
   * stop a GPU job to get the card back, and auto-starting the next one would
   * defeat the purpose" (2026-08-23). The rule was written for one machine with
   * one card. On 2026-09-21 Owen removed a running clean on the Mac's card and
   * the whole queue went idle: Black Sun's align, holding the PC's card, sat
   * in `waiting` for fifteen minutes under a hold sentence that never said
   * why. His ruling: *"I can't think of a situation in which it should
   * automatically go idle … if I remove something, it shouldn't pause. If I
   * move something from one slot to another or back to pending, it shouldn't
   * pause."* The one case that DOES idle the queue on its own is a step
   * failing with an error — see `settleStep`'s failed arm.
   *
   * So a stop frees its own card and its own lease (`cascadeCancel` has done
   * that above) and the queue keeps running. Pause and Halt processing are the
   * dials that stop everything, and they are their own presses.
   */
  changed();
  if (unstoppable.length > 0) throw new Error(unstoppable.join(' '));
}

/**
 * A STEP ADMISSION KNOWS CAN NEVER RUN AS QUEUED — its voice is on no enabled server, or its config
 * names none (BF-16, Owen's ruling 5). Failed by name exactly as a step that failed running is: the
 * row says why, everything downstream is skipped, and the queue idles on the error (`settleStep`'s
 * failed arm, CLAUDE.md "Nothing idles the queue except an error").
 */
function failBeforeLaunch(job: QueueJob, step: QueueStep, reason: string): void {
  forgetStepParks(step.id);
  step.status = 'failed';
  step.error = reason;
  step.finishedAt = new Date().toISOString();
  step.progress = { ...step.progress, message: reason };
  console.error(`[QUEUE-ENGINE] ${step.label} (${step.id}) cannot run as queued: ${reason}`);
  logFailure(job, step, reason);
  cascadeCancel(job, step.id, `Skipped: ${step.label} failed. Fix it and run the job again.`);
  // AN ERROR IDLES THE QUEUE, as `settleStep`'s failed arm does.
  running = false;
  closeRowLeasesTheQueueWillNotStart();
  changed();
}

function settleNotStarted(job: QueueJob, step: QueueStep, reason: string): void {
  step.status = 'cancelled';
  step.error = reason;
  step.finishedAt = new Date().toISOString();
  // A cancelled row is never tried again, so whatever park it was carrying is
  // an entry keyed by a step nothing will look at — see `forgetStepParks`.
  forgetStepParks(step.id);
  cascadeCancel(job, step.id, `Skipped: ${step.label} was cancelled.`);
}

/** Every step downstream of `stepId` that has not run is cancelled, with a reason. */
function cascadeCancel(job: QueueJob, stepId: string, reason: string): void {
  let changedAny = true;
  const cancelledIds = new Set<string>([stepId]);
  while (changedAny) {
    changedAny = false;
    for (const step of job.steps) {
      if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
      if (!cancelledIds.has(step.parentStepId)) continue;
      step.status = 'cancelled';
      step.error = reason;
      step.finishedAt = new Date().toISOString();
      // Same rule, one rung down — see `forgetStepParks`.
      forgetStepParks(step.id);
      cancelledIds.add(step.id);
      changedAny = true;
    }
  }
  // THE ONE PLACE A NOT-YET-RUN STEP IS DISPOSED OF — `settleNotStarted`, a
  // stopped step and a failed one all arrive here — so it is the one place
  // that has to ask whether the act the row's lease was kept for is still
  // there. `settleStep` asks the same question for the step it settles; a
  // child cancelled underneath it never reached that door.
  closeRowLeaseIfUnwanted(job);
}

/** Take a run out of the queue. Anything of it that is running is stopped first. */
export async function remove(jobId: string): Promise<void> {
  const job = requireJob(jobId);
  for (const step of job.steps) {
    if (step.status !== 'running') continue;
    const live = runningSteps.get(step.id);
    if (!live) continue;
    live.stopRequested = true;
    try {
      await moduleFor(step.type).cancel(step.id, step);
    } catch (err) {
      console.error(`[QUEUE-ENGINE] ${step.label} did not stop cleanly on removal:`, err);
    }
    live.abort.abort();
    runningSteps.delete(step.id);
  }
  // Every park any row of this run was carrying goes with it — see
  // `forgetStepParks`. Done before the filter, off the run still in hand.
  for (const step of job.steps) forgetStepParks(step.id);
  jobs = jobs.filter((j) => j.id !== jobId);
  /*
   * THE WHOLE RUN IS GONE, so nothing can still want its lease — closed
   * outright rather than through `closeRowLeaseIfUnwanted`, whose question
   * ("is a step of this run still next?") has no meaning once the run is not
   * in the queue. Its steps are still on the object in hand and would answer
   * that question yes.
   */
  if (crucibleLeaseHost !== null) void crucibleLeaseHost.closeRow(jobId);
  changed();
  pump();
}

/** Move a run before another one. Position is the queue's only ordering. */
/**
 * SAY THAT THIS STEP'S WORK WAS STOPPED RATHER THAN BROKEN — for a runner whose
 * work can be stopped somewhere this engine's `cancel()` does not reach.
 *
 * ── The one case, and why the flag cannot be inferred ───────────────────────
 *
 * `settleStep` tells a cancellation from a failure by `stopRequested`, which
 * `cancel()` is the only writer of. That is complete for everything this engine
 * starts and stops itself.
 *
 * It is not complete for a step whose work runs in ANOTHER process that has its
 * own stop. A Foundry job can be stopped inside Foundry; the row comes back
 * saying `cancelled`, nothing here requested it, and without this the module's
 * only way to report it is to throw — which files a deliberate stop as a FAILURE.
 * That is wrong twice over: it puts an error message on a row where nobody did
 * anything wrong, and a failed step is what `retry()` resets, so the scheduler
 * would be free to start work the user had just stopped.
 *
 * Setting the flag instead lands the step where a stop belongs — HELD and
 * interrupted for a resumable module, `cancelled` otherwise — which is the same
 * place our own Stop button puts it.
 *
 * IGNORED FOR A STEP THAT IS NOT RUNNING. There is nothing to annotate on a row
 * that has already settled, and a late report is a message in flight rather than
 * a state to resurrect — `recordStageProgress` refuses on the same reasoning.
 */
export function noteStepStopped(stepId: string): void {
  const live = runningSteps.get(stepId);
  if (live) live.stopRequested = true;
}

/**
 * WHAT ANOTHER STEP OF THE SAME RUN IS DOING RIGHT NOW — read live, never held.
 *
 * For a step that has a SIBLING to join on. The assembly is the case this exists
 * for: an align row is a leaf (nothing waits on it, so it and the assembly take
 * a CPU slot each), but the assembly's TAIL wants the measured sentence cues the
 * align writes, so it polls this until the align settles and seals whichever
 * transcript is there by then.
 *
 * Read through the engine rather than off `ctx.job`, because the caller holds
 * the job object it was handed when it launched and this always reads the one
 * the engine has now. Null means there is no such step in any run — it was
 * removed — which a waiter must treat as "stop waiting", never as "wait longer".
 */
export function peekStep(stepId: string): {
  status: StepStatus; label: string; percent: number | undefined;
  /** `held` + this = a person STOPPED the row; `held` alone = staged, not yet started. */
  wasInterrupted: boolean;
} | null {
  const found = findStep(stepId);
  if (!found) return null;
  return {
    status: found.step.status,
    label: found.step.label,
    percent: found.step.progress.percent,
    wasInterrupted: found.step.wasInterrupted === true,
  };
}

export function reorder(jobId: string, beforeJobId: string | null): void {
  const from = jobs.findIndex((j) => j.id === jobId);
  if (from < 0) throw new Error(`There is no run "${jobId}" in the queue.`);
  const [job] = jobs.splice(from, 1);
  if (beforeJobId === null) {
    jobs.push(job);
  } else {
    const to = jobs.findIndex((j) => j.id === beforeJobId);
    if (to < 0) {
      jobs.splice(from, 0, job);
      throw new Error(`There is no run "${beforeJobId}" to put this one in front of.`);
    }
    jobs.splice(to, 0, job);
  }
  changed();
}

/**
 * Change a step's settings BEFORE it runs.
 *
 * Refused once it has started, and refused loudly: a config swapped under a
 * running bridge would be a setting the user believes is in force and a process
 * that never saw it.
 */
export function updateStepConfig(stepId: string, patch: Record<string, unknown>): void {
  const found = findStep(stepId);
  if (!found) throw new Error(`There is no step "${stepId}" in the queue.`);
  if (!TERMINAL_STEP_STATUSES.has(found.step.status) && found.step.status !== 'running') {
    found.step.config = { ...found.step.config, ...patch };
    changed();
    return;
  }
  throw new Error(
    `${found.step.label} has already ${found.step.status === 'running' ? 'started' : 'finished'}, `
    + 'so changing its settings would change nothing about what it did.',
  );
}

// ────────────────────────────────────────────────────────────────────────────
// The per-row routing doors
// ────────────────────────────────────────────────────────────────────────────

/**
 * EVERY WAY A ROUTING EDIT CAN BE REFUSED, each with a name.
 *
 * Owen's rule (`docs/PENDING-QUEUE-AND-GPU-DIAL.md`, "Mutability"): *"The edit
 * and admission race, and the race must be settled by name. An edit that arrives
 * after admission is REFUSED (naming the row and the server it went to), never
 * silently applied to a running job and never silently dropped."*
 *
 * A bare `Error` would have carried the sentence and nothing a caller could
 * branch on, so a surface wanting to say "this one lost the race, the others
 * moved" would have had to read the prose. The CODE is what it reads; the
 * message is still the whole sentence, and it is never swallowed.
 */
export type QueueRoutingRefusalCode =
  /**
   * THE RACE, and the only outcome it may have. A GPU took the row — the venue
   * is written and the work is on a machine — so the answer is not a setting any
   * more. The message names the row and the server it went to.
   */
  | 'venue_fixed_at_admission'
  /** A name that is not one of this machine's Crucible servers. */
  | 'unknown_server'
  /** The run carries nothing that can run on a Crucible server. */
  | 'not_travelling'
  /** Send to queue was pressed on a run that is not in Pending. */
  | 'not_pending'
  /** Start was pressed on a run that IS in Pending. Send it to the queue first. */
  | 'still_pending';

export class QueueRoutingRefusal extends Error {
  readonly code: QueueRoutingRefusalCode;

  constructor(code: QueueRoutingRefusalCode, message: string) {
    super(message);
    this.name = 'QueueRoutingRefusal';
    this.code = code;
  }
}

/**
 * Point one book at a server, or at `any`.
 *
 * ── The boundary, and how the race is settled ───────────────────────────────
 *
 * Editable right up to the moment a GPU takes the row, and refused after. Owen,
 * 2026-09-15: *"all the way up to the moment it's taken by a gpu. the moment
 * it's taken, it's immutable. it's running and will have to be canceled and
 * re-added to resolve it."*
 *
 * `waitForResolved` IS that moment, and since this build it is written at the
 * instant the step LAUNCHES rather than when the pump decided which machine to
 * try — see the assignment in `pump`. A row parked waiting for a card it has
 * been pointed at is therefore still editable, which is what the ruling says and
 * what the old ordering quietly denied.
 *
 * THE RACE CANNOT INTERLEAVE. Both halves run on main's one thread: `pump` is
 * synchronous from the first `for` to the `void launch(...)` that writes the
 * venue, and this door reads `waitForResolved` synchronously in the same loop.
 * So either the edit is seen with the field absent — and it applies, and the
 * pump that follows reads the new answer — or the field is set and the edit is
 * REFUSED BY NAME. There is no third outcome and nothing is best-effort.
 *
 * Refused by name for a server this machine does not have, too, because
 * silently accepting it would produce a row that can only ever hold.
 */
export function setWaitFor(jobId: string, value: string): void {
  const job = requireJob(jobId);
  if (!jobTravels(job)) {
    throw new QueueRoutingRefusal(
      'not_travelling',
      `${job.title} has no step that can run on a Crucible server, so there is nothing for it to `
      + 'wait for. Only the narration step travels today.',
    );
  }
  /*
   * A BOOK ALREADY ON A SERVER CAN STILL BE MOVED — by the person, never by the
   * scheduler. Owen, 2026-10-22: *"it isnt a limit for the user, it's a limit
   * for the system's logic."* This refused once a step had launched ("a book
   * finishes on the machine it started on"), which made the one-book-one-server
   * rule a wall in front of the operator. The rule is the SCHEDULER's: under
   * `any` a book takes the next free server and every later step follows it
   * there ({@link assignRunVenue}). A move to a named server is the operator
   * saying where the rest of it goes, and {@link followMove} carries it out —
   * at once if nothing is running, after the running step lands if one is.
   *
   * `any` WHILE A STEP IS RUNNING is not a move: the step finishes where it is
   * and the book stays on that server for the rest, because a serial book does
   * not change servers mid-way unasked.
   *
   * `any` ON A BOOK WITH NOTHING RUNNING GIVES ITS SLOT UP (Owen, 2026-11-10:
   * *"dropping it into up next should stay there until a slot is fully free"*).
   * That is the operator taking the book off its server by hand. It goes back
   * to Up next unassigned and takes the first server that is actually free,
   * which may be a different one. Its finished steps keep where they ran.
   */
  if (job.waitForResolved !== undefined && value === WAIT_FOR_ANY) {
    job.waitFor = value;
    if (job.waitForResolved !== RETIRED_LOCAL_NARRATOR_VENUE
      && !job.steps.some((step) => step.status === 'running')) {
      job.waitForResolved = undefined;
      for (const step of job.steps) {
        if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
        clearAdmissionHold(step);
        step.venue = undefined;
        forgetStepParks(step.id);
      }
      if (crucibleLeaseHost !== null) void crucibleLeaseHost.closeRow(job.id);
    }
    changed();
    pump();
    return;
  }
  if (value !== WAIT_FOR_ANY) {
    const host = crucibleHost;
    if (host === null) {
      throw new Error(
        'This build did not wire the queue\'s Crucible routing, so it cannot check that server '
        + 'name. That is a bug in BookForge.',
      );
    }
    const known = host.routing().ranked.map((row) => row.name);
    if (!known.includes(value)) {
      throw new QueueRoutingRefusal(
        'unknown_server',
        `"${value}" is not one of this machine's Crucible servers `
        + `(${known.length === 0 ? 'there are none' : known.join(', ')}).`,
      );
    }
  }
  job.waitFor = value;
  followMove(job);
  // The hold on its steps was about the OLD answer. Retiring it here rather
  // than leaving it for the next pump keeps the row from showing "waiting for
  // mac: disabled" one tick after the operator moved it off mac.
  //
  // AND SO IS THE VENUE A PARKED STEP WAS PENCILLED IN FOR. `pump` writes
  // `step.venue` as soon as it has decided which machine to TRY — which is what
  // lets the bench say "waiting for mac to become free" about a row behind a
  // full slot — and that pencilling is now, by construction, a decision that can
  // still be changed (see `assignRunVenue`: the run is not assigned until it
  // launches). A stale one left here would have the bench naming the machine the
  // operator has just moved the book OFF, for as long as it took the next pump
  // to overwrite it. Only steps that have not started: a running or finished
  // step's venue is history.
  for (const step of job.steps) {
    if (step.status !== 'queued' && step.status !== 'waiting' && step.status !== 'held') continue;
    clearAdmissionHold(step);
    step.venue = undefined;
  }
  changed();
  pump();
}

/**
 * IS THIS RUN STAGED RATHER THAN QUEUED — the one owner of the question, so the
 * scheduler, the release door and the bench cannot come to disagree about it.
 */
function isPending(job: QueueJob): boolean {
  return job.pending === true;
}

/**
 * SEND A PENDING RUN INTO THE LIVE QUEUE — the press Owen's §3 names.
 *
 * Two things happen and they are one act: the run stops being staged, and its
 * steps are released. Doing only the first would leave a book in the live queue
 * that nothing claims; only the second would leave released steps inside a run
 * `pump` skips by name, which is the invisible stall this flag exists to make
 * impossible.
 *
 * `running` is NOT set here, deliberately. Send to queue says *where this book
 * belongs*, not *start the card*: a queue that is paused stays paused and the
 * book waits in it, which is the same thing Start has always meant. A queue that
 * is already moving picks the book up on the pump below without another press.
 *
 * Refused by name for a run that is not pending, because the press would
 * otherwise appear to work on a book that is already running — and "it did
 * nothing" is indistinguishable from "it is broken".
 */
export function sendToQueue(jobId: string): void {
  const job = requireJob(jobId);
  if (!isPending(job)) {
    throw new QueueRoutingRefusal(
      'not_pending',
      `${job.title} is not in Pending — it is already in the live queue. Nothing here has been `
      + 'altered.',
    );
  }
  job.pending = undefined;
  release({ jobId });
  changed();
  pump();
}

/**
 * PUT A RUN BACK IN PENDING — the reverse of {@link sendToQueue}, and the only
 * thing that makes "immutable once a GPU takes it" livable.
 *
 * Owen, 2026-09-18: *"i should be able to stop it from running and move it back
 * to the pending queue if i want … just move it back to the queue to start over
 * with exact same settings, and let me change the server again if i want once it
 * re-enters the queue. or delete it if i want. if i hit cancel book while its in
 * queue, it drops back to pending."*
 *
 * ── WHY THIS IS NOT `cancel()` AND NOT `retry()` ────────────────────────────
 *
 * `cancel` settles the steps TERMINALLY — and for a module with
 * `stopIsResumable` it deliberately lands them `held` and interrupted, so the
 * next press resumes rather than restarts. `retry` resets steps but leaves the
 * run in the live queue, still bound to the machine it was assigned. Neither can
 * answer *start this book over somewhere else*, because neither releases
 * {@link QueueJob.waitForResolved} — and while that field is set, `setWaitFor`
 * refuses by name ("a book finishes on the machine it started on").
 *
 * So THE ASSIGNMENT IS WHAT THIS DOOR RETIRES. §4.3 is not weakened by it: that
 * rule says a job that STARTED on a machine finishes there, and this run is no
 * longer going to finish — it has been taken out of the queue entirely and put
 * back in the staging band, where nothing is committed and the server is a
 * question again. A run that is merely stopped keeps its venue, as it always
 * did.
 *
 * ── WHAT IT DOES NOT DO: DELETE ANOTHER APPLICATION'S FILES ─────────────────
 *
 * Owen asked for *"dont keep any progress or anything if i fully cancel it"*,
 * and for a HOSTED FOUNDRY READ this side cannot honour that yet — which is
 * said out loud here rather than quietly half-done. A read's banked pages live
 * in Foundry's project, at a path recorded on that read step's own ledger
 * payload; composing it from the project key is a defect Foundry has already
 * fixed once (`readingBank`, their projects.ts — a re-read with a different page
 * range BRANCHES, so a project can hold two banks). And a cancelled read never
 * LANDS a step, so `deleteLedgerStep` — the one door that sweeps a bank — has no
 * row to act on. Reaching into `readings/` from here to guess the difference is
 * the same class of mistake as composing the path.
 *
 * Until Foundry ships a discard door (asked 2026-09-19, foundry-mac-1), a
 * re-run of a returned read RESUMES from its bank, and the caller is told so by
 * {@link returnToPendingKeepsBank} rather than discovering it on the invoice.
 *
 * ── IT IS NO LONGER "START OVER" (Owen, 2026-11-10) ────────────────────────
 *
 * The 2026-09-18 ruling above asked for a start over, and this door reset
 * every step. Owen has since ruled the other way: a book moved back to Pending
 * keeps what it has finished, and what was stopped part-way picks up where it
 * stopped (see the loop below). What this door still retires is everything
 * that binds the run to a machine: the assignment, the venues of the steps
 * still to run, the parks and the lease.
 */
export async function returnToPending(jobId: string): Promise<void> {
  const job = requireJob(jobId);
  if (isPending(job)) {
    throw new QueueRoutingRefusal(
      'not_pending',
      `${job.title} is already in Pending. Nothing here has been altered.`,
    );
  }
  if (!jobIsStageable(job)) {
    /*
     * REFUSED RATHER THAN STAGED ANYWAY. Pending is a band a run can be SENT
     * from, and `sendToQueue` is the only way out of it; putting a run there
     * that `jobIsStageable` says never belonged would strand it behind a picker
     * with nothing to pick and a button its own guard refuses.
     */
    throw new QueueRoutingRefusal(
      'not_travelling',
      `${job.title} has no step that chooses a machine, so there is no staging band for it to go `
      + 'back to. Stop it, or remove it from the queue.',
    );
  }

  // Stop whatever is live FIRST, and by the module's own door — the same order
  // `remove` uses. A step still writing while its status is rewritten underneath
  // it is how a settle lands on top of the reset and undoes it.
  /** The steps stopped here mid-act, whose modules can pick a stopped act up again. */
  const stoppedHere = new Set<string>();
  for (const step of job.steps) {
    if (step.status !== 'running') continue;
    const live = runningSteps.get(step.id);
    if (!live) continue;
    live.stopRequested = true;
    try {
      await moduleFor(step.type).cancel(step.id, step);
    } catch (err) {
      console.error(`[QUEUE-ENGINE] ${step.label} did not stop cleanly on return to Pending:`, err);
    }
    live.abort.abort();
    runningSteps.delete(step.id);
    if (moduleFor(step.type).stopIsResumable === true) stoppedHere.add(step.id);
  }

  for (const step of job.steps) {
    /*
     * WHAT IS FINISHED STAYS FINISHED (Owen, 2026-11-10: *"if i move it back to
     * pending, and it already has part of the job completed, like if cleanup
     * already ran but tts hasnt run yet, it should sit in pending with the
     * cleanup queue done. so the next job that would happen after i move it to
     * up next or to an actual slot would be tts"*).
     *
     * Until then this door was "start over": every step went back to held, a
     * finished cleanup included, and it ran again. A `done` step now keeps its
     * status, its output, its metrics and where it ran. Send to queue releases
     * the steps behind it, and the first of them is the next thing that runs.
     */
    if (step.status === 'done') continue;
    /*
     * AND A STEP STOPPED PART-WAY PICKS UP WHERE IT STOPPED, for the same
     * reason: a half-rendered narration is part of the job completed.
     * `wasInterrupted` is what tells TTS to resume its session instead of
     * rendering from sentence zero, so it is kept when it was set, and set for
     * a step this door stopped itself when its module can resume a stopped act.
     * The same promise a Stop makes (`stoppedRunToPending`). Rendering from the
     * start is the Narrate modal's own choice, not a side effect of a drag.
     */
    const resumes = step.wasInterrupted === true || stoppedHere.has(step.id);
    step.status = 'held';
    step.error = undefined;
    step.progress = {};
    step.metrics = {};
    step.output = undefined;
    step.outputPath = undefined;
    step.completionNotes = undefined;
    step.startedAt = undefined;
    step.finishedAt = undefined;
    step.wasInterrupted = resumes ? true : undefined;
    // WHOSE gesture the stop was: a staged run has no stop to remember, and a
    // stale `'user'` here would have the row skipped by the untargeted Start
    // for ever after it was sent back to the queue (`release`).
    step.stopReason = undefined;
    // The account of the attempt before this one. A staged row shows none.
    step.lastError = undefined;
    // The machine this step was PENCILLED IN for, which is now a decision the
    // operator is about to make again. Left standing it would have the bench
    // naming a server the book is no longer going to.
    step.venue = undefined;
    // The per-step park bookkeeping (cool-offs, the consecutive-refusal count
    // Q6 escalates on) is about the attempt that just ended, and the step id
    // does not change here — so without this a returned run starts its next
    // life one refusal from `failed`.
    forgetStepParks(step.id);
  }
  job.finishedAt = undefined;
  job.waitForResolved = undefined;
  job.pending = true;

  /*
   * THE CARD GOES BACK. A staged run holds nothing — that is what "nothing is
   * committed" means — so the row's lease is closed outright rather than through
   * `closeRowLeaseIfUnwanted`, whose question ("is a step of this run still
   * next?") would answer yes about steps that are now merely held.
   */
  if (crucibleLeaseHost !== null) void crucibleLeaseHost.closeRow(jobId);
  changed();
  pump();
}

/**
 * WHAT A RETURN TO PENDING CANNOT THROW AWAY, for the dialog that asks first.
 *
 * Null when there is nothing to warn about. A sentence when the run holds work
 * banked in another application, because "start over" and "resume from page 214"
 * are different enough that a person must not find out afterwards.
 *
 * Pure, and asked of the run rather than the disk: whether a bank EXISTS is
 * Foundry's to answer, and this is only the honest caveat on a door that does
 * not delete one.
 */
export function returnToPendingKeepsBank(jobId: string): string | null {
  const job = requireJob(jobId);
  const read = job.steps.find((step) => step.type === 'foundry-job'
    && (step.config as { request?: { kind?: string } } | undefined)?.request?.kind === 'read');
  if (read === undefined) return null;
  return 'The pages already read stay banked in Foundry, so starting this again resumes from '
    + 'where it stopped rather than from page one. BookForge cannot discard another '
    + "application's bank; Foundry is adding a door for that.";
}

/**
 * HOW MANY QUEUED BOOKS NAME EACH SERVER — the count §4.2.1a asks for.
 *
 * *"12 rows are waiting for this PC, which is now disabled."* Disabling a
 * server that queued rows name must SURFACE them: they are told, never moved,
 * because a named server is an instruction and re-routing twenty books onto
 * slower hardware without being asked is the failure the whole section exists
 * to prevent. Leaving the operator to discover it one row at a time is the
 * other failure, and this is half the answer to both — {@link bulkWaitFor} is
 * the other half.
 *
 * Counts LIVE runs only, and only those not yet assigned: a book already
 * running on a machine is not waiting for anything.
 */
export function waitForCounts(): { counts: Record<string, number>; unset: number } {
  const counts: Record<string, number> = {};
  let unset = 0;
  for (const job of jobs) {
    if (!jobTravels(job)) continue;
    if (job.waitForResolved !== undefined) continue;
    const status = jobStatus(job);
    if (TERMINAL_STEP_STATUSES.has(status)) continue;
    if (job.waitFor === undefined) { unset += 1; continue; }
    counts[job.waitFor] = (counts[job.waitFor] ?? 0) + 1;
  }
  return { counts, unset };
}

/**
 * Move every queued book that names one server onto another answer — the
 * one-click bulk change beside the count.
 *
 * `from` is a server name, or `null` for the books that say nothing at all
 * (the migration). Returns how many moved, so the caller can say it.
 */
export function bulkWaitFor(from: string | null, to: string): number {
  let moved = 0;
  for (const job of jobs) {
    if (!jobTravels(job) || job.waitForResolved !== undefined) continue;
    if (TERMINAL_STEP_STATUSES.has(jobStatus(job))) continue;
    if (from === null ? job.waitFor !== undefined : job.waitFor !== from) continue;
    setWaitFor(job.id, to);
    moved += 1;
  }
  return moved;
}

/**
 * THE MIGRATION, REPORTED ONCE, BY NAME — or null when there was nothing to
 * report.
 *
 * A queue file written before `waitFor` existed holds runs that CAN travel and
 * say nothing about where. That is not a crash and it is not a silent default:
 * the honest reading is that those rows carry no instruction, because nobody
 * was ever asked, so the field stays absent, admission holds them with
 * {@link holdNoAnswer}'s sentence, and this line names them once at load so the
 * operator does not have to find them one at a time.
 *
 * Set by `reviveInterrupted` on every load and read by main, which logs it.
 */
let migrationReport: string | null = null;

/**
 * WHAT HAPPENED TO THE SAVED QUEUE ITSELF, when it was not simply read — a
 * `.corrupt-<ts>` rename, or a read that failed (bug hunt 2026-09-20, Q10).
 *
 * On the SAME channel as the waitFor migration and not a second one, because
 * both are the same kind of news: one line, at load, about a queue file that
 * is not what the running queue is. Two channels would mean a second caller to
 * remember in main, and the one that was never added is the one that would
 * have said a queue had been set aside.
 *
 * Set by `loadState` and cleared by it on a clean read, so it describes THIS
 * load and never a previous one.
 */
let stateFileReport: string | null = null;

export function waitForMigrationReport(): string | null {
  return migrationReport;
}

/** Drop the runs that are over. */
export function clearFinished(): void {
  const before = jobs.length;
  jobs = jobs.filter((job) => {
    const status = jobStatus(job);
    return status !== 'done' && status !== 'failed' && status !== 'cancelled';
  });
  if (jobs.length !== before) changed();
}

/**
 * A RUN WHOSE ATTEMPT IS ENTIRELY GONE IS NOT ASSIGNED TO ANYTHING ANY MORE.
 *
 * §4.3 — a job that started on a machine finishes on that machine — is about a
 * run that is PARTWAY THROUGH. That is what {@link QueueJob.waitForResolved}
 * records and what it protects: a half-rendered book must never be quietly
 * continued on a different card.
 *
 * A retry after a failure is the other case, and the two had been folded
 * together. Owen, 2026-09-19: a render was refused by a Crucible whose card was
 * busy (409, nothing rendered, `total 0s, 0 sentences`), Retry step was pressed,
 * the other machine was switched on and that one switched off — *"it went to wsl
 * anyway"*. The assignment survived a failure that produced nothing, so the run
 * was pinned to the machine that would not take it; and because `setWaitFor`
 * refuses every edit to a resolved row, the picker was read-only too. "Try this
 * again somewhere else" was not expressible at all, by either control, and the
 * only way out was to cancel the book back to Pending.
 *
 * So the assignment is released exactly when there is nothing of the run left
 * standing on that machine: no TRAVELLING step `done`, none `running`. The test
 * is about the run rather than about the step being retried, because §4.4 is —
 * one book is one GPU, so a run with a finished narration on a card keeps its
 * card while its assembly is retried, and the retried step follows it. A run
 * where every travelling step is now held, waiting or failed has nothing to
 * follow.
 *
 * ── "STANDING" IS ABOUT A MACHINE, AND A LOCAL STEP STANDS ON NONE ─────────
 *
 * This asked whether ANY step was `done` or `running` until 2026-09-20 (bug
 * hunt, Q1), and that is a different question. Since Sep 19 every narration
 * chain opens with `prepare` — CPU, local, no venue — which lands `done`
 * first. So when the render was refused `409 server_busy` by a stranger, the
 * busy branch called this and the guard tripped on the completed LOCAL row:
 * the venue stood, `decideWaitFor` took its rung-1 forever, and an `any` book
 * waited hours on the busy machine beside an idle one with a read-only picker.
 * A1 verbatim, reached through the row A1's own fix had added.
 *
 * {@link isTravellingGpuStep} is the one spelling of "this step's work is on a
 * server's card" — borrowed, never restated, because the GPU hold reads the
 * identical fact and two copies would drift.
 *
 * `step.venue` goes with it. That is where one step's work HAPPENED, and with
 * the attempt reset there is no such place — left standing it would keep the
 * bench drawing the row on a lane belonging to a machine the run is no longer
 * going to.
 *
 * It does NOT choose a new machine. Releasing the assignment hands the question
 * back to the two controls that own it — the row's own `waitFor` and the
 * per-server enable switch — so a retry restores the QUESTION rather than
 * answering it differently.
 */
/**
 * THE OPERATOR MOVED A BOOK THAT IS ALREADY ON A SERVER: the rest of it goes
 * where they said.
 *
 * Fires when the row's own choice (`waitFor`) names a server other than the one
 * the run is on (`waitForResolved`). A RUNNING step is atomic and finishes where
 * it was placed — so while one runs this waits, and the pump calls it again on
 * every pass, which is how the move lands the moment that step does. Then the
 * assignment is released and the next step is placed by the ordinary path,
 * which reads `waitFor` and pins the run to the new server.
 *
 * Steps that finished keep their venue: where work happened is history.
 * Returns whether it moved anything, so the pump knows to publish.
 */
function followMove(job: QueueJob): boolean {
  if (job.waitForResolved === undefined) return false;
  // A row still on the DELETED local narrator holds with its own sentence and
  // is queued again by hand (`step-venue.ts`); it is not a move to carry out.
  if (job.waitForResolved === RETIRED_LOCAL_NARRATOR_VENUE) return false;
  const chosen = job.waitFor;
  if (chosen === undefined || chosen === WAIT_FOR_ANY || chosen === job.waitForResolved) return false;
  if (job.steps.some((step) => step.status === 'running')) return false;
  job.waitForResolved = undefined;
  for (const step of job.steps) {
    if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
    clearAdmissionHold(step);
    step.venue = undefined;
  }
  return true;
}

function releaseVenueIfNothingStands(job: QueueJob): void {
  if (job.waitForResolved === undefined) return;
  if (job.steps.some((step) => isTravellingGpuStep(step)
    && (step.status === 'done' || step.status === 'running'))) return;
  job.waitForResolved = undefined;
  for (const step of job.steps) step.venue = undefined;
}

/**
 * Put a terminal step back in the queue.
 *
 * A retried step is HELD, not queued: re-running is a decision, and a failure the
 * user has not looked at yet must not restart itself because the queue happened
 * to be running.
 *
 * See {@link releaseVenueIfNothingStands} for what happens to the machine the
 * failed attempt was assigned to, and why that is not a weakening of §4.3.
 */
export function retry(target: { jobId?: string; stepId?: string }): void {
  const reset = (step: QueueStep): void => {
    step.status = 'held';
    /*
     * THE REASON IS KEPT, IT IS ONLY NO LONGER THE ROW'S STATE — P6/F7, bug
     * hunt 2026-09-20. `step.error = undefined` here erased the ONE persisted
     * copy of a failure's account: the engine's stdout/stderr lives in memory
     * and a `ctx.report` line overwrites, so the stderr a failed Foundry clean
     * carried on `error` was all there was, and pressing Retry deleted it
     * before anybody had read it. It moves to {@link QueueStep.lastError},
     * which no status is derived from, so the row is not red and the account
     * survives the next attempt.
     */
    if (step.error !== undefined) step.lastError = step.error;
    step.error = undefined;
    /*
     * PRESSING RETRY IS THE GESTURE, so the row is no longer waiting for one.
     * A step that was stopped by hand, released, run and then failed would
     * otherwise carry `'user'` into its retry and be stepped over by the next
     * untargeted Start — a row somebody had just pressed Retry on, sitting
     * held while the queue ran past it.
     */
    step.stopReason = undefined;
    step.progress = {};
    step.metrics = {};
    step.output = undefined;
    step.outputPath = undefined;
    step.completionNotes = undefined;
    step.startedAt = undefined;
    step.finishedAt = undefined;
  };
  if (target.stepId) {
    const found = findStep(target.stepId);
    if (!found) throw new Error(`There is no step "${target.stepId}" in the queue.`);
    reset(found.step);
    /*
     * EVERYTHING DOWNSTREAM OF IT, TRANSITIVELY — the mirror of
     * `cascadeCancel`, which is what put those rows where they are.
     *
     * This walked ONE link until 2026-09-20 (bug hunt F6/Q2). A failure
     * cancels the whole subtree; a Retry on the failed step reset the step and
     * its CHILDREN, and a grandchild stayed `cancelled`. Owen's chain clean →
     * landing → prepare → tts → align → reassembly: Retry on the clean revived
     * clean and landing, the clean re-ran for hours, the export landed — and
     * the narration it was ordered for stayed cancelled with nothing saying
     * so. The same shape ends a narration retry with a rendered book, an
     * alignment, and no m4b.
     *
     * `done` IS SKIPPED, for `retry({jobId})`'s reason one rung down: a step
     * that already succeeded under this one is not re-run because a sibling
     * failed. Nothing downstream of a failure is `done` today — `cascadeCancel`
     * only touches non-terminal rows — but a future chain that forks is not
     * owed an hour of GPU by this walk.
     */
    for (const step of descendantsOf(found.job, found.step.id)) {
      if (step.status === 'done') continue;
      reset(step);
    }
    found.job.finishedAt = undefined;
    releaseVenueIfNothingStands(found.job);
  } else if (target.jobId) {
    const job = requireJob(target.jobId);
    // Steps that already SUCCEEDED are left alone — re-narrating a book because
    // its assembly failed is an hour of GPU nobody asked for.
    for (const step of job.steps) {
      if (step.status === 'done') continue;
      reset(step);
    }
    job.finishedAt = undefined;
    releaseVenueIfNothingStands(job);
  } else {
    throw new Error('Retrying needs to be told what to retry.');
  }
  changed();
}

// ────────────────────────────────────────────────────────────────────────────
// GPU thermal telemetry
// ────────────────────────────────────────────────────────────────────────────
//
// The SAMPLING lives in main (electron/gpu-thermal-sampler.ts) — this engine
// imports nothing that can run a process, which is what keeps it keeper-
// testable. What lives here is the RECORD: the latest reading for the snapshot,
// and a per-step accumulator so a finished run's analytics can say what the
// card went through — which is how "the Himmler run was slow" stops being a
// mystery and becomes "the card spent 40 minutes throttled".

let gpuThermal: GpuThermalReading | null = null;

interface ThermalAccumulator {
  samples: number;
  maxTempC: number;
  sumTempC: number;
  throttledSeconds: number;
  /** When the previous sample landed, for crediting throttled wall-time. */
  lastAt: number;
}

const thermalByStep = new Map<string, ThermalAccumulator>();

/**
 * Record a reading, or `null` for "nothing is sampling any more".
 *
 * Accumulates onto every RUNNING GPU step (the pool has one slot, so in
 * practice one). Throttled time is credited as the gap since the previous
 * sample when the CURRENT sample reports a throttle — wall-clock between
 * samples is what the card actually spent, and counting fixed intervals would
 * overcharge the first sample and undercharge a cadence change.
 */
export function recordGpuThermal(reading: GpuThermalReading | null): void {
  if (reading === null) {
    if (gpuThermal === null) return;
    gpuThermal = null;
    changed();
    return;
  }
  gpuThermal = reading;
  const now = new Date(reading.at).getTime();
  for (const live of runningSteps.values()) {
    if (live.resource !== 'gpu') continue;
    const acc = thermalByStep.get(live.stepId);
    if (acc === undefined) {
      thermalByStep.set(live.stepId, {
        samples: 1,
        maxTempC: reading.tempC,
        sumTempC: reading.tempC,
        throttledSeconds: 0,
        lastAt: now,
      });
      continue;
    }
    acc.samples += 1;
    acc.maxTempC = Math.max(acc.maxTempC, reading.tempC);
    acc.sumTempC += reading.tempC;
    if (reading.throttleActive && now > acc.lastAt) {
      acc.throttledSeconds += (now - acc.lastAt) / 1000;
    }
    acc.lastAt = now;
  }
  changed();
}

/** Whether anything is on the card — the sampler asks before spending a process. */
export function hasRunningGpuStep(): boolean {
  for (const live of runningSteps.values()) {
    if (live.resource === 'gpu') return true;
  }
  return false;
}

/** The finished step's thermal story, for its analytics. Consumes the accumulator. */
function takeThermalSummary(stepId: string): GpuThermalSummary | null {
  const acc = thermalByStep.get(stepId);
  thermalByStep.delete(stepId);
  if (acc === undefined || acc.samples === 0) return null;
  return {
    samples: acc.samples,
    maxTempC: acc.maxTempC,
    avgTempC: Math.round((acc.sumTempC / acc.samples) * 10) / 10,
    throttledSeconds: Math.round(acc.throttledSeconds),
  };
}

// ────────────────────────────────────────────────────────────────────────────
// GPU admission
// ────────────────────────────────────────────────────────────────────────────

/**
 * The external-GPU-job lock — THE reader, shared with the sweeps.
 *
 * This used to be a second, byte-identical copy of the one in
 * `parallel-tts-bridge.ts`. Two copies of a safety interlock is one copy that can
 * be fixed while the other is not, and the stale one fails silently: a lock it
 * does not notice simply means the sweep proceeds. Re-exported rather than
 * inlined so the scheduler's callers keep their import.
 */
export { externalGpuJobLock } from '../shared/gpu/external-job-lock';
import { externalGpuJobLock } from '../shared/gpu/external-job-lock';

/**
 * Who else holds the GPU. Injected rather than imported so the engine keeps its
 * one property — no Electron, no bridges — and the keeper suite can drive it.
 * main wires it to `gpu-arbiter.gpuHolder`.
 */
let gpuHolderProbe: () => string | null = () => null;
export function setGpuHolderProbe(probe: () => string | null): void {
  gpuHolderProbe = probe;
}

/** For the keeper suite: override the lock reader. */
let gpuLockProbe: () => string | null = externalGpuJobLock;
export function setGpuLockProbe(probe: () => string | null): void {
  gpuLockProbe = probe;
}

// ────────────────────────────────────────────────────────────────────────────
// Crucible admission: which server this book waits for
// ────────────────────────────────────────────────────────────────────────────
//
// The second half of GPU admission, and it applies ONLY to a step whose module
// says it can travel (`machines()`). Everything else is unchanged: the lock
// file and the arbiter, because those describe this machine's card.
//
// Injected rather than imported, for the property this whole file keeps: no
// Electron, no registry, no HTTP. `queue-ipc.ts` wires it to the real routing
// record and a real `ping`; the keeper drives every branch with a scripted
// record and a scripted prober.

/** What the scheduler needs to know about the registered Crucible servers. */
export interface CrucibleRoutingHost {
  /**
   * Every server in rank order, disabled ones included.
   *
   * ONE LIST AND ONE KIND OF SERVER. It carried a second half — which of these
   * answer on this machine's loopback — until Owen's ruling of 2026-09-19:
   * *"Crucible is configured to be system agnostic … it should effectively be
   * treated the same locally or otherwise."* Nothing in this scheduler asks
   * where a registered server is any more, so there is nothing for the record
   * to say about it.
   */
  routing(): { ranked: WaitForServer[] };
  /**
   * What a NEW row's `waitFor` is written as — the top-ranked server's NAME, or
   * `any` (crucible `docs/PHASE7-LANES.md` §4.2.1a).
   *
   * `null` means THERE IS NOTHING TO NAME: no server is registered, or every
   * one is disabled, and the setting says `top-ranked`. The row is then queued
   * with no answer and admission says so by name — see `holdNoAnswer`. Writing
   * a name there would be the manufactured instruction §4.2.1a exists to
   * prevent, and writing `any` would be a silent default.
   */
  defaultWaitFor(): string | null;
  /*
   * A `dial()` WAS HERE — the queue-wide GPU dial, read on every admission pass.
   * Removed 2026-09-19 with the dial itself (Owen: *"that works for me"*); see
   * `shared/queue/wait-for.ts` for what replaced it and why.
   */
  /**
   * DOES THIS MACHINE ANSWER, AND IS SOMETHING ALREADY ON ITS CARD.
   *
   * ── Why it reads activity and not only the ping (Owen, 2026-09-19) ────────
   *
   * *"Poll the server to see if it's available. If it isn't, it just waits in
   * the queue until it's available."* Until this date the scheduler's only way
   * of learning that a machine was occupied was a `409 server_busy` — which
   * arrives AFTER a full prep and a submit, and which the row then paid for
   * again on every cool-off expiry (bug hunt 2026-09-19, A2). Crucible
   * publishes the holder on `GET /v1/activity`, so the answer exists before
   * anything is sent, and this seam is where it enters the scheduler.
   *
   * `busy` is the holder's own line in the ONE spelling
   * ({@link busyLineFor}), so a row's sentence does not change wording between
   * the polled wait and the refused one. `null` means *nothing is on the
   * card that this read can see*: the lane is accepting work, or the server is
   * too old to publish activity at all (the route arrived in Crucible 0.5.0).
   * The second case is not a guess dressed as an answer — it is the case the
   * `409` backstop exists for, and the backstop is still wired.
   *
   * The PROGRESS is inside the line and is deliberately not a second field: it
   * belongs to somebody else's job, and a number handed to the scheduler beside
   * our row would be drawn on our row's bar.
   *
   * ── The shadow (Owen, 2026-09-26) ─────────────────────────────────────────
   *
   * `shadow` is somebody else's work on that card, for the page to draw on
   * the server's lane: never scheduled on and never put on a row. `null`
   * means the read saw the card and nothing foreign is on it. ABSENT means
   * this read could not see the card at all (an old server, a refused activity
   * read), which is not evidence that it is empty, so an absent shadow never
   * lifts a 409's cool-off early.
   */
  reach(server: string): Promise<
    {
      reachable: true;
      /** `queueDepth`: the server's lane + waiting count, when the read could see it. */
      busy: { line: string; queueDepth?: number | null } | null;
      shadow?: ServerShadow | null;
    }
    | { reachable: false; detail: string }
  >;
  /**
   * ONE SERVER'S `GET /v1/voices`, the fields the voice filter reads (BF-16). Asked only for a step
   * that renders a voice, cached by the engine, and refused by the server's own words when it fails.
   * Absent on a host that cannot ask: voiced work then holds with a sentence saying so.
   */
  voices?(server: string): Promise<readonly VoiceRowFacts[]>;
}

/**
 * ONE LEASE PER ROW — the two calls the scheduler makes, injected.
 *
 * INJECTED rather than imported for the property this whole file keeps: no
 * Electron, no registry, no HTTP. `electron/crucible/lease.ts` reaches the
 * server registry and `app.on('before-quit')`, so importing it here would make
 * the scheduler unloadable outside Electron — which the keeper suite, the CLI
 * and every headless run depend on. `queue-ipc.ts` wires the real one.
 *
 * NULL IS A REAL STATE and not a missing fact: a build that wired no lease seam
 * runs every step outside a row scope, which is exactly the behaviour before
 * this existed — a lease per act, released by the act that took it. Nothing is
 * masked, because nothing here was going to lease anyway.
 */
export interface CrucibleLeaseHost {
  /** Run one step inside its run's lease scope. */
  withRowScope<T>(row: string, fn: () => Promise<T>): Promise<T>;
  /**
   * TAKE THIS RUN'S LEASE BEFORE THE SLOT IS TAKEN — admission's own door.
   *
   * Owen, 2026-09-19: *"It reserves the lease, THEN it takes the slot and
   * starts real work."* Until this date the lease was taken INSIDE the step,
   * minutes into a prep, by whichever bridge the act reached — so the card was
   * "taken" by a row that had not asked for it yet, and a row refused `409
   * leased` had already written its venue and spent its prep (A1, A2).
   *
   * So the scheduler asks first. It resolves the model the `act` runs on at
   * `server` — the server's own answer, `GET /v1/capability`, which is why this
   * is async and injected — takes the lease, and parks it on the ROW, where the
   * step's own `withCrucibleLease` finds it and reuses it rather than taking a
   * second one.
   *
   * Refusals PROPAGATE and are not translated here: a `409 leased` throws
   * carrying `busyLine` (the one rule, `busyLineOf`), which the pump reads as a
   * WAIT; anything else is a sentence naming the misconfiguration, and the row
   * holds on it rather than failing.
   *
   * OPTIONAL, and absence is a real state rather than a missing fact: a build or
   * a keeper that wired a seam without it gets the behaviour that came before —
   * the step takes its own lease when it runs. Nothing is masked, because
   * nothing was reserved.
   */
  reserveRow?(
    row: string,
    /** `model`: the one a person chose for the step, when it is on the server's card. */
    where: { server: string; act: string; model?: string },
    /** The server's line, while the session waits in it ("waiting, #2 of 3 in …"). */
    onWait?: (line: string) => void,
  ): Promise<void>;
  /** Give back the lease this run was holding, if any. Never throws. */
  closeRow(row: string): Promise<void>;
  /**
   * WHAT THIS RUN IS HOLDING — the machine and the class — or null when it
   * holds none.
   *
   * The scheduler compares it to what the NEXT step would take
   * ({@link nextActWouldUseHeldCard}) and keeps the lease only when they are
   * the same card: a lease is per model, a server holds one, and keeping it
   * open for an act that wants a different model is a refusal this app hands
   * itself. Synchronous and local: it reads the map `withRowScope` fills, and
   * never the network.
   *
   * The MODEL ID is deliberately not in this answer even though the lease is
   * on one. Since phase 15 the id for an act is the server's, learnt over the
   * wire at reserve time, so this side cannot name what the NEXT act's id will
   * be — an id here would only ever be compared against a `null` nothing can
   * produce, which is the defect §H names (`leasedModel`, removed).
   */
  leaseHeld(row: string): HeldRowLease | null;
}

/**
 * A ROW'S OPEN LEASE, in the two terms both sides of the comparison can state.
 *
 * `server` because a lease lives on one machine, and `act` because the
 * capability class is what this side knows about a step that has not started
 * (`StepModule.crucibleClass`). The model id the lease is actually on belongs
 * to the server and is not carried here — see `leaseHeld` above.
 */
export interface HeldRowLease {
  /** The machine the card is on, by NAME — `local`, or a registry entry. */
  readonly server: string;
  /** The capability class the lease was taken under: `clean`, `simplify`, … */
  readonly act: string;
}

let crucibleLeaseHost: CrucibleLeaseHost | null = null;

/** main wires this once, in `startQueueEngine`. The keeper passes a fake. */
export function setCrucibleLeaseHost(host: CrucibleLeaseHost | null): void {
  crucibleLeaseHost = host;
}

let crucibleHost: CrucibleRoutingHost | null = null;

/** main wires this once, in `startQueueEngine`. The keeper passes a fake. */
/**
 * THE ABORT REASON THAT MEANS *STOPPED, NOT CANCELLED* — Foundry's
 * `RESUMABLE_STOP`, handed in by main because this module imports no Electron
 * and no vendored subtree.
 *
 * ── Why a reason on the abort and not a flag on the run ────────────────────
 *
 * Foundry's argument, and it is the right one: `RunOptions` is handed over once,
 * at `runJob`, before the engine has spawned — and WHICH BUTTON somebody presses
 * four minutes later is not a fact that exists at that moment. `abort(reason)`
 * carries a value at the instant of the gesture, which is the only moment the
 * two gestures are still distinguishable.
 *
 * ── ABSENT MEANS CANCEL, on both sides of the seam ─────────────────────────
 *
 * Their `isResumableStop` reads anything else — a bare abort, a DOMException, a
 * lookalike string — as a CANCEL, which destroys a reading's bank. So the
 * gentler behaviour is the one that must be asked for by name, and this engine
 * keeps that rule rather than inverting it locally: every abort below is bare
 * unless its door means *you can press Start again*. A call site that forgets
 * therefore discards, which is a user-visible "it started over" rather than a
 * silent promise this side cannot keep.
 *
 * UNSET IN A BUILD THAT NEVER MOUNTED FOUNDRY, which is every keeper and every
 * run with no hosted window. `undefined` is then passed as the reason, which is
 * a bare abort — the same thing that happened before this existed.
 */
let resumableStopReason: unknown;

export function setResumableStopReason(reason: unknown): void {
  resumableStopReason = reason;
}

export function setCrucibleRoutingHost(host: CrucibleRoutingHost | null): void {
  crucibleHost = host;
  reachCache.clear();
  voiceCache.clear();
  busyHolds.clear();
  /*
   * The sweep has nothing to sweep without a record, so it STOPS here when the
   * record goes away. It is ARMED in `configure` and nowhere else — that is the
   * engine's start, it is where the cadence is settled, and main wires the host
   * BEFORE it configures (`queue-ipc.ts`). The timer reads `crucibleHost` live,
   * so a host swapped in under a running sweep is simply the one it asks next.
   */
  if (host === null) stopReachSweep();
}

/** What one `reach` came back with — the host's own shape, kept verbatim. */
type ReachAnswer = Awaited<ReturnType<CrucibleRoutingHost['reach']>>;

interface ReachEntry {
  at: number;
  /** `null` while the probe is in flight — asked, not yet answered. */
  answer: ReachAnswer | null;
}

/**
 * What each server last said, and when.
 *
 * A CACHE OF THIS CLIENT'S OWN OBSERVATIONS, never of the server's capacity: it
 * answers "did the address answer when we asked", which is the only thing a
 * poll can honestly answer (crucible `docs/PHASE7-LANES.md` §2.5). Whether
 * there is room is settled at the door by `POST /v1/jobs`, and a 409 arrives
 * on a step's own refusal ({@link holdServerBusy}) rather than through
 * anything here.
 *
 * It expires on the admission recheck cadence, so a server that came back up is
 * re-asked on the next tick rather than staying unreachable until a restart.
 */
const reachCache = new Map<string, ReachEntry>();

/**
 * WHAT EACH SERVER LAST SAID IT CAN SPEAK — its `GET /v1/voices` rows, for the voice filter (BF-16).
 *
 * Asked only while a step that renders a voice is waiting for admission, never on the sweep, and
 * held for {@link VOICE_ROWS_TTL_MS}: a voice is pulled or a server restarted on a scale of minutes,
 * and a book that names a voice re-reads the answer on that cadence. `rows: null` with `error` is a
 * server that would not answer the question; it counts as unknown, never as "it has no voices".
 */
interface VoiceRowsEntry {
  at: number;
  /** `null` while in flight, or when the ask failed (`error` then says why). */
  rows: readonly VoiceRowFacts[] | null;
  inFlight: boolean;
  error?: string;
}
const voiceCache = new Map<string, VoiceRowsEntry>();
const VOICE_ROWS_TTL_MS = 30_000;

/** Ask one server for its voices unless a fresh answer or an ask is already in hand. */
function askVoices(name: string): void {
  const host = crucibleHost;
  if (host === null || typeof host.voices !== 'function') return;
  const entry = voiceCache.get(name);
  if (entry !== undefined && (entry.inFlight || Date.now() - entry.at <= VOICE_ROWS_TTL_MS)) return;
  voiceCache.set(name, { at: Date.now(), rows: entry?.rows ?? null, inFlight: true });
  void host.voices(name)
    .then((rows) => { voiceCache.set(name, { at: Date.now(), rows, inFlight: false }); })
    .catch((err) => {
      voiceCache.set(name, {
        at: Date.now(), rows: null, inFlight: false, error: (err as Error)?.message || String(err),
      });
    })
    .finally(() => pump());
}

/** One server's rows judged for a voice, or `unknown` while they are not in hand (and asked for). */
function voiceAtFor(
  server: string,
  need: { voice: string; identity?: VoiceIdentity },
): VoiceAtServer | { kind: 'unknown' } {
  const entry = voiceCache.get(server);
  if (entry === undefined || Date.now() - entry.at > VOICE_ROWS_TTL_MS) askVoices(server);
  if (entry === undefined || entry.rows === null) return { kind: 'unknown' };
  return voiceAtServer(entry.rows, need.voice, need.identity);
}

/** One server's 409, held for a cool-off so the queue does not hammer the door. */
interface BusyHold {
  line: string;
  /** When the refusal landed: only a read ASKED after this may lift it early. */
  since: number;
  until: number;
}
const busyHolds = new Map<string, BusyHold>();

/**
 * The last FOREIGN holder each server's poll saw ({@link ServerShadow}), or
 * `null` when it saw the card and nothing foreign on it. No entry when the poll
 * could not see the card, or has not asked yet.
 *
 * Kept apart from {@link reachCache} because that entry is emptied while a
 * probe is in flight, and the page would blink the shadow off on every poll.
 */
const lastShadows = new Map<string, ServerShadow | null>();

function reachTtlMs(): number {
  /*
   * On the tiered cadence an answer lives no longer than one sweep, or a
   * stepped-up sweep would find every answer still fresh and ask nothing. It
   * never lives LONGER than the admission tick, so a book queued while the
   * sweep is idle is not routed on a minute-old answer.
   */
  if (reachSweepMs === null) return Math.min(admissionRecheckMs, reachSweepTierMs());
  return admissionRecheckMs;
}

function serverState(name: string): ServerState {
  const busy = busyHolds.get(name);
  if (busy !== undefined) {
    if (busy.until > Date.now()) return { kind: 'busy', line: busy.line };
    busyHolds.delete(name);
  }
  const entry = reachCache.get(name);
  if (entry === undefined) return { kind: 'unknown' };
  // In flight, or stale. Both are "nobody has a current answer", and the
  // difference matters only to `askReach`, which will not ask twice.
  if (entry.answer === null) return { kind: 'unknown' };
  if (Date.now() - entry.at > reachTtlMs()) return { kind: 'unknown' };
  if (!entry.answer.reachable) return { kind: 'unreachable', detail: entry.answer.detail };
  /*
   * THE POLLED BUSY, and it is the same state as the refused one.
   *
   * `decideWaitFor` already knows what to do with `busy`: an `any` row skips
   * that machine and takes the next enabled one, a row that NAMES it holds with
   * the holder's line, and neither launches. All that changed on 2026-09-19 is
   * WHEN the scheduler learns it — on the 15 s reach sweep rather than from a
   * `409` the row paid a full prep and a submit for (A2). The rule is untouched;
   * this is the same fact arriving earlier.
   *
   * A busy answer is re-asked on the sweep's own cadence exactly as a ready one
   * is, because it expires the same way: the holder finishing is the thing the
   * row is waiting for, and nothing else would notice it.
   */
  const held = entry.answer.busy ?? null;
  // POLLED, so a step whose work waits in the server's own line may join it
  // (`WaitForFacts.queuesOnServer`); a refusal's hold above carries no such mark.
  return held === null
    ? { kind: 'ready' }
    : { kind: 'busy', line: held.line, polled: { queueDepth: held.queueDepth ?? null } };
}

/** The same observation, or a different one? Compares the ANSWER, not its age. */
function sameReachAnswer(a: ReachEntry['answer'], b: ReachEntry['answer']): boolean {
  if (a === null || b === null) return a === b;
  if (a.reachable) {
    // A machine that became busy, or stopped being, is a CHANGE the page must
    // hear about — it is the difference between a row that is about to start
    // and one that is waiting on somebody else's book.
    // The shadow too: its progress moving is what makes its bar move.
    return b.reachable && (a.busy?.line ?? null) === (b.busy?.line ?? null)
      && sameShadow(a.shadow, b.shadow);
  }
  return !b.reachable && a.detail === b.detail;
}

function sameShadow(a: ServerShadow | null | undefined, b: ServerShadow | null | undefined): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return (a ?? null) === (b ?? null);
  return a.kind === b.kind && a.holder === b.holder && a.what === b.what
    && a.progress === b.progress && a.message === b.message && a.since === b.since;
}

/**
 * What one answer says about the card's foreign holder, into
 * {@link lastShadows}, and whether it lifts a 409's cool-off.
 *
 * A read that SAW the card empty (`shadow: null`, nothing busy), asked after
 * the refusal landed, supersedes the cool-off: the holder is gone, and waiting
 * out the rest of the tick is the "when it finishes, bookforge tries" Owen
 * asked for arriving late. A read that could not see (no `shadow` at all) says
 * nothing about it either way.
 */
function noteShadow(name: string, answer: ReachAnswer, askedAt: number): void {
  if (!answer.reachable || answer.shadow === undefined) {
    lastShadows.delete(name);
    return;
  }
  lastShadows.set(name, answer.shadow);
  const hold = busyHolds.get(name);
  if (hold !== undefined && answer.shadow === null && answer.busy === null && askedAt >= hold.since) {
    busyHolds.delete(name);
  }
}

/** Ask one server whether it answers, once, and pump again when it says. */
function askReach(name: string): void {
  const host = crucibleHost;
  if (host === null) return;
  const entry = reachCache.get(name);
  if (entry !== undefined && entry.answer === null) return; // already in flight
  /*
   * WHAT WE KNEW BEFORE, kept so the answer can be compared to it. `pump()`
   * publishes only when it CHANGES SOMETHING IN THE QUEUE, and a machine going
   * down changes nothing there when the queue is empty — which is precisely the
   * case the page needs to hear about. So a changed observation publishes on its
   * own account, and an unchanged one does not, because a snapshot a second is
   * a redraw a second for a fact that did not move.
   */
  const prior = entry?.answer ?? null;
  const askedAt = Date.now();
  reachCache.set(name, { at: askedAt, answer: null });
  void host.reach(name)
    .then((answer) => {
      reachCache.set(name, { at: Date.now(), answer });
      noteShadow(name, answer, askedAt);
    })
    .catch((err) => {
      // A prober that THREW is not a reachable server, and it is not silence
      // either: the throw is the detail.
      lastShadows.delete(name);
      reachCache.set(name, {
        at: Date.now(),
        answer: { reachable: false, detail: `${(err as Error)?.message || String(err)}.` },
      });
    })
    .finally(() => {
      if (!sameReachAnswer(prior, reachCache.get(name)?.answer ?? null)) publish();
      pump();
    });
}

/**
 * ASK EVERY ENABLED SERVER WHETHER IT IS THERE, ON A CADENCE, WITH NOBODY
 * WAITING ON THE ANSWER.
 *
 * ── The defect this closes ─────────────────────────────────────────────────
 *
 * Until this, {@link askReach} was called from one place: admission, about the
 * ONE server a queued row had been told to wait for. That is exactly right for
 * routing and useless for a page. With an empty queue nothing ever asked, so
 * the bench drew a lane per engine and could not say whether the machine behind
 * it was awake — an operator whose Mac was asleep saw a lane indistinguishable
 * from a working one and learnt the truth only after queueing a book and
 * watching it not start.
 *
 * ── What it costs ──────────────────────────────────────────────────────────
 *
 * ONE `GET /v1/activity` PER ENABLED SERVER PER TICK (a `GET /v1/ping` only
 * when that fails), the same call admission already makes, through the same
 * seam, landing in the same cache. The tick is 60 s when nobody is looking,
 * 15 s with the queue page open and work queued, and 5 s while a book waits on
 * a card somebody else holds ({@link reachSweepTierMs}, Owen 2026-09-26).
 *
 * ── The rules ──────────────────────────────────────────────────────────────
 *
 *  - A DISABLED SERVER IS NEVER PINGED. The operator switched it off; a round
 *    trip to prove what they already said is the reasoning `voice-inventory.ts`
 *    states about the same question.
 *  - ONLY `unknown` IS ASKED — never asked, in flight, or aged past
 *    {@link reachTtlMs}. A fresh answer is not re-asked, so the cadence is a
 *    ceiling on traffic and not a floor.
 *  - `askReach` holds the in-flight guard and republishes on `.finally(pump)`,
 *    so a slow machine cannot stack probes and an answer that CHANGES reaches
 *    the page on the pump that follows it.
 */
let reachSweepTimer: ReturnType<typeof setInterval> | null = null;

/**
 * How often the sweep runs. `null` means the TIERED cadence below
 * ({@link reachSweepTierMs}), with {@link reachTtlMs} following it so that
 * every tick finds the last answer expired and asks again.
 *
 * `0` turns the sweep OFF, and it is a real setting rather than a way of saying
 * nothing: `tools/test-queue-wait-for.js` drives the router with a scripted
 * prober and asserts WHICH servers a routing decision asked about, which a
 * background sweep would drown.
 */
let reachSweepMs: number | null = null;

/*
 * THE TIERED CADENCE, the default when nothing set {@link reachSweepMs}. Owen,
 * 2026-09-26: *"it can poll at a reasonable rate. we dont need to hit it every
 * 500 ms or anything. i dont want to bog down the server with constant
 * polling. but polling can step up a little bit if theres something in the
 * queue and its waiting to take the gpu"*.
 *
 * One `GET /v1/activity` per enabled server per tick (the ping only when that
 * fails), so the waiting tier is twelve requests a minute to one machine.
 */
/** A book is waiting for a card somebody else holds: step up. */
const REACH_WAITING_MS = 5_000;
/** The queue page is open and something is in the queue. */
const REACH_WATCHED_MS = 15_000;
/** Nobody is looking and nothing is waiting on a stranger. */
const REACH_IDLE_MS = 60_000;

/** Whether a window has the queue page open and visible (`queue-ipc.ts`, `jobs:watch`). */
let queueWatched = false;

/** main tells the engine when the queue page opens or closes, in any window. */
export function setQueueWatched(on: boolean): void {
  if (queueWatched === on) return;
  queueWatched = on;
  retuneReachSweep();
}

/**
 * Which tier the sweep is on now.
 *
 * WAITING needs both halves: a released book with a travelling GPU step ready
 * to go while the queue runs, AND a server that somebody else is holding (a
 * shadow, a busy answer, or a 409 cool-off). A book waiting behind this app's
 * OWN render needs no polling at all, because that render landing pumps the
 * queue itself, and a nine-hour render must not be polled at 5 s for nine hours.
 */
function reachSweepTierMs(): number {
  if (running && heldByOthersSomewhere() && jobs.some((job) => job.pending !== true
    && job.steps.some((s) => s.status === 'queued' && s.resource === 'gpu' && s.travels === true))) {
    return REACH_WAITING_MS;
  }
  if (queueWatched && jobs.some((job) => job.steps.some((s) => !TERMINAL_STEP_STATUSES.has(s.status)))) {
    return REACH_WATCHED_MS;
  }
  return REACH_IDLE_MS;
}

/*
 * A stranger's shadow, or a stranger's 409 still cooling off. NOT a busy reach
 * answer on its own: the lane reads busy under our OWN render too, and that is
 * exactly the case that must not step the poll up.
 */
function heldByOthersSomewhere(): boolean {
  const now = Date.now();
  for (const hold of busyHolds.values()) if (hold.until > now) return true;
  for (const shadow of lastShadows.values()) if (shadow !== null) return true;
  return false;
}

function reachSweepCadenceMs(): number {
  return reachSweepMs ?? reachSweepTierMs();
}

/** The cadence the running timer was armed on, so a retune re-arms only on a change. */
let armedSweepMs: number | null = null;

/**
 * Move the sweep to the tier the queue is in now. Called after every pump and
 * when the page opens or closes; re-arms only when the tier CHANGED, so it is
 * free to call. A cadence someone set explicitly (the keepers) is never retuned.
 */
function retuneReachSweep(): void {
  if (reachSweepMs !== null || crucibleHost === null) return;
  if (reachSweepTimer !== null && armedSweepMs === reachSweepTierMs()) return;
  armReachSweep();
}

function armReachSweep(): void {
  stopReachSweep();
  if (crucibleHost === null) return;
  const every = reachSweepCadenceMs();
  if (every <= 0) return;
  armedSweepMs = every;
  // Now, and then on the cadence: a window opened at boot should not spend the
  // first TTL unable to say whether the machines are up.
  sweepReach();
  reachSweepTimer = setInterval(() => { sweepReach(); }, every);
  // The queue must never be the reason a process stays alive.
  if (typeof reachSweepTimer.unref === 'function') reachSweepTimer.unref();
}

function stopReachSweep(): void {
  armedSweepMs = null;
  if (reachSweepTimer === null) return;
  clearInterval(reachSweepTimer);
  reachSweepTimer = null;
}

function sweepReach(): void {
  const host = crucibleHost;
  if (host === null) return;
  let ranked: readonly WaitForServer[];
  try {
    ranked = host.routing().ranked;
  } catch {
    // A record that will not parse is refused by name at admission. There is
    // nothing to ping and nothing to say about it here.
    return;
  }
  for (const row of ranked) {
    if (!row.enabled) continue;
    if (serverState(row.name).kind !== 'unknown') continue;
    askReach(row.name);
  }
}

/**
 * ONE SERVER, HELD OFF FOR ONE ADMISSION TICK after it answered 409.
 *
 * crucible `docs/ARCHITECTURE.md` §3 and PHASE7-LANES §6: a 409 is the one
 * answer that is never the step's fault, it names the holder, and the client's
 * own queue holds the row and retries. The row itself is parked by
 * `settleStep`; this is the other half — the door is remembered as shut so the
 * next admission pass does not walk straight back into it.
 *
 * Keyed by SERVER, not by row: every book waiting on that machine is waiting on
 * the same job, and telling one of them while the others retry in a loop would
 * be the tight polling this exists to avoid.
 *
 * A no-op for a row that names no machine (or `any`): there is no door to
 * remember, and `any` would hold off every server at once.
 */
function holdServerBusy(job: QueueJob, busyLine: string): void {
  const server = job.waitForResolved ?? job.waitFor;
  if (server === undefined || server === WAIT_FOR_ANY) return;
  holdServerBusyAt(server, busyLine);
}

/**
 * The same cool-off, for the door that KNOWS which machine refused it.
 *
 * Admission's reserve does (2026-09-19): it asks one named server for the
 * lease, so an `any` row refused there holds off THAT machine and is free to
 * take the next enabled one on the very next pass. {@link holdServerBusy}
 * cannot do that — it derives the machine from the row, and an `any` row that
 * has not been assigned one names none — and guessing would have held off every
 * server at once.
 */
function holdServerBusyAt(server: string, busyLine: string): void {
  const now = Date.now();
  busyHolds.set(server, { line: busyLine, since: now, until: now + admissionRecheckMs });
  /*
   * SOMETHING ELSE TOOK IT FIRST, so look at who (Owen, 2026-09-26: *"if it
   * fails to take a lease because something else beat it by taking the lease
   * first, it updates with the new item in the gpu"*). The last read is older
   * than this refusal, so it is dropped and the card re-read now rather than on
   * the next tick. Only while the sweep is on: with it off, nothing asks in the
   * background, which is what the routing keeper counts on.
   */
  if (reachSweepCadenceMs() > 0) {
    const entry = reachCache.get(server);
    if (entry === undefined || entry.answer !== null) {
      reachCache.delete(server);
      askReach(server);
    }
  }
}

/**
 * A BUSY ANSWER FROM THE MACHINE THIS BOOK IS HOLDING — parked on its own tail,
 * and named as such.
 *
 * Owen, 2026-09-20: a book keeps its card across its GPU steps, so the only
 * thing that can refuse the next act there is the previous act of the SAME book
 * finishing its teardown. Three things follow, and each is the opposite of what
 * a stranger's 409 does:
 *
 *  - NOTHING SERVER-WIDE IS RECORDED. `busyHolds` means *somebody holds that
 *    machine*, and every other book bound for it reads that. Our own tail is
 *    not a fact about the server.
 *  - THE VENUE AND THE HOLD STAND. §4.3 already keeps the run on the machine it
 *    started on, and the hold is what keeps the slot charged for it; releasing
 *    either would hand the card away in the one moment the ruling says it must
 *    not be handed away.
 *  - IT IS RE-ASKED IN SECONDS (`heldJobRecheckMs`), not in fifteen.
 *
 * The sentence says all of that, because a row that reads "busy" with no other
 * words is the row Owen read as the queue being stuck behind a stranger.
 */
function parkOnOwnTail(step: QueueStep, server: string, busyLine: string): void {
  heldTailParks.set(step.id, Date.now() + heldJobRecheckMs);
  holdStep(step, `Waiting for ${server}: this book's previous step is still closing there `
    + `— ${busyLine} The card is held for this book, not queued behind another; it goes on in a `
    + 'moment.');
}

/** Does this run carry a step that can be sent to a Crucible server? */
function jobTravels(job: QueueJob): boolean {
  return job.steps.some((step) => step.travels === true);
}

/**
 * IS THIS RUN A BOOK BEING ADDED — the one question Pending turns on.
 *
 * Both halves are required and each is a different fact. {@link
 * STAGED_JOB_TYPES} says the act is a book's render rather than a pass ordered
 * from somewhere else; `travels` says the module can actually be sent to a
 * machine, so there is a server to choose in Pending at all. A render whose
 * module had not been taught to travel would have nothing to decide there, and
 * a Send-to-queue press over an empty picker is a press for nothing.
 */
function jobIsStageable(job: QueueJob): boolean {
  return job.steps.some((step) => STAGED_JOB_TYPES.has(step.type) && step.travels === true);
}

/**
 * PUT A RUN IN PENDING — the whole of what staging IS, in one function.
 *
 * Both halves or neither. The flag alone would leave a book drawn in Pending
 * whose steps `pump` is free to claim; the held steps alone would leave a run
 * nothing can release, because `sendToQueue` is the only door that releases them
 * and it refuses a run that is not `pending`. Two doors compose runs — `enqueue`
 * and `appendStep` — and a rule performed in two places is a rule that gets half
 * of it right in one of them, which is exactly how a narration run came to be
 * born un-staged (see the block in `appendStep`).
 */
/**
 * A RUN A PERSON STOPPED GOES BACK TO PENDING, AND GIVES UP ITS CARD (Owen,
 * 2026-09-25: *"if i hit stop it should give up the lease and move to pending
 * again"*). It used to stay on its lane, still assigned to the server, still
 * drawn in the slot.
 *
 * The same promise {@link returnToPending} makes since 2026-11-10, when it
 * stopped being "start over". A Stop promises the work already done is kept, so a `done` step stays done
 * and the stopped one stays `held` and interrupted — Send to queue releases it
 * and it resumes where it stopped. What goes is everything that binds the run
 * to a card: the assignment, the venues of the steps still to run, the parks,
 * and the row's lease. Its own picker (`waitFor`) is left as the operator
 * set it.
 *
 * Only once NOTHING of the run is running: a Stop of a whole run settles each
 * running step in turn, and the last one to land moves the run.
 */
function stoppedRunToPending(job: QueueJob): void {
  if (!jobIsStageable(job) || isPending(job)) return;
  if (job.steps.some((step) => step.status === 'running')) return;
  job.pending = true;
  job.waitForResolved = undefined;
  for (const step of job.steps) {
    if (TERMINAL_STEP_STATUSES.has(step.status)) continue;
    step.status = 'held';
    step.venue = undefined;
    forgetStepParks(step.id);
  }
  if (crucibleLeaseHost !== null) void crucibleLeaseHost.closeRow(job.id);
  getMainLogger().info(`[QUEUE] ${job.title} was stopped: back to Pending, its card and lease given up`);
}

function stageRun(job: QueueJob): void {
  job.pending = true;
  for (const step of job.steps) step.status = 'held';
}

function stepTravels(type: JobType, config: Record<string, unknown>): boolean {
  const mod = modules.get(type);
  if (!mod || mod.machines === undefined) return false;
  return mod.machines(config ?? {}) === 'any';
}

/**
 * The capability class a step asks a Crucible for, or undefined — the module's
 * own answer, copied onto the step for the scheduler and the bench to read
 * without the registry (`QueueStep.crucibleClass`). Re-asked on every load, like
 * `stepTravels`, because the module is the authority.
 */
function stepCrucibleClass(type: JobType, config: Record<string, unknown>): string | undefined {
  const mod = modules.get(type);
  return mod?.crucibleClass?.(config ?? {}) ?? undefined;
}

/**
 * WHERE THIS STEP RUNS, or why it is not running yet.
 *
 * Synchronous on purpose — the pump is — so every network answer it needs has
 * either been cached already or is asked for here and decided on the next pass.
 */
type CrucibleAdmission =
  | {
      ok: true;
      venue: string;
    }
  | { ok: false; reason: string; fail?: boolean };

function crucibleAdmission(
  job: QueueJob,
  /*
   * THIS RUN IS HOLDING THE CARD IT IS ASKING FOR (`gpuHoldOf`, Owen
   * 2026-09-20). Passed in rather than re-derived here because the pump has
   * already asked — one owner of the question, and a second derivation could
   * answer differently in the same tick.
   */
  cardHeld: boolean,
  /*
   * THE CAPABILITY CLASS THIS STEP NEEDS, or undefined when its module names
   * none. Passed in for `gpuSlotTaken`'s reason — the pump has already computed
   * it (`step.crucibleClass`), and re-deriving it here would be a second owner
   * of a per-step fact. `canServe` reads the coordination record (`routes.ts`),
   * where `unknown` is capable, so this filters a venue out ONLY on an explicit
   * `enabled: false` (Owen's pages-refused report, 2026-09-21).
   */
  needClass: string | undefined,
  /*
   * THIS STEP'S WORK WAITS IN THE SERVER'S OWN LINE (`StepModule.queuesOnServer`),
   * so a card busy with another client's work is a line to join, not a reason
   * to park. Asked by the pump of the module, once per pass.
   */
  queuesOnServer = false,
  /*
   * THE VOICE THIS STEP RENDERS (`StepModule.voiceNeeded`), or undefined. BF-16, Owen's ruling 5:
   * only a server whose live row is this voice and can load it is a venue.
   */
  needVoice?: { voice: string; identity?: VoiceIdentity },
): CrucibleAdmission {
  const host = crucibleHost;
  if (host === null) {
    // NOT a fallback to the local card: a build whose queue cannot ask where a
    // render goes must say so, not quietly take this machine's GPU.
    return {
      ok: false,
      reason: 'Waiting: this build did not wire the queue\'s Crucible routing, so nothing can say '
        + 'where this book renders. That is a bug in BookForge, not a setting.',
    };
  }

  if (needVoice !== undefined && typeof host.voices !== 'function') {
    return {
      ok: false,
      reason: 'Waiting: this build did not wire the queue\'s voice lookup, so nothing can say which server '
        + `has voice "${needVoice.voice}". That is a bug in BookForge, not a setting.`,
    };
  }

  let record: { ranked: WaitForServer[] };
  try {
    record = host.routing();
  } catch (err) {
    // A corrupt routing record is refused by `routing.ts`, in its own words,
    // and those words carry the repair. They are shown rather than replaced.
    return { ok: false, reason: `Waiting: ${(err as Error)?.message || String(err)}` };
  }

  const verdict = decideWaitFor({
    queuesOnServer,
    waitFor: job.waitFor,
    resolved: job.waitForResolved,
    ranked: record.ranked,
    state: serverState,
    // A BOOK IS ATOMIC ON THE CARD (Owen, 2026-09-20). See `WaitForFacts.holdsThisCard`:
    // it is what stops this run being parked on its own render's activity line.
    holdsThisCard: cardHeld,
    // OUR OWN bookkeeping, never the server's state: how many GPU steps
    // BookForge already has in flight there (crucible
    // `docs/PHASE7-LANES.md` §2.4). It is what lets two books render on two
    // machines while two books bound for one machine take turns.
    gpuSlotTaken: (server) => gpuSlotTakenAt(server),
    // THE CAPABILITY FILTER. `undefined` needClass switches it off entirely;
    // otherwise a server is a candidate only if it has not published
    // `enabled: false` for this class — `unknown` (unread, or class unmentioned)
    // is CAPABLE (`crucibleServesClass`, `routes.ts`).
    needClass,
    canServe: (server) => crucibleServesClass(server, needClass ?? '') !== 'refused',
    ...(needVoice === undefined ? {} : {
      needVoice: `voice "${needVoice.voice}"${needVoice.identity === undefined ? '' : ` (${describeVoiceIdentity(needVoice.identity)})`}`,
      voiceAt: (server: string) => voiceAtFor(server, needVoice),
    }),
  });

  switch (verdict.kind) {
    case 'run':
      return { ok: true, venue: verdict.server };
    case 'ask':
      askReach(verdict.server);
      return { ok: false, reason: verdict.sentence };
    case 'hold': return { ok: false, reason: verdict.sentence };
    case 'refuse': return { ok: false, reason: verdict.sentence, fail: true };
  }
}

/**
 * A SERVER'S GPU SLOT IS FULL OF OUR OWN WORK — the phrase naming it, or null.
 *
 * The count and the phrase are one answer rather than two calls, so a race
 * between them is not representable: a caller cannot be told the slot is taken
 * and then find nothing to name.
 */
function gpuSlotTakenAt(server: string): string | null {
  return gpuSlotHolder(engineLaneId(server), currentSlotSets());
}

/** Charge host and direct-engine aliases to the same verified engine's lane. */
function engineLaneId(server: string): string {
  if (crucibleHost === null) return server;
  const cloudServer = serverOfCloudLane(server);
  const named = cloudServer === null ? server : cloudServer;
  const occupied = jobs.flatMap((job) => job.steps
    .filter((step) => step.status === 'running')
    .map((step) => slotSetForStep(job, step))
    .filter((id): id is string => id !== null)
    .map((id) => serverOfCloudLane(id) ?? id));
  const lanes = engineLanes(crucibleHost.routing().ranked, undefined, occupied);
  const owner = lanes.owner.get(named);
  if (owner === undefined) return server;
  return cloudServer === null ? owner : cloudLaneOf(owner);
}

function gpuAdmission(): { ok: true } | { ok: false; reason: string } {
  const lock = gpuLockProbe();
  if (lock) {
    return {
      ok: false,
      reason: `Waiting for the GPU: another job outside BookForge is using it — ${lock}. `
        + 'This run starts as soon as that lock is gone.',
    };
  }
  const holder = gpuHolderProbe();
  if (holder) {
    return {
      ok: false,
      reason: `Waiting for the GPU: ${holder} is using it. This run starts as soon as it lets go.`,
    };
  }
  return { ok: true };
}

// ────────────────────────────────────────────────────────────────────────────
// RESERVING THE LEASE — the last thing admission does before the slot is taken
// ────────────────────────────────────────────────────────────────────────────
//
// Owen, 2026-09-19: *"It reserves the lease, THEN it takes the slot and starts
// real work."* The order below is the whole of the ruling and nothing in it may
// be swapped:
//
//   the server is free (polled)  →  the LOCAL gates  →  the lease  →  the slot
//
// The local gates — the venue's own slot, and for this app's OWN GPU work the
// external training lock and the GPU arbiter — are asked BEFORE the reserve so
// that a lease is never taken for a row something here was going to stop
// anyway; a reserved lease held while a training chain finishes is somebody
// else's card taken for nothing.
//
// A reserve is a round trip, and `pump()` is synchronous by contract. So the
// step STAYS `queued` with a sentence saying what is happening, the reserve
// runs on its own, and the answer arrives back through `pump()` — exactly the
// shape `askReach` already uses for the reachability probe.

/**
 * The steps whose lease is being reserved right now, by step id.
 *
 * TWO JOBS IT DOES. It is the in-flight guard — one reserve per step, never two
 * — and it is what makes the venue's slot look TAKEN to the rest of the pass:
 * the step is not running, so `gpuSlotHolder` cannot see it, and without this a
 * second queued row bound for the same machine would sail through the slot gate
 * in the same tick and reserve against the lease we are already taking. A
 * server holds ONE lease, so the second would be refused `409 leased` — by us,
 * naming us.
 */
const reservingSteps = new Map<string, { jobId: string; server: string }>();

/**
 * ONE STEP, HELD OFF FOR ONE ADMISSION TICK after its reserve was refused for a
 * REASON rather than by a holder.
 *
 * `busyHolds` is the cool-off for a held card, and it is keyed by SERVER because
 * every book waiting on that machine is waiting on the same job. A refusal that
 * names a misconfiguration — a capability class never probed, a model that is
 * not resident — is not about the machine being occupied and must not park
 * every other row bound for it. It is about THIS act on THAT machine, and the
 * step is the thing that carries both.
 *
 * Without it the pump re-reserves the instant the refusal lands, the refusal
 * lands again, and the queue spins in a tight loop against a server it cannot
 * use — measured while building this, 2026-09-19.
 */
const reserveHolds = new Map<string, number>();

/**
 * HOW MANY TIMES IN A ROW ONE STEP'S RESERVE HAS BEEN REFUSED FOR THE SAME
 * REASON — the ceiling under {@link reserveHolds} (bug hunt 2026-09-20, Q6;
 * Owen's ruling 2, the same night).
 *
 * ── The park that could not end ─────────────────────────────────────────────
 *
 * A non-busy reserve refusal is HELD, not failed, and that is right: the act
 * never ran, nothing of the book is lost, and the refusal names the thing to
 * repair. But a book whose render is `done` on a machine HOLDS that machine's
 * card (`gpuHoldOf`, ruling 9) from its first travelling GPU step to its last,
 * and a `queued` next act keeps the hold standing. So a mid-chain reserve
 * refused for `model_not_resident` — or for a class nobody ever probed — parked
 * for ever WHILE HOLDING THE CARD: the row re-reserved every 15 s, the
 * server's only slot stayed charged, every other book bound for it read
 * *"holding the card for <title>"* with no clock, and nobody was told to
 * intervene. A failed step would have given the card back; this park
 * deliberately does not fail.
 *
 * So there is a ceiling, and it is a COUNT rather than a clock because the
 * thing being counted is evidence: the same machine answering the same
 * sentence four times running is a misconfiguration somebody can repair, which
 * is exactly what ruling 3 says a step may fail on. A DIFFERENT sentence
 * restarts the count — the server is telling us something new, and the row is
 * owed the same patience it had at the start.
 *
 * Separate from `reserveHolds` because that map is deleted on every fresh
 * answer ("a fresh answer supersedes any cool-off") and the count has to
 * survive exactly those. Cleared where a park is cleared: a launch, a removal,
 * a cancel, and a reserve that finally succeeded.
 */
const reserveRefusals = new Map<string, { reason: string; times: number }>();

/**
 * FOUR CONSECUTIVE IDENTICAL REFUSALS — about a minute at the 15 s admission
 * tick. Owen's ruling 2 (2026-09-20): *"a mid-chain reserve refused for a
 * non-holder reason fails after 4 consecutive identical refusals (~1 min)"*.
 * Change the number here and the keeper reads it from this constant, never
 * from a literal of its own.
 */
export const RESERVE_REFUSAL_CEILING = 4;

/**
 * EVERY PER-STEP PARK THIS SCHEDULER KEEPS, FORGOTTEN IN ONE PLACE.
 *
 * Four maps are keyed by step id — the own-tail park, the transport cool-off,
 * the reserve cool-off and its refusal count — and each was cleared on its own
 * one path (`heldTailParks` in `launch`, `reserveHolds` in `settleReserve`).
 * `remove`, `removeStep` and `cancel` cleared NONE of them, so a step deleted
 * while parked left an entry keyed by an id nothing would look at again, for
 * the life of the process (bug hunt 2026-09-20, "Smaller, confirmed (Q)").
 * A leak rather than a bug — until a count decides whether a row fails, at
 * which point a stale entry is a wrong answer.
 *
 * One door, so a fifth map cannot be added and forgotten by four callers.
 */
function forgetStepParks(stepId: string): void {
  heldTailParks.delete(stepId);
  transientParks.delete(stepId);
  reserveHolds.delete(stepId);
  reserveRefusals.delete(stepId);
}

/**
 * What {@link reserveBeforeLaunch} told the pump to do.
 *
 * `waiting` and `recheck` both leave the row in the queue and differ in WHO
 * wakes it: a reserve in flight pumps when it answers, and a cool-off needs the
 * admission tick, which is what `admissionBlocked` arms.
 */
type ReserveVerdict = 'go' | 'waiting' | 'recheck';

/** Is another step already reserving this machine's card? */
function reservingElsewhereAt(server: string, exceptStepId: string): boolean {
  for (const [stepId, entry] of reservingSteps) {
    if (stepId !== exceptStepId && entry.server === server) return true;
  }
  return false;
}

/**
 * Say what admission is DOING — not why it refused.
 *
 * Deliberately not `holdStep`: `admissionHold` means *the scheduler will not
 * start this step*, and a reserve in flight is the opposite of that. A surface
 * reading the hold field would draw a blocked row over a row that is starting.
 */
function sayOnStep(step: QueueStep, message: string): void {
  clearAdmissionHold(step);
  if (step.progress.message === message) return;
  step.progress = { ...step.progress, message };
  touchProgress();
}

/**
 * WHICH CRUCIBLE ACT THIS STEP'S LEASE WOULD BE FOR, or null when there is
 * none to reserve.
 *
 * Both halves are the module's own answers and neither is guessed here:
 * `leasesModel` says this step's work holds a lease at all (a translation
 * against Claude does not), and `crucibleClass` names the capability class the
 * lease is taken under. A step that leases but cannot name its class — none
 * today — reserves nothing and takes its own lease when it runs, which is the
 * behaviour that came before this existed.
 */
function leaseActOf(step: QueueStep): string | null {
  const mod = modules.get(step.type);
  const config = step.config ?? {};
  if (mod?.leasesModel?.(config) !== true) return null;
  return mod.crucibleClass?.(config) ?? null;
}

/**
 * Take this run's lease before it takes the card. `go` = launch now.
 *
 * Anything else leaves the row IN THE QUEUE: a reserve is in flight, or one has
 * come back refused and the row is parked on its sentence. Nothing is assigned
 * in either case — `waitForResolved` is written only after the lease is held,
 * because that is the moment the card is actually taken
 * (docs/PENDING-QUEUE-AND-GPU-DIAL.md, "Mutability").
 */
function reserveBeforeLaunch(job: QueueJob, step: QueueStep, server: string): ReserveVerdict {
  const host = crucibleLeaseHost;
  if (host === null || host.reserveRow === undefined) return 'go';
  if (step.travels !== true) return 'go';
  const act = leaseActOf(step);
  if (act === null) return 'go';
  /*
   * THE RUN ALREADY HOLDS ONE. `leaseWantedAfter` kept it across the step that
   * just finished precisely because this act wants the same model, so asking
   * for it again would be this app taking a second lease against itself.
   */
  if (host.leaseHeld(job.id) !== null) return 'go';
  /*
   * THE MODEL THE STEP WAS TOLD (Owen, 2026-10-25). A cloud model holds no card,
   * so there is nothing to reserve; a local one is what the session must open
   * with resident — reserving the act's AUTOMATIC model instead would load one
   * model and then run the step against another that is not on the card.
   */
  const chosen = modules.get(step.type)?.chosenModel?.(step.config ?? {}) ?? null;
  if (chosen !== null && isUpstreamModelId(chosen)) return 'go';
  if (reservingSteps.has(step.id)) return 'waiting';
  const until = reserveHolds.get(step.id);
  if (until !== undefined) {
    if (until > Date.now()) return 'recheck';
    reserveHolds.delete(step.id);
  }

  reservingSteps.set(step.id, { jobId: job.id, server });
  sayOnStep(step, `Reserving ${server} for this book's ${act}…`);
  void host.reserveRow(job.id, { server, act, ...(chosen === null ? {} : { model: chosen }) }, (line) => {
    // The step is still `queued` and still this reserve's: say where it stands.
    if (reservingSteps.has(step.id)) sayOnStep(step, `${line} for this book's ${act}`);
  })
    .then(() => { settleReserve(job.id, step.id, server, { ok: true }); })
    .catch((err: unknown) => { settleReserve(job.id, step.id, server, { ok: false, err }); });
  return 'waiting';
}

/**
 * The reserve has answered. Launch, park, or give the card straight back.
 *
 * Every way out of here either LAUNCHES the step or releases the lease. A
 * reserved lease with nothing about to use it is the unbounded hold on a 9–27
 * GB model that `closeCrucibleRowLease` exists to prevent, and the heartbeat
 * means the ttl will never reclaim it.
 */
function settleReserve(
  jobId: string,
  stepId: string,
  server: string,
  /*
   * THE OUTCOME IS A SHAPE, not a nullable error. A promise may reject with
   * `undefined` — nothing forbids it — and a `null` sentinel would read that as
   * a SUCCESS, launching a step whose lease was never granted.
   */
  outcome: { ok: true } | { ok: false; err: unknown },
): void {
  reservingSteps.delete(stepId);
  // A fresh answer supersedes any cool-off this step was carrying, and a step
  // that has since been removed leaves nothing behind in the map.
  reserveHolds.delete(stepId);
  const found = findStep(stepId);
  const give = (): void => {
    if (crucibleLeaseHost !== null) void crucibleLeaseHost.closeRow(jobId);
  };

  if (!outcome.ok) {
    if (found === null || found.job.id !== jobId) { give(); pump(); return; }
    const { step } = found;
    /*
     * AN OPERATOR TOOK THIS ROW'S SESSION OUT OF THE SERVER'S LINE (Crucible
     * 1.0.76: a waiting session is a line item like a job). Owen, Sep 30 2026:
     * the run is removed from BookForge too, with a notice — the same arm
     * `settleStep` takes for a removed job. Weather (`expired`,
     * `server_restart`) arrives as a `busyLine` below and parks instead.
     */
    const removedLine = removedLineOf(outcome.err);
    if (removedLine !== undefined) {
      getMainLogger().info(`[QUEUE] ${found.job.title} — ${step.label}: ${removedLine} — removing the run`);
      announceServerRemoval({ jobId, title: found.job.title, stepLabel: step.label, line: removedLine });
      void remove(jobId).catch((err) => {
        console.error(`[QUEUE-ENGINE] ${found.job.title} could not be removed after the server removed it:`, err);
      });
      return;
    }
    const busyLine = busyLineOf(outcome.err);
    if (busyLine !== undefined) {
      /*
       * OUR OWN PREVIOUS ACT IS STILL CLOSING — not a busy server (Owen,
       * 2026-09-20). A run that holds this card asked for the next act on it
       * and was refused by the teardown of the act before: nothing about the
       * machine is wrong, no other book may be held off it, and the wait is
       * seconds. So the row parks on its own sentence with the SHORT cool-off
       * and keeps everything — its venue, its hold, its place.
       */
      if (onItsCard(found.job)) {
        parkOnOwnTail(step, server, busyLine);
        pump();
        return;
      }
      /*
       * `409 leased` / `409 server_busy` ON THE RESERVE — the same wait a
       * submit's 409 is, learnt one round trip earlier and without a prep
       * behind it. The row keeps its place, the door is remembered as shut for
       * one admission tick, and NOTHING is assigned: an `any` row is free to
       * take the next enabled server on the very next pass, which is the whole
       * of A1's fix arriving before the submit rather than after it.
       *
       * Keyed by the machine that ACTUALLY refused (`holdServerBusyAt`) rather
       * than by the row's answer, because an `any` row has no answer to derive
       * it from and every other book bound for that card is waiting on the same
       * holder.
       */
      holdServerBusyAt(server, busyLine);
      // A holder's 409 breaks the non-busy streak: the ceiling below counts
      // CONSECUTIVE refusals for the same reason, and this is a different
      // answer from the same machine.
      reserveRefusals.delete(step.id);
      holdStep(step, holdBusy(server, busyLine));
    } else {
      // Not a wait: something about this machine or this act is wrong, and the
      // refusal already names it and carries its own repair. Held rather than
      // failed — the act has not run, nothing of the book is lost, and the
      // operator fixes the named thing and the row goes on. The cool-off is
      // per STEP: this is not a busy card, so no other row is held off it.
      const reason = (outcome.err as Error)?.message || String(outcome.err);
      const seen = reserveRefusals.get(step.id);
      const times = seen !== undefined && seen.reason === reason ? seen.times + 1 : 1;
      /*
       * ── AND THE CEILING, BECAUSE THE PARK HOLDS THE CARD ────────────────
       *
       * See {@link reserveRefusals}. A book that is partway through holds its
       * server's slot until its last GPU act settles (ruling 9), so a
       * mid-chain refusal that parks for ever parks the MACHINE for ever with
       * it. Four identical answers is a misconfiguration somebody can repair,
       * which is the one thing ruling 3 says a step may fail on — and failing
       * is what gives the card back, because `gpuHoldOf` asks the NEXT act and
       * a failed one is not one.
       *
       * The last reason IS the error, verbatim: the row's whole value to
       * whoever comes to repair it is the server's own sentence, and a summary
       * composed here would be this file guessing at a refusal it has never
       * read.
       */
      if (times >= RESERVE_REFUSAL_CEILING) {
        forgetStepParks(step.id);
        step.status = 'failed';
        step.error = reason;
        step.finishedAt = new Date().toISOString();
        step.progress = { ...step.progress, message: reason };
        console.error(
          `[QUEUE-ENGINE] ${step.label} (${step.id}) was refused by ${server} ${times} times in `
          + `a row: ${reason}`);
        logFailure(found.job, step, reason);
        cascadeCancel(found.job, step.id,
          `Skipped: ${step.label} failed. Fix it and run the job again.`);
        changed();
        pump();
        return;
      }
      reserveRefusals.set(step.id, { reason, times });
      reserveHolds.set(step.id, Date.now() + admissionRecheckMs);
      holdStep(step, `Waiting for ${server}: ${reason}`);
    }
    pump();
    return;
  }

  /*
   * THE LEASE IS HELD. Every reason not to use it now is a reason to give it
   * straight back, because nothing else will: the step is gone, it is no longer
   * the step that was queued, or the queue stopped claiming work while the
   * reserve was in the air (Owen: *"if the queue isn't active then it just sits
   * in the active queue doing nothing"*).
   */
  if (found === null || found.job.id !== jobId || found.step.status !== 'queued') {
    give();
    pump();
    return;
  }
  if (!running) {
    give();
    holdStep(found.step, `Waiting for ${server}: the queue is paused. It starts on Resume.`);
    pump();
    return;
  }
  reserveRefusals.delete(found.step.id);
  assignRunVenue(found.job, found.step, server);
  clearAdmissionHold(found.step);
  void launch(found.job, found.step);
}

// ────────────────────────────────────────────────────────────────────────────
// The scheduler
// ────────────────────────────────────────────────────────────────────────────

function parentOf(step: QueueStep): QueueStep | null {
  if (step.parentStepId === SOURCE_PARENT) return null;
  for (const job of jobs) {
    const parent = job.steps.find((s) => s.id === step.parentStepId);
    if (parent) return parent;
  }
  return null;
}

/**
 * Retire a recorded GPU hold. A no-op when there is none, so it is safe to call
 * on every pass of the pump; it touches progress only when something changed,
 * because a snapshot pushed on every tick is a snapshot nobody can diff.
 */
/**
 * Say on the row why it is not starting. Written to BOTH fields — `message`
 * because every existing readout shows it, and `admissionHold` because a
 * surface has to be able to ask "is this row being held off the card?" without
 * guessing at prose. A no-op when the sentence has not changed, so a snapshot
 * is not pushed on every tick.
 */
function holdStep(step: QueueStep, reason: string): void {
  if (step.progress.admissionHold === reason) return;
  step.progress = { ...step.progress, message: reason, admissionHold: reason };
  touchProgress();
}

function clearAdmissionHold(step: QueueStep): void {
  if (step.progress.admissionHold === undefined) return;
  const { admissionHold: _retired, ...rest } = step.progress;
  step.progress = rest;
  touchProgress();
}

/**
 * What BookForge has in flight, per slot set. Counted off the jobs — never
 * polled, never a model of a server's capacity (see `slot-sets.ts`).
 */
function currentOccupancy(): Map<string, SetOccupancy> {
  return slotSetOccupancy({ jobs });
}

/**
 * How many steps of one resource are running in one set.
 *
 * `wait` belongs to no machine, so its cap is counted across the whole queue —
 * a waiting step is on no bench at all (`StepResource`).
 */
function slotsInUse(setId: string, resource: StepResource): number {
  if (resource === 'wait') {
    let n = 0;
    for (const live of runningSteps.values()) if (live.resource === 'wait') n += 1;
    return n;
  }
  const entry = currentOccupancy().get(setId);
  if (entry === undefined) return 0;
  return resource === 'gpu' ? entry.gpu : entry.cpu;
}

/**
 * WHAT HOLDS A SET'S ONE GPU SLOT, as a phrase, or null when there is room.
 *
 * The count and the phrase are one answer rather than two calls, so a race
 * between them is not representable: a caller cannot be told the slot is taken
 * and then find nothing to name.
 */
function gpuSlotHolder(
  setId: string,
  sets: readonly SlotSet[],
  /*
   * THE RUN ASKING, when one is — so a book is never told it is waiting for a
   * card it is holding itself (Owen, 2026-09-20 — `gpuHoldOf`). Its own hold is
   * subtracted and nothing else is: another book's work on that set still
   * counts, and this run's own RUNNING step still counts, because a run may not
   * have two GPU steps on one card at once.
   */
  forJob?: QueueJob,
): string | null {
  const own = forJob !== undefined && gpuHoldCharges(forJob, setId) ? 1 : 0;
  const inUse = slotsInUse(setId, 'gpu') - own;
  // Nothing of ours there: free, and there would be nothing to name anyway.
  if (inUse <= 0) return null;
  if (inUse < slotsOf(sets, setId, 'gpu')) return null;
  // Non-null by construction: `occupantPhrase` reads the same running steps
  // `inUse` counted, so a positive count always has an occupant to name.
  return occupantPhrase(setId, 'gpu');
}

/**
 * WHY A RUN BOUND TO A SERVER MAY NOT BEGIN YET, as the sentence its row wears,
 * or null when it may.
 *
 * Two reasons, in order. An EARLIER book in the queue bound to the same server
 * that is ready to begin goes first — the queue's order is the operator's order
 * (Owen: *"order should be respected"*). And, when the book begins with LOCAL
 * work, the card must have room: every slot of that set already charged to
 * other books' work or holds means this book would begin and then hold a card
 * it cannot have. A book whose first step is itself the card's work is asked
 * that by the GPU admission below, which also knows a switched-off machine and
 * a class routed to the cloud; answering first here would put the wrong
 * sentence on it. A run that will take any machine, or has no card work left
 * the queue will start, is not asked.
 */
function boundRunMayNotBegin(job: QueueJob, step: QueueStep, sets: readonly SlotSet[]): string | null {
  const server = boundServerOf(job);
  if (server === null || server === RETIRED_LOCAL_NARRATOR_VENUE) return null;
  if (!runWantsItsCard(job)) return null;
  for (const other of jobs) {
    if (other === job) break;
    if (isPending(other) || boundServerOf(other) !== server || runHasStarted(other)) continue;
    if (!runWantsItsCard(other)) continue;
    if (!other.steps.some((step) => step.status === 'queued')) continue;
    return `Waiting: ${other.title} is ahead of it on ${server}.`;
  }
  if (step.resource === 'gpu') return null;
  const holder = gpuSlotHolder(server, sets, job);
  if (holder !== null) return `Waiting for the card on ${server}: ${holder}.`;
  return null;
}

/**
 * THE MOMENT A BOOK IS TAKEN BY A GPU — the one place `waitForResolved` is
 * written, and the boundary every routing edit is measured against.
 *
 * Owen, 2026-09-15: *"all the way up to the moment it's taken by a gpu. the
 * moment it's taken, it's immutable."* This is that moment: it is called on the
 * line before `launch`, on every path that reaches it, and nowhere else.
 *
 * §4.3 is unchanged and enforced here rather than merely described: the field is
 * written ONCE and a second call over an already-assigned run is a no-op, so a
 * later step of the same run cannot move the book even if the record or the
 * operator has changed underneath it. A resume after a restart reads the same
 * value off disk and goes back to the same machine.
 *
 * `server` is the SERVER, never a cloud lane: the lane is where one STEP was
 * charged (`step.venue`), and the run was placed on the engine. They are two
 * scopes of one record and the callers keep them apart.
 *
 * Non-travelling steps assign nothing. Their venue is this machine's in-app
 * aligner, which is not a Crucible server and would be read as one by every door
 * that takes `waitForResolved` for a server's name.
 */
function assignRunVenue(job: QueueJob, step: QueueStep, server: string): void {
  if (step.travels !== true) return;
  if (job.waitForResolved !== undefined) return;
  job.waitForResolved = server;
}

/**
 * What is running in a set, as a phrase a sentence can carry — "narrating
 * Mistborn". Null when nothing is.
 *
 * Lower case and gerund-first because every caller puts it mid-sentence:
 * *"BookForge is already narrating Mistborn there."*
 */
function occupantPhrase(setId: string, resource: StepResource): string | null {
  for (const job of jobs) {
    for (const step of job.steps) {
      if (step.status !== 'running' || step.resource !== resource) continue;
      if (slotSetForStep(job, step) !== setId) continue;
      return `${JOB_GERUND[step.type].toLowerCase()} ${job.title}`;
    }
  }
  /*
   * A CARD HELD BETWEEN TWO GPU STEPS IS STILL HELD, and the book waiting for
   * it must be told which book has it and that the wait is a short one (Owen,
   * 2026-09-20 — `gpuHoldOf`). Asked AFTER the running steps because a hold
   * only ever exists in the gaps, and said with {@link gpuHoldWords}, the same
   * composer the bench draws with, so a second book reads one sentence about
   * one fact.
   */
  if (resource === 'gpu') {
    for (const job of jobs) {
      if (!gpuHoldCharges(job, setId)) continue;
      const held = gpuHoldWords(job);
      if (held !== null) return held;
    }
  }
  return null;
}

/**
 * Claim what can be claimed, in queue order, filling every free slot.
 *
 * Idempotent and cheap: it is called after every state change, and a pass that
 * can start nothing does nothing.
 */
/**
 * Listeners run when the pump has FINISHED DECIDING what to launch.
 *
 * ── Why a hook here and not on `onQueueChanged` ─────────────────────────────
 *
 * Because "nothing of yours is running" is only true after the scheduler has had
 * its turn. `changed()` fires the instant a step settles — BEFORE the pump has
 * looked at what is queued behind it — so a listener reading state there sees a
 * transient trough between one step ending and the next starting.
 *
 * That trough is not cosmetic for the Foundry seam. Foundry tears its vLLM
 * reading server down on our idle signal, and its default `keepServerWarmMinutes`
 * is 0 — an immediate `stopServer`, no timer. Two reads batched (the ordinary way
 * anybody works through a shelf) would have gone: A settles, changed() fires,
 * nothing is running yet because B is still queued, we say idle, the server
 * stops, the pump then launches B, and B pays a full model reload. N reads, N
 * model starts, minutes each. Foundry's agent caught it in review of the first
 * cut and it was their own rule that produced it (channel, 2026-08-19).
 *
 * Asked after the decision, the same predicate is right in every case: the pump
 * launched a Foundry step (no idle), launched something else while one waits
 * (idle — free the VRAM, pay one reload later), or launched nothing (idle).
 */
const afterPumpListeners = new Set<() => void>();

export function onAfterPump(listener: () => void): () => void {
  afterPumpListeners.add(listener);
  return () => { afterPumpListeners.delete(listener); };
}

export function pump(): void {
  if (!running) return;
  let admissionBlocked = false;
  /*
   * A row parked on its OWN book's tail, which nothing else will re-trigger:
   * the act it is waiting on has already settled, so no step will land and pump
   * again. It gets its own short timer — see `heldJobRecheckMs`.
   */
  let heldTailParked = false;
  /*
   * THE SLOT SETS, read ONCE for the whole pass. A pass that re-read them
   * between two rows could allocate against two different capacity models in
   * one pump — the server list is a fact about this instant, not about each
   * row in turn.
   */
  const sets = currentSlotSets();
  /** Whether {@link followMove} carried out a move this pass, so it is published. */
  let moved = false;

  // A `waiting` step whose parent has landed becomes runnable. Done here rather
  // than at completion so there is ONE place that decides what is runnable.
  for (const job of jobs) {
    for (const step of job.steps) {
      if (step.status !== 'waiting') continue;
      const parent = parentOf(step);
      if (parent && parent.status === 'done') step.status = 'queued';
    }
  }

  for (const job of jobs) {
    /*
     * A STAGED RUN IS SKIPPED WHOLE, and this is where "nothing about a pending
     * item is committed" is actually enforced. No venue is decided for it, no
     * slot is counted against it and no admission sentence is written on it, so
     * re-pointing the book, or switching a machine off, costs exactly nothing
     * right up to the press that sends it. Its steps are `held` as well — belt
     * and braces, because either one alone would be a rule somebody could
     * delete without a test noticing.
     */
    if (isPending(job)) continue;
    // A move the operator made while a step was running lands once it has.
    if (followMove(job)) moved = true;
    for (const step of job.steps) {
      if (step.status !== 'queued') continue;
      const parent = parentOf(step);
      if (parent && parent.status !== 'done') { step.status = 'waiting'; continue; }

      /*
       * A STEP THAT MET A TRANSPORT FAILURE, re-asked on the admission tick —
       * see `transientParks`. Asked here rather than in the GPU branch below
       * because a reset socket is not a fact about a card: a CPU step talking
       * to a hosted engine can meet one too, and its sentence is on the row
       * either way.
       */
      const transientUntil = transientParks.get(step.id);
      if (transientUntil !== undefined) {
        if (transientUntil > Date.now()) { admissionBlocked = true; continue; }
        transientParks.delete(step.id);
      }

      /*
       * A BOOK BOUND TO A SERVER BEGINS ONLY WHEN THAT CARD HAS ROOM FOR IT,
       * AND IN ITS TURN (Owen, 2026-09-25). Its FIRST step may be local — a
       * narration opens with `prepare` on this machine's CPU — and from the
       * moment it starts, the run holds the card (`gpuHoldOf`). So the question
       * "may this book have that card" is asked here, before the first step of
       * any resource, rather than at the render: *"if it goes to the local cpu
       * for prep, it sohuld still hold the slot lease"* and *"order should be
       * respected"*. Asked only before the run starts; after that its hold is
       * the answer.
       */
      if (!runHasStarted(job)) {
        const notYet = boundRunMayNotBegin(job, step, sets);
        if (notYet !== null) { holdStep(step, notYet); continue; }
      }

      if (step.resource !== 'gpu') {
        /*
         * NON-GPU WORK NEEDS NO MACHINE DECIDED, so its set is known up front:
         * a `cpu` step is work BookForge does itself and a `wait` step is on no
         * bench at all (`shared/queue/slot-sets.ts`).
         */
        const setId = slotSetForStep(job, step);
        const cap = setId === null ? WAIT_STEP_CAP : slotsOf(sets, setId, step.resource);
        if (slotsInUse(setId ?? LOCAL_WORK_SET, step.resource) >= cap) {
          // The pool being full IS this row's reason, and it outranks whatever
          // admission last said — a hold recorded before our own work took the
          // card would otherwise sit on the row naming an external lock that may
          // be long gone. Admission is not even asked below in this case, so this
          // is the only place that stale answer can be retired.
          clearAdmissionHold(step);
          continue;
        }
      } else {
        /*
         * TWO ADMISSIONS, AND THEY ARE ABOUT DIFFERENT MACHINES.
         *
         * The Crucible one is asked FIRST because its answer says whose card
         * this step wants — and since §2.4's slot sets are per machine, which
         * slot the step would occupy is not even a question until the venue is
         * known. The lock file and the arbiter describe THIS machine's card, so
         * they are asked only when the work is coming here: a book bound for the
         * Mac must not wait on a training chain that is holding the 3090 Ti
         * (crucible `docs/PHASE7-LANES.md` §2.5 — "a step running on a remote
         * machine does not hold the LOCAL card's slot").
         *
         * The SET is where the slot question is answered, and `decideWaitFor`
         * answers it for a server (it owns the sentence that names what
         * BookForge already has there). The one thing it cannot answer is the
         * in-app aligner's own slot, handled below.
         */
        /*
         * ── THIS BOOK IS ALREADY ON A CARD ──────────────────────────────────
         *
         * Owen, 2026-09-20: *"i want books to be atomic actions … they
         * shouldnt lose their GPU slot because theyre doing a quick step."*
         * `gpuHoldOf` is that hold, derived from the run's own steps, and it
         * changes TWO answers below — the busy poll (here) and the venue's slot
         * (further down). Everything else about admission is unchanged: a
         * server that was switched off or has stopped answering still parks the
         * row with its own sentence, because those are facts about the machine
         * rather than about this book's tail.
         */
        const cardHeld = step.travels === true && onItsCard(job);
        /*
         * A STEP PARKED ON ITS OWN BOOK'S TAIL, re-asked on the short cadence.
         * See `heldTailParks`: the previous act of THIS run was still closing
         * on the server, which is seconds away, not the 15 s a stranger's 409
         * is held off for.
         */
        const parkedUntil = heldTailParks.get(step.id);
        if (parkedUntil !== undefined) {
          if (parkedUntil > Date.now()) { heldTailParked = true; continue; }
          heldTailParks.delete(step.id);
        }
        /*
         * THE CLASS THIS STEP NEEDS, computed ONCE and used twice: the
         * capability filter in `crucibleAdmission` (route around a server that
         * cannot serve it) and the cloud-route check below (does this engine
         * run it locally or forward it). `step.crucibleClass` is the module's
         * answer, derived on build and re-derived on load, so both readers
         * agree. Only a travelling step has a venue to filter, so a local step
         * carries `undefined` here.
         */
        const stepClass = step.travels === true
          ? (step.crucibleClass ?? undefined)
          : undefined;
        /*
         * THE VOICE THIS STEP RENDERS (BF-16). A config the module cannot read a voice from is a
         * misconfiguration of the row, and it fails here by name rather than being placed anywhere.
         */
        let needVoice: { voice: string; identity?: VoiceIdentity } | undefined;
        try {
          needVoice = step.travels === true ? modules.get(step.type)?.voiceNeeded?.(step.config ?? {}) : undefined;
        } catch (err) {
          // The queue idles on the error, so this pass admits nothing more.
          failBeforeLaunch(job, step, (err as Error)?.message || String(err));
          return;
        }
        const routed = step.travels === true
          ? crucibleAdmission(
            job, cardHeld, stepClass,
            modules.get(step.type)?.queuesOnServer?.(step.config ?? {}) === true,
            needVoice,
          )
          : { ok: true as const, venue: LONGFORM_ALIGN_SET };
        if (!routed.ok && routed.fail === true) {
          failBeforeLaunch(job, step, routed.reason);
          return;
        }
        if (!routed.ok) {
          admissionBlocked = true;
          if (step.progress.admissionHold !== routed.reason) {
            step.progress = {
              ...step.progress,
              message: routed.reason,
              admissionHold: routed.reason,
            };
            touchProgress();
          }
          continue;
        }

        /*
         * ── THE BOOK IS NOT ASSIGNED HERE ANY MORE ─────────────────────────
         *
         * `job.waitForResolved = routed.venue` used to be written on this line,
         * BEFORE every check below, so that a row waiting for a card was
         * "already pinned to the machine it will run on" and the bench could say
         * which card it was waiting for.
         *
         * Owen's ruling of 2026-09-15 (`docs/PENDING-QUEUE-AND-GPU-DIAL.md`,
         * "Mutability") moved the boundary: *"i should be able to switch either
         * the queue item or the queue itself to resolve that. all the way up to
         * the moment it's taken by a gpu."* A row that merely DECIDED which
         * machine to try has not been taken by one — it may be sitting behind a
         * full slot for an hour — and `setWaitFor` refuses every edit to a
         * resolved row, so the old ordering made a book immutable long before a
         * GPU had it. That is the ruling denied by an implementation detail.
         *
         * So the assignment is written at the one moment the ruling names: the
         * instant the step LAUNCHES, on the two lines below that reach `launch`.
         * §4.3 is untouched — once written it is never changed, a resume goes
         * back to the same machine, and later steps of the run follow it.
         *
         * WHAT THAT COSTS, AND WHAT PAYS IT: `slotSetForStep` answers `null` for
         * an unassigned travelling row, so the bench can no longer derive a
         * "waiting for the card on X" sentence for one. It does not have to —
         * the admission hold written a few lines down NAMES the machine and what
         * is on it (`holdOurSlotTaken`), which is Owen's second parked sentence
         * and strictly more than the bench could say.
         */

        /*
         * ── DOES THIS ENGINE RUN THIS CLASS, OR FORWARD IT? ─────────────────
         *
         * crucible `docs/PHASE15-HOST.md` §5.3. The engine the row was just
         * placed on may be configured to route this step's capability class to
         * an upstream — Anthropic, OpenAI, a remote Ollama — on the operator's
         * account. Such a run holds no card: it costs the engine a socket. So
         * it takes that engine's `[cloud]` lane rather than its GPU slot, which
         * is what stops a translation on somebody's API waiting behind a
         * nine-hour narration for a card it will never touch.
         *
         * THIS IS THE ONE MOMENT BOTH FACTS EXIST. The route belongs to the
         * SERVER, so it is unknowable when the step is enqueued and the server
         * has not been chosen; the class belongs to the step module. They meet
         * here, once, and the answer is written onto the step — venue and
         * resource together — for `slotSetForStep` to read.
         *
         * `unknown` is a WAIT and never a guess (`crucible/routes.ts`): the row
         * is held with a sentence until coordination has read that engine's
         * capability document, which is one connect away and never a poll.
         * Assuming `local` would park an upstream-routed class on a card
         * nothing runs on; assuming `upstream` would do the mirror.
         */
        // The SAME class the capability filter used above (`stepClass`), read
        // back as `null` for a step that names none — the shape this block has
        // always taken.
        const routableClass = stepClass ?? null;
        let venue = routed.venue;
        /*
         * ── THE JOB SAYS WHETHER IT IS FORWARDED, NOT THE SERVER (2026-10-25) ──
         *
         * This used to read the SERVER's route for the step's class, and a class
         * routed upstream took the `[cloud]` lane. Owen moved the choice onto the
         * job — *"put the option the user can pick in a dropdown on the modal
         * that configures the job"* — so the server has no route to read: a step
         * whose chosen model is `<upstream>/<model>` is forwarded, holds no card
         * and takes the lane; every other step is on the card.
         */
        if (routableClass !== null && routed.venue !== LONGFORM_ALIGN_SET) {
          const chosen = modules.get(step.type)?.chosenModel?.(step.config ?? {}) ?? null;
          if (chosen !== null && isUpstreamModelId(chosen)) {
            venue = cloudLaneOf(routed.venue);
            /*
             * The RESOURCE changes with the venue, and both are written here
             * for the same reason: the step was enqueued as `gpu` because that
             * is what an AI step is on the machine that runs it, and this run
             * is not going to run on a machine. `slotSetForStep` reads the
             * venue FIRST precisely so this pair lands in the cloud lane.
             */
            step.resource = 'cpu';
          }
        }

        // WHERE THIS STEP ITSELF WENT, written once — it is the slot set the
        // step occupies while it runs, and a run can hold two steps at two
        // venues while the migration is half done.
        venue = engineLaneId(venue);
        step.venue = venue;

        /*
         * ── A CLOUD LANE IS ADMITTED HERE AND NOWHERE BELOW ────────────────
         *
         * Every gate after this one is about a CARD: the engine's GPU slot,
         * this machine's single 3090 Ti held by two venues, the external
         * training lock and the arbiter. An upstream-routed act touches none
         * of them — the engine forwards the request and settles nothing
         * (crucible PHASE15 §3.4: "no lease, no lane, the settlement
         * untouched (nothing was on the card)") — so asking would make a
         * translation on somebody's API wait for a narration to finish, which
         * is precisely the thing the lane exists to stop. Falling through with
         * a `cpu` resource would ALSO have read `gpuSlotHolder` against the
         * SERVER rather than the lane, which is a second wrong answer to the
         * same question.
         *
         * What it does wait for is its own lane being full, checked exactly as
         * the non-travelling branch above checks a set: a full pool IS the
         * row's reason, and the bench derives the sentence from the venue just
         * written, so no hold is recorded here.
         *
         * NO LEASE IS RESERVED FOR ONE EITHER, and for the same sentence: an
         * upstream model is never resident, so there is nothing on a card to
         * hold and Crucible refuses a lease naming one (`lease_not_needed`,
         * PHASE15 §3.4). The reserve below is for work that takes a card.
         */
        if (isCloudLane(venue)) {
          if (slotsInUse(venue, step.resource) >= slotsOf(sets, venue, step.resource)) {
            clearAdmissionHold(step);
            continue;
          }
          clearAdmissionHold(step);
          assignRunVenue(job, step, routed.venue);
          void launch(job, step);
          continue;
        }

        /*
         * THE VENUE'S OWN SLOT, enforced in ONE place for every venue — a
         * server, or the legacy narrator spawn. The legacy set's one GPU slot
         * is what keeps the stopgap behaving exactly as it did under the old
         * global number; a server's is §2.4's per-machine capacity.
         *
         * The hold is RETIRED rather than replaced, exactly as the old
         * full-pool branch did: a full pool IS this row's reason and the bench
         * derives the sentence for it (`stillReason`'s `no-slot`, off the
         * `venue` just written). Writing one here would be a second sentence
         * for one fact, and the bench's outranks it, so it would sit on the row
         * unread. `admissionBlocked` is not set either: a slot frees when a
         * step settles, and settling pumps.
         */
        if (gpuSlotHolder(venue, sets, job) !== null) {
          clearAdmissionHold(step);
          continue;
        }

        /*
         * A RESERVE IN FLIGHT HOLDS THAT MACHINE'S CARD, though nothing is
         * running on it yet (2026-09-19).
         *
         * `gpuSlotHolder` counts RUNNING steps, and a step whose lease is being
         * reserved is still `queued` — so without this a second row bound for
         * the same server would pass the slot gate in the same tick and reserve
         * against the lease the first one is taking. A server holds ONE lease:
         * the second take is refused `409 leased`, by us, naming us.
         *
         * No sentence is written, for the full-pool branch's reason: the row is
         * behind work this app is already starting there, and the wait is a
         * tick long.
         */
        if (reservingElsewhereAt(routed.venue, step.id)) continue;

        /*
         * ── THIS APP'S OWN CARD, AND ONLY THIS APP'S OWN WORK ASKS ABOUT IT ──
         *
         * Owen, 2026-09-19: *"Crucible is configured to be system agnostic.
         * Doesn't matter if it's on this system or on a rented DigitalOcean GPU,
         * it should effectively be treated the same locally or otherwise. Like
         * Ollama — the user connects to it the same way whether local or
         * remote."* So EVERY Crucible venue takes the same road from here: the
         * venue's slot, the lease, the launch. A server that answers on
         * loopback is scheduled exactly like the Mac across the tailnet, and the
         * queue no longer has a notion of one being "here" at all.
         *
         * `external-gpu-job.lock` and the GPU arbiter are about the card THIS
         * PROCESS drives, so they are asked for the work this process runs
         * itself — a non-travelling GPU step, which is {@link LONGFORM_ALIGN_SET}
         * by construction two screens up — and for nothing else.
         *
         * THE ONE CONSEQUENCE, stated so nobody rediscovers it: a training
         * chain holding `external-gpu-job.lock` on this box no longer holds
         * back a Crucible render placed on a Crucible that is also on this box,
         * and (`parallel-tts-bridge.ts`, `acquireGpuForJob`) the resident Ollama
         * models are no longer evicted before one. Crucible owns its card's
         * memory — it has its own lease and its own accelerator probe, and that
         * is the truth about the card it is on, wherever that is.
         *
         * GONE WITH THE SAME RULING: the one-card interlock that used to stand
         * here (`thisMachinesCardHeldBy`), which stopped the in-app aligner and
         * a loopback Crucible starting together. Two venues over one card is
         * now Crucible's own business, the same as it is for two venues over the
         * Mac's card.
         */
        if (step.travels !== true) {
          const admission = gpuAdmission();
          if (!admission.ok) {
            // Said on the row, not swallowed. A queue that appears to be doing
            // nothing is indistinguishable from a broken one.
            //
            // Written to BOTH fields: `message` because every existing readout
            // shows it, and `admissionHold` because a surface has to be able to
            // ask "is this row being held off the card?" without guessing at
            // prose. See StepProgress.admissionHold.
            admissionBlocked = true;
            if (step.progress.admissionHold !== admission.reason) {
              step.progress = {
                ...step.progress,
                message: admission.reason,
                admissionHold: admission.reason,
              };
              touchProgress();
            }
            continue;
          }
        }

        /*
         * THE LEASE, AND THEN THE CARD. Anything but `go` leaves the row in the
         * queue — a reserve is in flight, or one came back refused and the row
         * is parked on its sentence. See `reserveBeforeLaunch`.
         *
         * ASKED BEFORE THE HOLD IS CLEARED, and the order is load-bearing: a
         * reserve refused for a REASON writes its sentence onto
         * `admissionHold`, and clearing first would wipe it on the very next
         * pass — leaving a row parked with nothing on it saying why, which is
         * the one thing every sentence in this file exists to prevent.
         *
         * AND AFTER the local gate above, never before it: a lease taken and
         * then held while a training chain finishes on this card is somebody
         * else's machine claimed for nothing.
         */
        const reserved = reserveBeforeLaunch(job, step, routed.venue);
        if (reserved !== 'go') {
          if (reserved === 'recheck') admissionBlocked = true;
          continue;
        }
        clearAdmissionHold(step);
        assignRunVenue(job, step, routed.venue);
      }
      void launch(job, step);
    }
  }

  // The lock file's deletion is invisible to this engine — see the constant.
  if (admissionBlocked) {
    if (!admissionRecheckTimer) {
      admissionRecheckTimer = setTimeout(() => {
        admissionRecheckTimer = null;
        pump();
      }, admissionRecheckMs);
      if (typeof admissionRecheckTimer.unref === 'function') admissionRecheckTimer.unref();
    }
  } else if (admissionRecheckTimer) {
    clearTimeout(admissionRecheckTimer);
    admissionRecheckTimer = null;
  }

  // The book's own tail: seconds, not the admission cadence. Armed only while
  // a row is actually parked on one, and disarmed the moment none is.
  if (heldTailParked) {
    if (!heldTailRecheckTimer) {
      heldTailRecheckTimer = setTimeout(() => {
        heldTailRecheckTimer = null;
        pump();
      }, heldJobRecheckMs);
      if (typeof heldTailRecheckTimer.unref === 'function') heldTailRecheckTimer.unref();
    }
  } else if (heldTailRecheckTimer) {
    clearTimeout(heldTailRecheckTimer);
    heldTailRecheckTimer = null;
  }

  // A move carried out on this pass is a change of record like any other.
  if (moved) changed();

  /*
   * The decision is made; anyone who needs to read "what is running now" may.
   * Each listener is isolated — one watcher's throw is not another's, and none of
   * them may unwind the scheduler. That last clause is not hypothetical: an
   * unguarded push inside Foundry's own pump was exactly this bug on their side
   * (foundry c999195), where a throw would leave a row marked running with
   * nothing running.
   */
  for (const listener of [...afterPumpListeners]) {
    try {
      listener();
    } catch (err) {
      console.error(`[queue] an after-pump listener threw: ${(err as Error).message}`);
    }
  }
}

/**
 * A step whose parent is not done cannot run; a step whose parent FAILED will
 * never run. Both are said out loud rather than left pending in a queue that
 * quietly steps over them.
 */
function resolveInput(step: QueueStep): ArtifactRef {
  if (step.parentStepId === SOURCE_PARENT) {
    if (!step.sourceRef) {
      throw new Error(`${step.label} reads nothing, so there is nothing to run it against.`);
    }
    return step.sourceRef;
  }
  const parent = parentOf(step);
  if (!parent) {
    throw new Error(
      `${step.label} reads a step that is no longer in this run, so its input cannot be found.`,
    );
  }
  if (parent.status !== 'done') {
    throw new Error(`${step.label} reads ${parent.label}, which has not finished.`);
  }
  if (!parent.output) {
    throw new Error(
      `${parent.label} finished without saying what it wrote, so ${step.label} has nothing `
      + 'to read.',
    );
  }
  return parent.output;
}

/**
 * RECHARGE THE STEP TO THE CPU POOL WHILE IT RUNS ON — the one writer of that
 * move.
 *
 * See {@link StepRunContext.releaseGpu} for the measurement this exists for. The
 * pair written here is the pair admission writes (`step.venue`, `step.resource`)
 * and for the same reason: the step has stopped being work on the machine that
 * rendered it, so charging that engine's pool for the copy that follows would
 * name a lane nothing of this row is on any more.
 *
 * ── IT DOES NOT FREE THE CARD FOR THE NEXT BOOK (Owen, 2026-09-20) ─────────
 *
 * It used to, and that was the whole of the defect: *Mistborn* handed the slot
 * back when its last chunk landed, went to the CPU for the session copy, and
 * then queued for the card it had just been on — behind its own render's
 * activity line. The ruling is that a book is atomic on the card, so the SLOT
 * is now charged to the RUN (`gpuHoldOf`, `shared/queue/slot-sets.ts`) until
 * the last of its GPU steps is terminal.
 *
 * What this still does, and why it stays: the accounting. The session copy is
 * CPU work, the bench must draw it as CPU work, and the `local-work` count is
 * what stops the pump starting a third CPU job on top of it. One fact about
 * where this STEP's work is happening; a different fact about what the BOOK is
 * holding.
 *
 * IT NEVER THROWS. Every call is bookkeeping about work that is already in
 * flight, and failing a nine-hour render over an accounting call would be the
 * worse of the two bugs. Every refusal is LOUD, and there is no silent arm: a
 * call that finds nothing to hand over says which step and what it found.
 */
function handOverGpuSlot(job: QueueJob, step: QueueStep, reason: string): void {
  if (step.status !== 'running') {
    console.error(
      `[queue] ${step.label} asked to give the GPU slot back while it is "${step.status}", `
      + 'which holds no slot. Nothing was changed.');
    return;
  }
  if (step.resource !== 'gpu') {
    // Idempotent on a second call, and named rather than swallowed: a module
    // that hands over twice is telling the truth twice, and a module that hands
    // over a step that never held the card is a bug worth reading in the log.
    console.error(
      `[queue] ${step.label} asked to give the GPU slot back, but it is charged to the `
      + `"${step.resource}" pool — it holds no GPU slot. Nothing was changed.`);
    return;
  }
  step.resource = 'cpu';
  step.venue = undefined;
  const live = runningSteps.get(step.id);
  if (live === undefined) {
    console.error(
      `[queue] ${step.label} is running but has no live entry, so the sampler will keep `
      + 'reading it as GPU work. The row itself has been recharged.');
  } else {
    live.resource = 'cpu';
  }
  console.log(
    `[queue] ${job.title} — ${step.label}: ${reason}. The rest of this step is charged to the `
    + 'CPU pool; the card stays held for this book until its last GPU step lands.');
  changed();
  pump();
}

async function launch(job: QueueJob, step: QueueStep): Promise<void> {
  const mod = moduleFor(step.type);
  // Whatever park this row was carrying is answered by it starting. Left
  // standing it would be a stale entry keyed by a step nothing will look at
  // again — and the reserve's refusal COUNT with it, because four consecutive
  // refusals is what fails the row and a launch is the thing that breaks the
  // run (bug hunt 2026-09-20, Q6).
  forgetStepParks(step.id);
  const abort = new AbortController();
  runningSteps.set(step.id, {
    jobId: job.id,
    stepId: step.id,
    type: step.type,
    abort,
    resource: step.resource,
    stopRequested: false,
  });

  step.status = 'running';
  step.startedAt = new Date().toISOString();
  step.finishedAt = undefined;
  step.error = undefined;
  // Everything the PREVIOUS run measured goes. A resume reuses the row, and a
  // rate anchor kept across the gap times this session's chunks against a window
  // that opened before the previous session ended — 1.3 chunks/min reported
  // against ~25 actual (thirdreich, 2026-08-16).
  step.metrics = {
    resumeCompletedSentences: step.metrics.resumeCompletedSentences,
    resumeMissingSentences: step.metrics.resumeMissingSentences,
  };
  step.progress = { percent: 0 };
  if (!job.startedAt) job.startedAt = new Date().toISOString();
  changed();

  let input: ArtifactRef;
  try {
    input = resolveInput(step);
  } catch (err) {
    settleStep(job, step, { ok: false, error: (err as Error).message });
    return;
  }

  const ctx: StepRunContext = {
    jobId: job.id,
    stepId: step.id,
    step,
    job,
    input,
    signal: abort.signal,
    report: (update) => applyReport(step, update),
    releaseGpu: (reason) => handOverGpuSlot(job, step, reason),
  };

  try {
    /*
     * EVERY STEP RUNS INSIDE ITS RUN'S CRUCIBLE LEASE SCOPE.
     *
     * The scope is what makes a row that cleans and then simplifies hold ONE
     * lease instead of two — without it the model is unloaded between the acts
     * and the second pays a full reload (`electron/crucible/lease.ts`, ONE
     * LEASE PER ROW). Around EVERY step, not only the leasing ones: a step that
     * never speaks to a Crucible simply never asks the scope for anything, and
     * a list of which types lease kept here would be a second owner of what
     * `leasesModel` already says.
     *
     * Named by the RUN, not by the step: the whole point is that the lease
     * outlives one step. `settleStep` is what closes it.
     */
    const output = crucibleLeaseHost === null
      ? await mod.run(ctx)
      : await crucibleLeaseHost.withRowScope(job.id, () => mod.run(ctx));
    settleStep(job, step, { ok: true, output });
  } catch (err) {
    /*
     * A REFUSAL THAT NAMES A HOLDER IS A WAIT, AND IT TRAVELS ON THE THROW.
     *
     * `busyLineOf` is the one rule (electron/queue-steps/runtime.ts): every
     * refusal this app mints for a held card carries the server's own sentence
     * under that name, so a module lets its typed refusal propagate — or mints
     * a `StepParked` from a bridge's result — and nothing here has to know
     * which class it was.
     */
    const busyLine = busyLineOf(err);
    /*
     * AND THE OTHER WAIT: a refusal the door marked TRANSPORT. Read here beside
     * its sibling, by the same duck-typed rule, so a module that lets a typed
     * refusal propagate gets both behaviours for free (Contract 1, bug hunt
     * 2026-09-20).
     */
    const transientLine = busyLine === undefined ? transientLineOf(err) : undefined;
    /*
     * AND THE THIRD NON-FAILURE: an operator took this step's job out of a
     * Crucible's line (`removed {operator}`, crucible docs/QUEUE.md). Read by
     * the same duck-typed rule; `settleStep` sends the row to Pending.
     */
    const removedLine = busyLine === undefined && transientLine === undefined
      ? removedLineOf(err) : undefined;
    settleStep(job, step, {
      ok: false,
      error: (err as Error)?.message || String(err),
      ...(busyLine === undefined ? {} : { busyLine }),
      ...(transientLine === undefined ? {} : { transientLine }),
      ...(removedLine === undefined ? {} : { removedLine }),
    });
  }
}

type StepOutcome =
  | { ok: true; output: ArtifactRef }
  | {
    ok: false;
    error: string;
    /**
     * THE HOLDER'S LINE, WHEN THE STEP DID NOT FAIL BUT WAS HELD OFF.
     *
     * Present exactly when the refusal that ended the step named who holds the
     * lane or the model (`409 server_busy` / `409 leased`, crucible
     * `docs/ARCHITECTURE.md` §3). `settleStep` reads it as the WAIT it is: the
     * step goes back to `queued` with that sentence on it instead of red.
     *
     * It arrives on the THROW — `launch` reads it with `busyLineOf` — so a
     * module hands the refusal it already has to the seam and remembers no side
     * call (bug hunt 2026-09-19, A5; Owen: *"most step modules fail a row…
     * let's fix that"*).
     */
    busyLine?: string;
    /**
     * THE SENTENCE A REFUSAL THAT WILL PASS ON ITS OWN CARRIES — Contract 1,
     * bug hunt 2026-09-20 (C1/Q3).
     *
     * Present when the door said its refusal was TRANSPORT (`transient: true`):
     * a reset socket, a host asleep, a 5xx from an engine reloading, a stream
     * that went quiet. `settleStep` parks on it exactly as it parks on a
     * `busyLine`, with ONE difference — nothing server-wide is written, because
     * a reset is not a holder and holding every other book off a machine that
     * is merely slow to answer this one would be the queue inventing a jam.
     *
     * Read second (`busyLineOf(err) ?? transientLineOf(err)`): a refusal that
     * names a holder is the more specific fact and the one whose cool-off the
     * other books share.
     */
    transientLine?: string;
    /**
     * AN OPERATOR REMOVED THIS STEP'S JOB FROM A CRUCIBLE'S LINE (`removed
     * {operator}`, crucible docs/QUEUE.md; `queue-steps/runtime.ts
     * removedLineOf`). Neither a failure nor a wait: `settleStep` puts the row
     * back in Pending with this sentence, and nothing resubmits it.
     */
    removedLine?: string;
  };

/**
 * IS THE RUN'S CRUCIBLE LEASE STILL WANTED once this step has ended?
 *
 * Yes exactly when a step that would use it — THE SAME CARD — is next in the
 * chain: a child of the one that just finished, not yet terminal, whose module
 * says its work is a run of chat completions (`StepModule.leasesModel`) AND
 * whose class on this row's machine is the one the open lease was taken under
 * ({@link nextActWouldUseHeldCard}). That is what makes "one lease per row"
 * mean *per consecutive run of acts against one model*.
 *
 * ── BOTH HALVES, AND WHY (Foundry, 2026-09-14) ─────────────────────────────
 *
 * `leasesModel` alone kept the lease across every pairing, and the acts of one
 * row do not share a model — clean runs on the 9B, simplify and translate on
 * the 27B. So clean → simplify carried the 9B's lease into the step that has
 * to put the 27B on the card, whose load Crucible refuses `leased`, naming
 * `bookforge`: this app, blocking itself, until the ttl lapsed. The archetypal
 * row this seam exists for was the one it broke.
 *
 * Comparing what the two acts would take is the whole fix. A step that will
 * not name its class releases — the behaviour before the row scope existed,
 * which is the safe direction.
 *
 * The second half was the step's own MODEL ID until 2026-09-19, by which time
 * phase 15 had already left every module answering `null` for it — so it
 * released every time and the half was decorative (bug hunt §H). It is the
 * CLASS on the row's server now, which is what both sides can state;
 * `nextActWouldUseHeldCard` carries the reasoning, and the SERVER is compared
 * there rather than assumed, because a row that was never placed has no
 * machine to compare.
 *
 * ONLY AFTER A SUCCESS. A step that failed, was stopped, or came back
 * `409 server_busy` has no next act — its children are cancelled with it, or it
 * is itself going back into the queue — and its children are still `waiting` at
 * the moment this is asked, so reading them would keep a card held for work
 * that will never arrive. That is decided by the caller, which knows the
 * outcome; this answers only the chain question.
 */
function leaseWantedAfter(job: QueueJob, step: QueueStep, held: HeldRowLease | null): boolean {
  if (held === null) return false;
  for (const child of job.steps) {
    if (child.parentStepId !== step.id) continue;
    if (TERMINAL_STEP_STATUSES.has(child.status)) continue;
    /*
     * A MODULE THAT LEASES AND WILL NOT NAME ITS CLASS ends the run of acts.
     * It is not treated as "probably the same": the whole defect above was a
     * lease kept for an act that wanted something else, and a module with no
     * answer is precisely the case nothing can rule that out for. That is
     * `leaseActOf` answering null inside the helper, which also asks
     * `leasesModel` — both halves, one owner.
     */
    if (nextActWouldUseHeldCard(job, child, held)) return true;
  }
  return false;
}

/**
 * EVERY FAILURE, BY NAME, IN A FILE THAT OUTLIVES THE PROCESS.
 *
 * `bookforge.log` was a STARTUP log: nothing in the queue's lifecycle wrote a
 * line to it, so a failed step's account existed only on `step.error` and in
 * whatever terminal happened to be open (bug hunt 2026-09-20, F7/P5). The
 * first was erased by the next Retry and the second dies with the window.
 *
 * Both identities are written — the run's title and the step's id — because
 * the two questions asked of this line afterwards are "what happened to this
 * book" and "what happened to this row", and neither can be derived from the
 * other once the queue has been cleared.
 *
 * It never throws: a logger that is not ready is not a reason to unwind a
 * settle that is disposing of a nine-hour run.
 */
function logFailure(job: QueueJob, step: QueueStep, reason: string): void {
  try {
    getMainLogger().error(`[QUEUE] ${job.title} — ${step.label} failed: ${reason}`, {
      jobId: job.id,
      stepId: step.id,
      type: step.type,
      venue: step.venue,
    });
  } catch { /* the log is an account, never a gate */ }
}

function settleStep(job: QueueJob, step: QueueStep, outcome: StepOutcome): void {
  const live = runningSteps.get(step.id);
  const stopped = live?.stopRequested === true;
  /*
   * WHOSE GESTURE, read HERE because the live entry is deleted below and the
   * resumable branch that needs it runs after that (bug hunt 2026-09-20, S12).
   * Read beside the flag it qualifies for the same reason the flag is read
   * here: they are one fact about the attempt that has just ended.
   */
  const stopAskedBy: StopReason = live?.stopReason ?? (closing ? 'closed' : 'user');
  const stopKeepsRun = live?.stopKeepsRun === true;
  /*
   * WAS THIS A WAIT? ONE READER, ONE FIELD — the line the refusal carried.
   *
   * It used to be read off the LIVE ENTRY, which a module had to fill through
   * `noteStepBusy` before it threw; four did and five did not (A5,
   * 2026-09-19). It now rides on the throw itself and arrives here as part of
   * the outcome, so there is nothing for a module to remember and nothing for
   * a new one to forget.
   */
  const busyLine = outcome.ok ? undefined : outcome.busyLine;
  /*
   * AND THE OTHER WAIT — a refusal the door marked TRANSPORT (Contract 1, bug
   * hunt 2026-09-20). Same park, same cool-off, one difference: no
   * server-wide hold, because a reset socket names no holder.
   */
  const transientLine = outcome.ok ? undefined : outcome.transientLine;
  const removedLine = outcome.ok ? undefined : outcome.removedLine;
  runningSteps.delete(step.id);
  step.finishedAt = new Date().toISOString();

  /*
   * THE RUN'S LEASE, GIVEN BACK UNLESS THE NEXT ACT WANTS IT.
   *
   * Fired on EVERY settle — success, failure, cancel and the 409 wait below —
   * because a lease left open on a row that is not about to use it holds
   * somebody's card until this app quits. A no-op when the row holds none,
   * which is every row that never spoke to a Crucible.
   *
   * NOT "for its whole ttl", which is what this said until 2026-09-18: the
   * heartbeat renews at a third of the ttl, so a lease this process still
   * holds never lapses. This door and the four beside it (THE DOORS THAT
   * DISPOSE OF THE ACT A LEASE WAS KEPT FOR, above) are the mechanism, and
   * there is no backstop behind them.
   *
   * `void`, not awaited: the release is a DELETE over the network and the
   * scheduler's settle is synchronous by design (every caller reads the row's
   * new state on the next line). Nothing later in this function depends on the
   * DELETE having landed, and `release()` never throws.
   */
  if (crucibleLeaseHost !== null) {
    // WHAT IS ACTUALLY HELD, asked of the seam rather than assumed from the
    // step that just ran: a lease survives its act, so the thing on the card
    // may have been taken three steps ago.
    const held = crucibleLeaseHost.leaseHeld(job.id);
    /*
     * `running` IS PART OF THE QUESTION, not a second one. A lease is kept
     * for an act that is ABOUT TO START, and nothing is admitted while the
     * queue's dial is off — so a step that lands after somebody pressed Pause
     * has no next act, it has a deferred one, and the difference is an
     * unbounded hold on a 9–27 GB model that the heartbeat will never let the
     * ttl reclaim. `pause()` cannot cover this on its own: at the moment it
     * was pressed this step was still running and rightly kept the card.
     */
    const leaseSurvives = outcome.ok && !stopped && running
      && leaseWantedAfter(job, step, held);
    if (!leaseSurvives) void crucibleLeaseHost.closeRow(job.id);
  }

  /*
   * A 409 IS A WAIT, NOT A FAILURE (crucible `docs/ARCHITECTURE.md` §3).
   *
   * The submit was refused because that machine is running somebody else's
   * job, so nothing about this row is wrong and nothing of its work is lost —
   * it never started. It goes back to `queued` carrying the holder's own line,
   * and the ordinary admission tick tries again. Failing it instead would put
   * an error on a row nobody did anything wrong on, and `retry()` — which
   * resets failures — would be the only way back.
   *
   * Handled FIRST, before the thermal accumulator and every other branch,
   * because this is the one outcome that is not an ending.
   */
  if (!outcome.ok && (busyLine ?? transientLine) !== undefined && !stopped) {
    takeThermalSummary(step.id);
    step.status = 'queued';
    step.finishedAt = undefined;
    step.startedAt = undefined;
    step.error = undefined;
    /*
     * ── TRANSPORT, NOT A HOLDER (Contract 1, bug hunt 2026-09-20, C1/Q3) ───
     *
     * `crucible_unreachable`, a 5xx, a stream that went quiet: nothing about
     * the book is wrong, nobody holds the card, and there is nothing a human
     * could repair — and every one of these FAILED the row, red, in *Needs
     * you*, on a machine that would have answered a minute later. The whole
     * non-409 refusal class, which is the shape of a night spent pressing
     * Retry.
     *
     * It parks like a 409 and differs in exactly two places, both deliberate:
     *
     *  - NOTHING SERVER-WIDE. `busyHolds` means *somebody holds that machine*;
     *    a reset socket is not a holder, and recording one would hold every
     *    other book off a server that is merely slow to answer this one.
     *    The cool-off is per STEP instead — `transientParks`, read by the pump
     *    for every resource, because a transport failure is not about a card.
     *  - THE VENUE FOLLOWS THE ORDINARY RULE. `releaseVenueIfNothingStands`
     *    keeps it exactly when a TRAVELLING step of this run already stands on
     *    that machine — which is the same fact as "this book holds the card"
     *    (`gpuHoldOf`) — so a render that landed and an align that met a reset
     *    socket stay on the machine holding the book's model, and a first
     *    submit that never reached anybody is free to try the next server.
     */
    if (busyLine === undefined) {
      transientParks.set(step.id, Date.now() + admissionRecheckMs);
      const where = job.waitForResolved ?? job.waitFor ?? 'that server';
      const reason = `Waiting for ${where}: ${transientLine}`;
      releaseVenueIfNothingStands(job);
      step.progress = { ...step.progress, percent: undefined, message: reason, admissionHold: reason };
      changed();
      pump();
      return;
    }
    /*
     * REFUSED BY THIS BOOK'S OWN TAIL — see {@link parkOnOwnTail} (Owen,
     * 2026-09-20).
     *
     * ASKED WITH THIS STEP ALREADY BACK IN THE QUEUE, and the order is
     * load-bearing: `gpuHoldOf` counts a `running` step as one that STARTED,
     * and the step just refused never started at all. Re-queued first, the
     * question it answers is the right one — has any OTHER act of this book
     * been on that card? A first submit refused by a stranger answers no and
     * takes the branch below, exactly as it always has.
     */
    if (onItsCard(job)) {
      step.progress = { ...step.progress, percent: undefined };
      parkOnOwnTail(step, job.waitForResolved ?? 'that server', busyLine);
      changed();
      pump();
      return;
    }
    /*
     * THE SERVER IS HELD OFF FOR ONE ADMISSION TICK, RECORDED HERE.
     *
     * Keyed by SERVER and not by row: every book waiting on that machine is
     * waiting on the same job, and re-submitting into the same 409 on the next
     * pass is the tight polling this cool-off exists to prevent. Written at the
     * one moment the queue knows a door is shut — this one — rather than by
     * each caller that learns it (A5, 2026-09-19).
     */
    holdServerBusy(job, busyLine);
    /*
     * THE SENTENCE IS COMPOSED BEFORE THE VENUE IS GIVEN BACK, because it names
     * the machine that refused and `releaseVenueIfNothingStands` is about to
     * erase it.
     */
    const reason = holdBusy(job.waitForResolved ?? job.waitFor ?? 'that server', busyLine);
    /*
     * A 409 PINNED THE BOOK TO THE MACHINE THAT REFUSED IT — bug hunt
     * 2026-09-19, A1, and the reason this line exists.
     *
     * `assignRunVenue` wrote `waitForResolved` when the step launched, and a
     * busy park left it standing. `decideWaitFor`'s rung 1 then took the
     * resolved venue on every later pass and called `forOneServer` on it
     * FOREVER: an `any` book waited hours on a busy machine while an idle one
     * sat beside it, and its picker was read-only, saying it *"was taken by a
     * GPU"* — which was false, nothing was taken. Nothing of this attempt
     * stands: it never started, so §4.3 has nothing to protect here.
     *
     * Released, never re-pointed: the question goes back to the two controls
     * that own it. Because `busyHolds` is keyed by SERVER, the next pass over
     * an `any` row skips the busy one and takes the next enabled, ready
     * machine, while a row that NAMES it waits for it — which is the
     * instruction (docs/PENDING-QUEUE-AND-GPU-DIAL.md, "Admission").
     */
    releaseVenueIfNothingStands(job);
    step.progress = { ...step.progress, percent: undefined, message: reason, admissionHold: reason };
    changed();
    pump();
    return;
  }

  /*
   * REMOVED FROM A CRUCIBLE'S LINE BY A PERSON — the run leaves BookForge too.
   *
   * Owen, 2026-09-30: "if the job is removed, it should be removed from
   * bookforge as well." An operator took this step's job out of the server's
   * line (`removed {operator}`, or a reason a newer server invents — crucible
   * docs/QUEUE.md says never resubmit those by yourself). The run is removed
   * exactly as the queue's own Remove does it (`remove`: lease closed, parks
   * forgotten, nothing resubmitted), and the server's sentence is said where a
   * person will see it (`onRunRemovedByServer` → `jobs:notice`), because a row
   * vanishing on its own is otherwise indistinguishable from a bug. Files on
   * disk are untouched — Remove never deletes work.
   *
   * Not this arm: `expired` / `server_restart` (nobody removed it — weather,
   * resubmitted via the park path) and `removed {client}` (our own Stop/Remove,
   * which the doors turn into a cancellation and the stop arms below settle).
   */
  if (!outcome.ok && removedLine !== undefined && !stopped) {
    takeThermalSummary(step.id);
    getMainLogger().info(`[QUEUE] ${job.title} — ${step.label}: ${removedLine} — removing the run`);
    announceServerRemoval({ jobId: job.id, title: job.title, stepLabel: step.label, line: removedLine });
    void remove(job.id).catch((err) => {
      console.error(`[QUEUE-ENGINE] ${job.title} could not be removed after the server removed it:`, err);
    });
    return;
  }

  // What the card went through, onto the run's analytics — however it ended.
  // A run that was stopped BECAUSE the machine was cooking is exactly the one
  // whose thermal story matters. Analytics flow verbatim to the project ledger,
  // so this is how a slow week becomes attributable after the fact.
  //
  // ASKED OF THE SAMPLES, NOT OF THE RESOURCE. `recordGpuThermal` accumulates
  // against GPU steps and no others, so a non-null summary already means this
  // step was on the card — and re-asking `step.resource` here threw the render's
  // whole thermal story away the moment a step handed the GPU slot back before
  // settling (`handOverGpuSlot`), which is every narration.
  const thermal = takeThermalSummary(step.id);
  if (thermal !== null) {
    const analytics = (step.analytics ?? {}) as Record<string, unknown>;
    analytics['gpuThermal'] = thermal;
    step.analytics = analytics;
  }

  if (outcome.ok) {
    step.status = 'done';
    step.output = outcome.output;
    step.outputPath = outcome.output.path;
    step.progress = { ...step.progress, percent: 100 };
    step.error = undefined;
    step.wasInterrupted = false;
    // Nothing stopped it: the account of the last stop goes with the flag it
    // qualifies, so a row that was interrupted once and then finished does not
    // carry a reason for a stop that is no longer true of it.
    step.stopReason = undefined;
    /*
     * THE RUN LEARNS ITS PROJECT FROM THE STEP THAT MINTS IT.
     *
     * A Foundry-ORDERED run is enqueued with a `documentPath` and NO `projectId`
     * (electron/foundry-host-queue.ts, `enqueue`) — at the press there is no
     * BookForge project in the conversation, only a Foundry step. The project
     * appears one step later: `foundry-export-landing` answers "which file, in
     * which book" and states it as `detail.projectDir`, and `tts-conversion`
     * repeats it.
     *
     * It has to be recorded on the JOB because two consumers gate on the job's
     * projectId and neither can reach a step's artifact: `StepFinished.projectId`
     * is filled from `job.projectId` below, and the renderer's
     * `handleStepFinished` (src/app/features/queue/services/queue.service.ts)
     * returns early without one — so on 2026-09-12 Owen's Starcraft narration
     * would have finished with the m4b linked to no project and Studio never
     * reloaded, even once the assembly itself was fixed.
     *
     * ONLY WHEN THE RUN HAS NONE. A run that named its project at compose time
     * said so about the whole run; a step is in no position to correct it.
     */
    if (!job.projectId) {
      const said = outcome.output.detail?.['projectDir'];
      if (typeof said === 'string' && said !== '') {
        job.projectId = said;
        console.log(
          `[QUEUE] ${job.id} had no project; ${step.type} (${step.id}) says it is ${said}.`);
      }
    }
  } else if (stopped && moduleFor(step.type).stopIsResumable === true) {
    // Resumable: present, not auto-picked, needs an explicit gesture. This is what
    // makes a stopped narration resumable — nothing revives `cancelled`.
    step.status = 'held';
    step.wasInterrupted = true;
    /*
     * AND WHOSE GESTURE IT WAS, which is the half `wasInterrupted` never said
     * (bug hunt 2026-09-20, S12). It decides two things a reader acts on: the
     * sentence on the row, and whether pressing Running picks this back up. A
     * runner that stopped ITSELF arrives here with nothing asked of it — the
     * `stopped` test above is satisfied by `live.stopRequested`, so there is
     * always a door — and `cancel` writes the reason before it awaits the
     * module, so the value is here however fast the module settled.
     */
    const askedBy = stopAskedBy;
    step.stopReason = askedBy;
    /*
     * A CLOSE IS WORDED HERE, AND IT KEEPS NO PERCENT — the settling twin of
     * what `reviveInterrupted` writes for a step the process never got to
     * settle at all, so the two ends of one fact say one sentence.
     *
     * The percent goes for Q9's reason: it was measured against a session this
     * process is losing, and nothing knows what fraction of it survived on disk
     * until the step runs again and reads it. A USER stop is the opposite case
     * and is left exactly as it was — its bridge has just flushed the rendered
     * chunks to the durable cache, so *"Stopped at 42% — it picks up where it
     * left off"* is true, and its sentence was written by the same owner
     * (`shared/queue/stop-reason.ts`) one door down.
     */
    if (askedBy === 'closed') step.progress = { message: stopSentence('closed') };
    /*
     * AND THE REASON IT WAS CARRYING IS KEPT — P6/F7, bug hunt 2026-09-20.
     *
     * This branch is reached by a stop AND by a runner that stopped itself
     * (`setResumableStopReason`), so the row can arrive here holding a real
     * account of what went wrong. Deleting it left the live shape the hunt
     * found: a `held`, `wasInterrupted` row with an empty `progress` and no
     * error, whose four descendants still said *"Skipped: … failed"* — the
     * children remembering a failure the row denied. It moves to `lastError`,
     * which nothing derives a status from, so the row is not red and the
     * account survives.
     *
     * BOTH SOURCES ARE ASKED. `launch` clears `step.error` before the module
     * runs, so a row that fails, is retried and is then stopped carries its
     * account on the OUTCOME — which is where a runner that stopped itself
     * with something to say puts it too (`setResumableStopReason`).
     */
    const said = step.error ?? (outcome.ok ? undefined : outcome.error);
    if (said !== undefined && said !== '') step.lastError = said;
    step.error = undefined;
    if (askedBy === 'user') stoppedRunToPending(job);
  } else if (!outcome.ok && stopAskedBy === 'closed') {
    /*
     * THE APP CLOSING ENDS NOTHING — it interrupts, whatever the step is (Owen,
     * 2026-10-25: a narration's implied EPUB vanished after a quit).
     *
     * A step that cannot resume (`prepare`) used to fall to the arms below: a
     * close-stop made it `cancelled`, a worker killed by the teardown made it
     * `failed`, and either way its descendants were cascaded. Both are
     * TERMINAL, so on the next start the scratch sweep (`scratchNamesWantedBy`)
     * saw nothing live naming the run's `implied-<uuid>` EPUB and deleted it —
     * and the Start that followed refused with "No EPUB at …". A hard kill
     * never did this: `reviveInterrupted` holds whatever was running. So a
     * clean quit now lands where a kill lands — held, interrupted, closed —
     * and the run is untouched. Prepare starts again from the top on Start;
     * that is all "cannot resume" ever meant.
     */
    step.status = 'held';
    step.wasInterrupted = true;
    step.stopReason = 'closed';
    step.progress = { message: stopSentence('closed') };
    const said = step.error ?? outcome.error;
    if (said !== undefined && said !== '') step.lastError = said;
    step.error = undefined;
  } else if (stopped && stopKeepsRun && stopAskedBy === 'user' && jobIsStageable(job)) {
    /*
     * A STOP OF WORK THAT CANNOT RESUME — `prepare` is the case: nothing it
     * wrote is kept, so it starts again from the top. It used to be cancelled,
     * and everything after it with it, so a Stop during prep threw the whole
     * run away. A Stop keeps the run: this step goes back to `held` as if it
     * had never started, and the run goes to Pending with the rest
     * (`stoppedRunToPending`). A REMOVAL still cancels, on the arm below.
     */
    step.status = 'held';
    step.wasInterrupted = undefined;
    step.progress = {};
    step.error = undefined;
    step.startedAt = undefined;
    step.finishedAt = undefined;
    stoppedRunToPending(job);
  } else if (stopped) {
    step.status = 'cancelled';
    step.error = outcome.error || 'Stopped by the user.';
    cascadeCancel(job, step.id, `Skipped: ${step.label} was stopped.`);
  } else {
    step.status = 'failed';
    step.error = outcome.error || `${step.label} failed and gave no reason.`;
    // AND INTO THE LOG, because `step.error` is not durable: a Retry press
    // moves it and a cleared queue takes it away. See `logFailure`.
    logFailure(job, step, step.error);
    // Downstream steps read what this one would have written. They are CANCELLED
    // with the reason, not left pending — a workflow that silently sits forever
    // is the failure mode this replaces.
    cascadeCancel(job, step.id, `Skipped: ${step.label} failed. Fix it and run the job again.`);
    /*
     * AN ERROR IDLES THE QUEUE — the ONE automatic idle (Owen, 2026-09-21:
     * *"one case in which the queue should pause on its own is if there's an
     * error like that"* — a page read whose engine was taken off the card
     * mid-run). A busy or transient park never reaches this arm (it returned
     * above), a stop is the arm before it, and neither idles anything. A
     * genuine failure is a person's problem to read before the next row takes
     * the same card and meets the same fault, so nothing else is admitted
     * until Start is pressed; the leases the idled queue would have been
     * holding for rows it will not start go back with it, as `pause()` does.
     */
    running = false;
    closeRowLeasesTheQueueWillNotStart();
  }

  const status = jobStatus(job);
  if (status === 'done' || status === 'failed' || status === 'cancelled') {
    job.finishedAt = new Date().toISOString();
  }
  // Announced BEFORE the queue advances: the next step may read what this one
  // wrote, and filing it has to have happened by then.
  announceFinished({
    jobId: job.id,
    stepId: step.id,
    type: step.type,
    label: step.label,
    /*
     * THE RUN'S PROJECT, OR THIS ROW'S OWN. The branch above records the run's
     * the moment a step states one, so this fallback is for the step that STATED
     * it — a landing row whose event is announced in the same breath — and for a
     * row carrying `bfpPath` under a run that never had a project at all. Same
     * rule as the steps read it by, so the event and the work cannot disagree.
     */
    projectId: job.projectId ?? projectDirForStep({ input: step.output, job }, step.config),
    success: step.status === 'done',
    status: step.status,
    outputPath: step.output?.path,
    error: step.error,
    analytics: step.analytics,
    completionNotes: step.completionNotes,
  });
  changed();
  pump();
}

/** Merge one report onto a step, applying the rate-anchor rule in ONE place. */
function applyReport(step: QueueStep, update: StepReport): void {
  const progress: StepProgress = { ...step.progress };
  if (update.percent !== undefined) progress.percent = Math.min(100, Math.max(0, update.percent));
  if (update.message !== undefined) progress.message = update.message;
  // Nullish-kept: a one-off event carries no breakdown, and erasing the bars on
  // those would flicker them away mid-run.
  // `in`, not `!== undefined`: null is an ANSWER here (nothing to say), and the
  // guard that could not tell it from "no opinion" is why a stage detail could
  // be set and never cleared. Same shape as activeBatch below.
  if ('detail' in update) progress.detail = update.detail ?? undefined;
  if (update.stages !== undefined) progress.stages = update.stages;
  // Replaced, including to nothing: a landed batch must not leave a full bar.
  if ('activeBatch' in update) progress.activeBatch = update.activeBatch ?? undefined;
  // Replaced, including to nothing: a finished prep pass must not leave a bar.
  if ('prep' in update) progress.prep = update.prep ?? undefined;
  if (update.foundryPhase !== undefined) progress.foundryPhase = update.foundryPhase;
  step.progress = progress;

  if (update.metrics) {
    const metrics: StepMetrics = { ...step.metrics };
    for (const [key, value] of Object.entries(update.metrics)) {
      if (value === undefined) continue;
      (metrics as Record<string, unknown>)[key] = value;
    }
    /*
     * A NEW COUNTED SERIES STARTS A NEW MEASUREMENT — asked of the ONE module
     * that owns the rule and answered BEFORE the anchor is computed, so the
     * anchoring below sees a step with nothing stamped on it.
     *
     * The landing goes with the anchor. A second pass that counts the same
     * chunks from zero lands at a count BELOW the stored one, and a stale
     * `chunkCompletedAt` / `chunksDoneInSession` would make every report of the
     * new series look like a report that landed nothing.
     */
    const seriesRestarted = rateSeriesChanged(step.metrics.rateSeries, update.metrics.rateSeries);
    if (seriesRestarted) {
      delete metrics.firstChunkCompletedAt;
      delete metrics.chunksAtFirstStamp;
      delete metrics.anchorBurstOpenSince;
      delete metrics.chunkCompletedAt;
    }
    const previousSessionDone = seriesRestarted ? undefined : step.metrics.chunksDoneInSession;
    const sessionDone = update.metrics.chunksDoneInSession
      ?? update.metrics.chunksCompletedInJob;
    if (sessionDone !== undefined) {
      const anchor = firstChunkAnchor(step, metrics, sessionDone, previousSessionDone);
      metrics.firstChunkCompletedAt = anchor.firstChunkCompletedAt;
      metrics.chunksAtFirstStamp = anchor.chunksAtFirstStamp;
      // ASSIGNED EVEN WHEN ABSENT: dropping this marker is how the rule says
      // the anchoring burst has closed, so a `delete` that never happened would
      // leave the window able to re-open on the next batch.
      metrics.anchorBurstOpenSince = anchor.anchorBurstOpenSince;
      // AFTER the anchor, never before: the anchor's burst test reads the
      // PREVIOUS landing, and stamping this one first would compare a landing
      // with itself and make every burst look like a gap.
      if (sessionDone > (previousSessionDone ?? -1)) {
        metrics.chunkCompletedAt = Date.now();
      }
    }
    step.metrics = metrics;
  }
  touchProgress();
}

/**
 * The anchor every rate measurement is taken from, asked of the ONE module that
 * owns the rule (`shared/queue/rate-window.ts`, `rateAnchor`).
 *
 * This is the wiring and nothing else: which of this step's numbers are the
 * stamp, the previous landing and the previous count. The rule itself — anchor
 * at the END of the first burst, because everything that lands together was
 * generated together, before the window opened — is stated and tested there,
 * beside the window it opens.
 */
function firstChunkAnchor(
  step: QueueStep,
  metrics: StepMetrics,
  sessionDone: number,
  // The count the previous report of THIS SERIES carried — undefined when the
  // caller has just dropped the anchor because the series changed.
  previousChunksDone: number | undefined,
): RateAnchor {
  return rateAnchor({
    stampedAt: metrics.firstChunkCompletedAt,
    anchorChunks: metrics.chunksAtFirstStamp,
    // The landing before this report — `chunkCompletedAt` is stamped after this
    // call, so it still names the previous one.
    lastLandingAt: metrics.chunkCompletedAt,
    chunksDone: sessionDone,
    previousChunksDone,
    burstOpenSince: metrics.anchorBurstOpenSince,
    now: Date.now(),
    runStartedAt: step.startedAt ? new Date(step.startedAt).getTime() : null,
  });
}

// ────────────────────────────────────────────────────────────────────────────
// Startup: load, migrate, revive
// ────────────────────────────────────────────────────────────────────────────

export interface ConfigureOptions extends EngineConfig {
  /** Where the GPU holder is read from. main passes gpu-arbiter's `gpuHolder`. */
  gpuHolder?: () => string | null;
  /** How often a pump refused on admission re-checks. Tests shorten it. */
  admissionRecheckMs?: number;
  /**
   * How long a row parked on its OWN book's tail waits before it is asked
   * again — see {@link heldJobRecheckMs}. Seconds by design, and separate from
   * the admission cadence because it is a different wait: the book already has
   * the card. Tests shorten it.
   */
  heldJobRecheckMs?: number;
  /**
   * How often every ENABLED Crucible server is asked whether it answers, with
   * nobody waiting on the reply — see {@link reachSweepMs}. Omitted means the
   * admission recheck cadence; `0` turns the sweep off, which is what the
   * routing keeper does so its ask-count assertions measure routing-driven
   * probes alone.
   */
  reachSweepMs?: number;
}

/**
 * Point the engine at a state directory and load what is there.
 *
 * Also performs the ONE-TIME migration of the retired renderer blob. The old file
 * is kept as `queue.json.bak` rather than deleted: it is the only record of what a
 * user had queued when they upgraded, and a migration that loses a nine-hour
 * narration's resume flag is worse than one that leaves a file behind.
 */
export async function configure(options: ConfigureOptions): Promise<void> {
  config = { stateDir: options.stateDir, legacyQueueFile: options.legacyQueueFile };
  if (options.gpuHolder) gpuHolderProbe = options.gpuHolder;
  if (options.admissionRecheckMs !== undefined) admissionRecheckMs = options.admissionRecheckMs;
  if (options.heldJobRecheckMs !== undefined) heldJobRecheckMs = options.heldJobRecheckMs;
  reachSweepMs = options.reachSweepMs === undefined ? null : options.reachSweepMs;
  jobs = [];
  running = false;
  runningSteps.clear();
  // Observations about servers belong to a session, not to a queue file: a
  // machine that was unreachable when the app last shut down is not thereby
  // unreachable now.
  reachCache.clear();
  busyHolds.clear();
  lastShadows.clear();
  // A reserve belongs to a pass of the scheduler that no longer exists. The
  // LEASE, if one landed, is given back by the row's own doors and by
  // `before-quit`; this map is only the in-flight guard.
  reservingSteps.clear();
  reserveHolds.clear();
  reserveRefusals.clear();
  // A park belongs to the pass that wrote it, like a reserve: the act it was
  // waiting on is long settled by the time a process configures again.
  heldTailParks.clear();
  transientParks.clear();
  // ...so the sweep starts again from nothing, on whatever cadence this
  // configuration asked for. It re-arms rather than adds, for the same reason
  // the record watcher does: a second `configure` in one process (the keepers)
  // must leave exactly one timer behind, not two. On the tiered cadence
  // `retuneReachSweep` re-arms it again as the queue changes tier, through the
  // same function, so there is still only ever one timer.
  armReachSweep();
  // The bench redraws when the Crucible record learns something. Armed here
  // rather than at import so a second `configure` in one process (the keepers)
  // leaves exactly one listener behind, not two.
  watchCrucibleRecord();

  // The report describes THIS load. A second `configure` in one process (the
  // keepers, a library move) must not inherit the last one's news.
  stateFileReport = null;
  // The litter of the old unique-named writes, once per configure. Never a
  // gate: see `sweepOrphanedTmpWrites`.
  await sweepOrphanedTmpWrites();

  const loaded = await loadState();
  /*
   * ONLY AN ABSENT FILE REACHES THE LEGACY MIGRATION (bug hunt 2026-09-20,
   * Q10).
   *
   * `loadState` answered a BOOLEAN, and a corrupt modern queue answered it
   * `false` — the same answer as "there has never been one". So a queue file
   * that would not parse resurrected `queue.json`, an artefact of the renderer
   * blob retired long ago, and put whatever was in it on screen as the current
   * queue. The three outcomes are now distinct and only the first of them is a
   * fresh install.
   */
  if (loaded === 'absent') {
    const migrated = await migrateLegacyQueue();
    jobs = migrated;
  }
  reviveInterrupted();
  changed();
}

/**
 * What the saved queue turned out to be.
 *
 *  - `loaded`  — read and parsed; `jobs` is it.
 *  - `absent`  — there is no file. The ONE verdict that may fall through to
 *                the retired `queue.json` migration.
 *  - `refused` — a file exists and this process will not use it: unreadable,
 *                or unparseable and preserved under `.corrupt-<ts>`. The queue
 *                starts EMPTY and says so on {@link waitForMigrationReport}.
 */
type LoadVerdict = 'loaded' | 'absent' | 'refused';

async function loadState(): Promise<LoadVerdict> {
  let raw: string;
  try {
    raw = await fs.readFile(stateFile(), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    /*
     * IT THREW OUT OF HERE UNTIL 2026-09-20 (Q10), and `configure` is AWAITED
     * by `startQueueEngine` (main.ts) — so a userData on a volume that had not
     * mounted took the whole application down with no window and no sentence.
     * An unreadable queue is a bad morning; it is not a reason to have no app.
     * The run starts with an empty queue and the reason is carried out on the
     * report, where main logs it.
     */
    stateFileReport = `The saved queue at ${stateFile()} could not be read `
      + `(${(err as Error).message}), so BookForge started with an empty queue. Nothing was `
      + 'written over it.';
    console.error(`[QUEUE-ENGINE] ${stateFileReport}`);
    return 'refused';
  }
  let parsed: { version?: number; jobs?: QueueJob[] };
  try {
    parsed = JSON.parse(raw) as { version?: number; jobs?: QueueJob[] };
  } catch (err) {
    // The file existed and could not be understood. It is PRESERVED under a name
    // that says so, because the next mutation would otherwise write over it.
    const corrupt = `${stateFile()}.corrupt-${Date.now()}`;
    await renameWithRetry(stateFile(), corrupt).catch(() => { /* naming it is best-effort */ });
    // AND SAID WHERE SOMEBODY WILL SEE IT. The rename alone was silent: the
    // renderer showed an empty queue and nothing anywhere said a queue had
    // been set aside, let alone under what name.
    stateFileReport = `The saved queue could not be parsed (${(err as Error).message}). It was `
      + `preserved at ${corrupt} and BookForge started with an empty queue.`;
    console.error(`[QUEUE-ENGINE] ${stateFileReport}`);
    return 'refused';
  }
  jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
  // Deliberately NOT restoring `running`. Coming back up claiming the GPU because
  // the app was killed while busy is the app deciding for the user.
  running = false;
  return 'loaded';
}

/**
 * A step that was running when the process ended.
 *
 * Its child processes died with the app, so there is nothing to re-attach to —
 * that is the shape of the problem now that the queue lives in the process that
 * OWNS those children. What survives is what is on disk, so the step is HELD and
 * marked interrupted: present, not auto-picked, and resumable by Start.
 */
function reviveInterrupted(): void {
  migrationReport = null;
  for (const job of jobs) {
    for (const step of job.steps) {
      /*
       * THE MODULE IS THE AUTHORITY ON WHAT A STEP NEEDS, so a step that has
       * not run yet is re-asked on every load.
       *
       * `resource` is persisted with the step, which was right while it could
       * only have come from the module — but a build that changes its mind
       * must be able to say so about work already in the queue. It changed its
       * mind for real: assembly declared `gpu` wholesale until plain ffmpeg
       * assemblies moved to the CPU pool, and without this the rows composed
       * before that change would keep holding the card for work that never
       * touches it, which is the exact behaviour the change removed.
       *
       * Terminal steps keep what they ran with: that is history, not a plan.
       */
      if (!TERMINAL_STEP_STATUSES.has(step.status)) {
        const mod = modules.get(step.type);
        if (mod) {
          step.resource = mod.resource(step.config ?? {});
          /*
           * …EXCEPT WHERE THE STEP IS ALREADY ON A CLOUD LANE, and that is not
           * an exception to the rule above but the rule applied to a pair.
           *
           * A step admitted to an engine that ROUTES its class upstream was
           * written `venue: '<server>:cloud'` and `resource: 'cpu'` together,
           * at the one moment both facts existed (crucible PHASE15 §5.3). The
           * VENUE persists on purpose — §4.3, a job that started on a machine
           * finishes on that machine — so re-deriving only the resource would
           * split the pair and leave a `gpu` step sitting on a lane whose gpu
           * count is 0. It would never be admitted again and nothing would say
           * why. The module cannot answer this one: the route belongs to the
           * server, and the module is not told which server.
           */
          if (step.venue !== undefined && isCloudLane(step.venue)) step.resource = 'cpu';
          // Same rule, same reason: the module is the authority on whether this
          // step can travel, and a build that teaches one to must be able to
          // say so about work already in the queue.
          step.travels = stepTravels(step.type, step.config ?? {});
          // …and on which capability class it asks a Crucible for, for the same
          // reason: a queue file predating this field, or a build that taught a
          // step its class, must read the module's current answer.
          const klass = stepCrucibleClass(step.type, step.config ?? {});
          if (klass === undefined) delete step.crucibleClass;
          else step.crucibleClass = klass;
        }
      }
      const retired = RETIRED_JOB_TYPES.get(step.type);
      if (retired && step.status !== 'done') {
        step.status = 'failed';
        step.error = retired;
        continue;
      }
      if (!modules.has(step.type) && step.status !== 'done') {
        step.status = 'failed';
        step.error = `Nothing in this build knows how to run a "${step.type}" step. Remove this row.`;
        continue;
      }
      if (step.status === 'running') {
        step.status = 'held';
        step.wasInterrupted = true;
        /*
         * THE SAME FACT THE ORDERLY QUIT RECORDS, written by the path that
         * handles the DISORDERLY one (bug hunt 2026-09-20, S12). A kill gives
         * `shutdown()` no chance to stamp the row, so this is where the row
         * learns what ended it — and it is the same value, so `start()` cannot
         * treat a hard kill and a clean quit differently.
         */
        step.stopReason = 'closed';
        /*
         * THE PERCENT GOES WITH THE RUN THAT EARNED IT (bug hunt 2026-09-20,
         * Q9). This spread `...step.progress` and replaced only `message`, so
         * a render killed during its session copy came back saying 100% — and
         * the bench's own sentence for an interrupted row reads the number
         * (`stillReason`: *"Stopped at 100% — it picks up where it left
         * off"*), which is a completed book that is not there. The percent was
         * measured against a session this process can no longer see; nothing
         * knows what fraction of it survived on disk until the step runs
         * again and reads it.
         */
        step.progress = {
          message: 'Interrupted when BookForge closed. Press Start to pick it up from where it got to.',
        };
      }
    }
  }
  /*
   * ONE LINE, BOTH PIECES OF NEWS — see `stateFileReport`. The file's own
   * story comes first: "the queue you had is not the queue you are looking at"
   * outranks "these runs do not say where to render".
   */
  const parts = [stateFileReport, describeWaitForMigration(jobs)].filter(
    (line): line is string => line !== null);
  migrationReport = parts.length === 0 ? null : parts.join(' ');
}

/**
 * The one line a queue written before `waitFor` existed earns — see
 * {@link waitForMigrationReport}. Pure, so the keeper reads it directly.
 *
 * A run counts only when it can travel, is not finished, and has not already
 * been assigned: a book that is running on a machine answered the question by
 * doing it, and a finished one is history.
 */
export function describeWaitForMigration(list: readonly QueueJob[]): string | null {
  const named: string[] = [];
  for (const job of list) {
    if (!job.steps.some((step) => step.travels === true)) continue;
    if (job.waitFor !== undefined || job.waitForResolved !== undefined) continue;
    if (job.steps.length > 0 && TERMINAL_STEP_STATUSES.has(jobStatus(job))) continue;
    named.push(job.title);
  }
  if (named.length === 0) return null;
  return `${named.length} queued run(s) were composed before BookForge could name a Crucible `
    + `server, so they do not say where to render: ${named.join(', ')}. Each one holds until a `
    + 'server is chosen for it — pick one on the queue page, or set them all to Any.';
}

// ────────────────────────────────────────────────────────────────────────────
// Migration of the retired renderer blob
// ────────────────────────────────────────────────────────────────────────────

interface LegacyJob {
  id: string;
  type: string;
  status: string;
  epubPath?: string;
  epubFilename?: string;
  progress?: number;
  error?: string;
  outputPath?: string;
  addedAt?: string;
  startedAt?: string;
  completedAt?: string;
  metadata?: { title?: string; [k: string]: unknown };
  config?: Record<string, unknown>;
  bfpPath?: string;
  projectDir?: string;
  parentJobId?: string;
  workflowId?: string;
  wasInterrupted?: boolean;
  isResumeJob?: boolean;
  resumeCompletedSentences?: number;
  resumeMissingSentences?: number;
}

/**
 * Read the retired `queue.json` and make runs out of it.
 *
 * The old model was a flat list where a workflow was expressed as a master row of
 * type 'audiobook' plus children carrying `parentJobId`/`workflowId`, ordered by
 * array position. That maps exactly onto a job with a chain of steps, and the
 * ordering rule ("no earlier sibling may be incomplete") becomes the lineage.
 *
 * Nothing is dropped:
 *  - a `processing` row was interrupted, so it comes back HELD and interrupted —
 *    resumable, and requiring the user to say so.
 *  - a retired type becomes a FAILED step carrying the recorded sentence, so the
 *    user reads what replaced it instead of finding a row that never runs.
 *  - a type this build does not know becomes a failed step saying that.
 */
export async function migrateLegacyQueue(): Promise<QueueJob[]> {
  let raw: string;
  try {
    raw = await fs.readFile(legacyFile(), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    console.error('[QUEUE-ENGINE] the old queue file could not be read:', (err as Error).message);
    return [];
  }

  let state: { jobs?: LegacyJob[] };
  try {
    state = JSON.parse(raw) as { jobs?: LegacyJob[] };
  } catch (err) {
    console.error('[QUEUE-ENGINE] the old queue file could not be parsed:', (err as Error).message);
    return [];
  }

  const legacy = Array.isArray(state.jobs) ? state.jobs : [];
  const migrated = buildJobsFromLegacy(legacy);

  // Kept, not deleted. It is the only record of what was queued at upgrade time.
  await renameWithRetry(legacyFile(), `${legacyFile()}.bak`).catch((err) => {
    console.error('[QUEUE-ENGINE] the old queue file could not be renamed to .bak:', err);
  });

  console.log(`[QUEUE-ENGINE] migrated ${legacy.length} old row(s) into ${migrated.length} run(s).`);
  return migrated;
}

/** The pure half of the migration, so the keeper suite can drive it directly. */
export function buildJobsFromLegacy(legacy: LegacyJob[]): QueueJob[] {
  const out: QueueJob[] = [];
  const byMaster = new Map<string, LegacyJob[]>();
  const standalone: LegacyJob[] = [];
  const masters = new Map<string, LegacyJob>();

  for (const row of legacy) {
    if (row.type === 'audiobook' && !row.parentJobId) {
      masters.set(row.id, row);
      if (!byMaster.has(row.id)) byMaster.set(row.id, []);
    }
  }
  for (const row of legacy) {
    if (masters.has(row.id)) continue;
    if (row.parentJobId && masters.has(row.parentJobId)) {
      byMaster.get(row.parentJobId)!.push(row);
    } else {
      standalone.push(row);
    }
  }

  for (const [masterId, children] of byMaster) {
    const master = masters.get(masterId)!;
    if (children.length === 0) {
      // A container with nothing under it ran nothing and can run nothing. It is
      // not carried forward as an empty run — jobStatus would have no steps to
      // read — and saying so in the log is the whole of what it deserves.
      console.warn(`[QUEUE-ENGINE] old master row ${masterId} had no steps; not migrated.`);
      continue;
    }
    out.push(makeJob(master, children));
  }
  for (const row of standalone) {
    out.push(makeJob(row, [row]));
  }
  return out;
}

function makeJob(header: LegacyJob, rows: LegacyJob[]): QueueJob {
  const job: QueueJob = {
    id: newId('job'),
    projectId: header.bfpPath ?? header.projectDir,
    title: header.metadata?.title ?? header.epubFilename ?? 'Migrated run',
    documentPath: header.epubPath,
    documentLabel: header.epubFilename,
    steps: [],
    createdAt: header.addedAt ?? new Date().toISOString(),
    startedAt: header.startedAt,
  };
  let previousId = SOURCE_PARENT;
  for (const row of rows) {
    const step = migrateStep(row, previousId, job);
    job.steps.push(step);
    previousId = step.id;
  }
  return job;
}

function migrateStep(row: LegacyJob, parentStepId: string, job: QueueJob): QueueStep {
  const retired = RETIRED_JOB_TYPES.get(row.type);
  const known = modules.has(row.type as JobType);
  const resource: StepResource = known
    ? modules.get(row.type as JobType)!.resource(row.config ?? {})
    : 'cpu';

  const step: QueueStep = {
    id: newId('step'),
    type: row.type as JobType,
    label: row.metadata?.title ?? row.type,
    config: row.config ?? {},
    parentStepId,
    sourceRef: parentStepId === SOURCE_PARENT
      ? { kind: 'epub', path: row.epubPath ?? job.documentPath }
      : undefined,
    resource,
    status: 'held',
    progress: {},
    metrics: {
      resumeCompletedSentences: row.resumeCompletedSentences,
      resumeMissingSentences: row.resumeMissingSentences,
    },
    addedAt: row.addedAt ?? new Date().toISOString(),
    startedAt: row.startedAt,
    finishedAt: row.completedAt,
    outputPath: row.outputPath,
  };

  if (retired) {
    step.status = 'failed';
    step.error = retired;
    return step;
  }
  if (!known) {
    step.status = 'failed';
    step.error = `Nothing in this build knows how to run a "${row.type}" step. Remove this row.`;
    return step;
  }

  switch (row.status) {
    case 'complete':
      step.status = 'done';
      step.progress = { percent: 100 };
      step.output = { kind: modules.get(row.type as JobType)!.produces, path: row.outputPath };
      break;
    case 'error':
      step.status = 'failed';
      step.error = row.error ?? 'This run failed before the queue was rebuilt, and gave no reason.';
      break;
    case 'processing':
      // Interrupted: the process that was running it is gone.
      step.status = 'held';
      step.wasInterrupted = true;
      // Same fact, same sentence, same owner as `reviveInterrupted` — the
      // ancient `queue.json` said "processing" for exactly this shape.
      step.stopReason = 'closed';
      step.progress = { message: stopSentence('closed') };
      break;
    case 'stopped':
      step.status = 'held';
      step.wasInterrupted = true;
      // The one legacy status that is a PERSON: `stopped` was written by the
      // old queue's Stop button and by nothing else, so it stays held through
      // an untargeted Start, exactly as a Stop does today.
      step.stopReason = 'user';
      break;
    default:
      step.status = 'held';
      step.wasInterrupted = row.wasInterrupted === true ? true : undefined;
      break;
  }
  return step;
}

// ────────────────────────────────────────────────────────────────────────────
// Shutdown
// ────────────────────────────────────────────────────────────────────────────

/**
 * Stop claiming, and write what is on the board. Called on app quit.
 *
 * AND IT STAMPS WHAT IT IS ON THE WORK IT IS ENDING (bug hunt 2026-09-20, S12).
 * Every step still `running` when this is called is about to be interrupted by
 * the app closing, whichever door reaches it first: the teardown kills its
 * worker, or the process simply goes and `reviveInterrupted` finds it `running`
 * on the next load. Both ends now agree in advance — `stopReason: 'closed'` is
 * on the row before the board is written, so a settle that lands during the
 * quit and a revive that happens a launch later say the same thing.
 *
 * {@link closing} is set first, and it is the part that covers everything this
 * loop cannot see: a step that starts stopping a second from now.
 */
export async function shutdown(): Promise<void> {
  closing = true;
  for (const job of jobs) {
    for (const step of job.steps) {
      if (step.status === 'running') step.stopReason = 'closed';
    }
  }
  running = false;
  if (progressTimer) { clearTimeout(progressTimer); progressTimer = null; }
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  if (unsubscribeCrucibleRecord !== null) {
    unsubscribeCrucibleRecord();
    unsubscribeCrucibleRecord = null;
  }
  await persist();
}

/** Read-only view of what is running right now — for the bookshelf server. */
export function runningStepIds(): string[] {
  return [...runningSteps.keys()];
}
