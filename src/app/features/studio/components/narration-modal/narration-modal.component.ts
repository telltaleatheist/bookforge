/**
 * The narration modal: say what should be done to this book's audio, and it
 * goes to the queue.
 *
 * ── Owen's two rules, both structural ───────────────────────────────────────
 *
 * "maybe we turn the tts/assembly page into a modal that appears when the user
 * hits process on the tts file" — and — "whatever the user chooses to do
 * (particularly translate/simplify/tts/assemble) will be added to the queue
 * instead of done right there on the spot."
 *
 * So this dialog decides nothing and runs nothing. It collects choices and
 * enqueues rows the user can watch and cancel on the Queue tab.
 *
 * ── The identity law ────────────────────────────────────────────────────────
 *
 * "the tts pipeline knows exactly which file its working with because the user
 * came to the tts page FROM the button on that document. no ambiguity, no
 * confusion."
 *
 * The file is an INPUT. It is not looked up, not resolved, and not defaulted,
 * and the dialog SHOWS it — because a run that narrates the wrong file looks
 * completely ordinary until somebody listens to the result.
 *
 * ── WHY IT CAME BACK, AND WHY IT IS THREE TABS ──────────────────────────────
 *
 * It was orphaned on 2026-08-18, when narration moved into Foundry's window and
 * the questions crossed the socket as a static form description. That form could
 * not ask a conditional question — Foundry's dialog language has no "show this
 * only when that is set" and says so — so the engine picker, the RVC on/off
 * choice and every rate went unasked, read from Settings instead.
 *
 * Owen's ruling of 2026-08-26 reversed the location and widened the questions:
 * *"Foundry is just for text changes, not for audio changes."* The dialog lives
 * here, Foundry's Narrate button raises this window and opens it, and it asks
 * everything a conversion actually needs — including the ones that only make
 * sense together (hop length means nothing beside rmvpe; protect does nothing at
 * index rate 0). Three tabs because there are three separable decisions —
 * how it is READ, how it is ENHANCED, how it is ASSEMBLED — and a single column
 * of twenty controls was what Owen called ugly.
 *
 * ── THE TAB STRIP IS THE RUN PLAN ───────────────────────────────────────────
 *
 * Owen, 2026-08-27: *"put the tabs along the top of the modal"* with *"a
 * checkbox/checkbutton on each tab item, so the user can check the checkbox if
 * they want to run that step."* So the three stages are no longer a row of
 * toggles ABOVE a row of tabs saying the same three words — each tab carries
 * its own check, and the strip states the whole run at a glance.
 *
 * Checking is not selecting. The tab NAME opens that stage's settings; the
 * CHECK decides whether the stage runs. A tab can be open and unchecked (you
 * are reading its settings) or checked and closed (it runs, you are looking
 * elsewhere), and both are drawn so neither is a surprise.
 *
 * The run description still takes the three as three
 * (shared/queue/narration-run.ts). The combinations that are not runs are
 * refused ON SCREEN in a sentence rather than prevented by moving a check the
 * user did not touch, so nobody has to work out why the thing they clicked
 * bounced.
 *
 * ── ONE OF THE THREE CHECKS NOW COVERS TWO PASSES ───────────────────────────
 *
 * Owen, 2026-08-29: the final denoise left the Assembly tab, because it *"is not
 * a casual click — it takes real GPU work"*, the same as the voice conversion.
 * The tab that held the conversion holds both and is called **Enhance**; inside
 * it are two labelled sections with an enable each — **Denoise** and **Voice
 * conversion (RVC)** — and, when both are on, the ORDER, which is the user's to
 * pick (default denoise-first, because noise corrupts RVC's f0/content
 * extraction and the roformer is proven to leave clean audio unchanged).
 *
 * ITS CHECK THEREFORE MEANS "AT LEAST ONE ENHANCEMENT PASS RUNS", which is the
 * same grammar the other two checks have: the stage happens, and what it consists
 * of is answered by the settings on the tab. Checking it with neither pass turned
 * on turns the DENOISE on, because that is the pass with nothing left to choose;
 * unchecking it stops both without erasing either, so a conversion tuned by ear
 * survives being turned off and on again — checking is still not selecting.
 *
 * The tab is not called "Voice conversion" any more because that named one of the
 * two things behind it, and RVC is named INSIDE, on the section that is actually
 * the tool: two GPU passes on one page have to be told apart.
 *
 * The one-sentence run summary that sat here is GONE on the same ruling
 * (*"remove the run-sentence line entirely"*): with the plan legible on the
 * strip it was a paraphrase of three checkboxes.
 *
 * ── AND THE DOOR DECIDES WHAT MAY BE CHECKED ────────────────────────────────
 *
 * `context` says which door was pressed (NarrationDialogService). From the
 * sentence-cache row the Reading tab is locked off, because a fresh read is a
 * thing you start from the book. It is required, with no default, at every
 * step of the way here.
 *
 * ── Why the jobs are not built here ─────────────────────────────────────────
 *
 * They are built by `queue/jobs/narration-run.ts`, over the shared description
 * that this dialog, the language-learning wizard and Foundry's own door all ask.
 * Three doors composing their own runs is how one of them ends up a field behind
 * the others, and the field that goes missing is always the one nobody notices
 * until an hour of GPU has been spent.
 */
import {
  Component, ChangeDetectionStrategy, computed, effect, inject, input, output, signal,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DesktopSelectComponent, type DesktopSelectItems } from '../../../../creamsicle-desktop';
import { AUTOMATIC_JOB_MODEL, defaultJobModel } from '@shared/crucible/job-models';
import {
  SettingsService, type PipelinePreset,
} from '../../../../core/services/settings.service';
import { LibraryService } from '../../../../core/services/library.service';
import { ComponentService } from '../../../../core/services/component.service';
import { ElectronService } from '../../../../core/services/electron.service';
import { QueueService } from '../../../queue/services/queue.service';
import type { CreateJobRequest } from '../../../queue/models/queue.types';
import { NarrationVoicesService } from '../../../queue/jobs/narration-voices.service';
import {
  buildNarrationJobs,
  type NarrationEnhancementOrder,
  type NarrationRunBook,
  type NarrationRunSettings,
  type NarrationTextCleanupChoice,
} from '../../../queue/jobs/narration-run';
import { narrationVideoStep, type VideoResolution } from '@shared/queue/narration-video';
import { NARRATION_TEXT_FAILSAFE_NOTICE } from '@shared/processing/narration-text-notice';
import {
  narrationEngineOrder, isRunnableTtsEngine, TTS_ENGINES, engineDisplayName,
} from '../../../../core/models/tts-engine-registry';
import type { NarrationEntryContext } from '../../services/narration-dialog.service';
import type { TTSEngine } from '@shared/tts/engine-caps';
import {
  DEFAULT_DRAMA3_CONTEXT, DRAMA3_CONTEXT_STEPS, isDrama3ContextStep, type Drama3ContextStep,
} from '@shared/tts/drama3-history';
import {
  voiceOffer, refuseVoiceChoice, offerCarries, resolveVoiceChoice, shownVoiceValue,
} from '@shared/tts/voice-choice';
import { readVoiceChoice } from '@shared/crucible/voice-identity';
import { DEFAULT_CHAPTER_GAP, MAX_CHAPTER_GAP } from '@shared/audio/chapter-gap';

/**
 * The sentences this project already has on disk, as main reports them.
 *
 * READ FROM `reassembly.getBfpSession`, which is the same call the queue steps
 * make when a cache-only row resolves its own session — so what this dialog
 * offers and what those steps find cannot disagree.
 *
 * It is deliberately NOT `parallelTts.cachedRender`, which the resume prompt
 * used: that call answers "is there a PART-FINISHED render" and returns null the
 * moment a render completes. A finished render is exactly the case the
 * convert-and-assemble stages exist for — an audiobook made weeks ago, whose
 * sentences are still cached — so asking that question would have greyed out
 * those stages precisely when they were wanted.
 */
interface CachedSentences {
  readonly processDir: string;
  readonly language: string;
  readonly completedSentences: number;
  readonly totalSentences: number;
  /** Every sentence rendered. False means a resume is on offer. */
  readonly complete: boolean;
  /** The engine and voice that rendered them, when the session recorded it. */
  readonly voice?: string;
}

/** Which tab is showing. `'enhance'` holds BOTH GPU passes — see the header. */
type NarrationTab = 'tts' | 'assembly' | 'enhance';

/**
 * The pitch extractors this dialog offers.
 *
 * fcpe is urvc's fourth and is deliberately absent: it needs a model this app
 * does not ship, so offering it would be a choice that fails inside the job.
 */
const F0_METHODS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'rmvpe', label: 'RMVPE' },
  { value: 'crepe', label: 'CREPE' },
  { value: 'crepe-tiny', label: 'CREPE tiny' },
];

/** The methods whose analysis actually reads a hop length. */
const CREPE_FAMILY: ReadonlySet<string> = new Set(['crepe', 'crepe-tiny']);

/**
 * THE LANGUAGE THIS DIALOG STATES, in one place.
 *
 * Narration reads the book in the book's own language, which is what the TTS
 * bridge detects from the file it is given; this is the dialog's one stated
 * assumption and the same one the queue's config carries. The video job is
 * given the SAME answer — its subtitles are the narration's — because two
 * literals would be two chances for a run and its video to disagree about what
 * language they are in.
 */
const RUN_LANGUAGE = 'en';

/**
 * The video sizes the renderer offers — the Process wizard's three, verbatim.
 *
 * They are the ones `VideoAssemblyJobConfig.resolution` accepts, so the list is
 * the type's own set rather than a taste about sizes.
 */
const VIDEO_RESOLUTIONS: ReadonlyArray<{
  value: VideoResolution; label: string; pixels: string;
}> = [
  { value: '480p', label: '480p', pixels: '854 × 480' },
  { value: '720p', label: '720p', pixels: '1280 × 720' },
  { value: '1080p', label: '1080p', pixels: '1920 × 1080' },
];

/** The basename of a path, for showing WHICH file without the whole path. */
function fileName(fullPath: string): string {
  const parts = fullPath.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || fullPath;
}

@Component({
  selector: 'app-narration-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, FormsModule, DesktopSelectComponent],
  template: `
    <div class="nm-backdrop" (click)="onCancel()">
      <div class="nm-modal" (click)="$event.stopPropagation()">

        <header class="nm-head">
          <h3 class="nm-title">Make an audiobook</h3>
          <!-- WHICH file. Shown, not implied: the run is about one document and
               the user is owed the chance to notice it is the wrong one. -->
          <div class="nm-file" [title]="epubPath()">
            <span class="nm-file-icon">📖</span>
            <span class="nm-file-name">{{ fileLabel() }}</span>
          </div>
        </header>

        @if (refusal(); as why) {
          <div class="nm-err">{{ why }}</div>
        } @else {

          <!-- ── The tab strip IS the run plan ───────────────────────────
               Each tab carries its own check, and the three checks together are
               the whole of what this run will do. Checking is not selecting:
               the NAME opens that stage's settings, the CHECK decides whether
               the stage runs, and both are legible at once so the plan can be
               read off the strip without opening anything. -->
          <nav class="nm-tabs" role="tablist">
            <div class="nm-tab" [class.on]="tab() === 'tts'" [class.run]="narrate()">
              <input type="checkbox" class="nm-tab-check"
                     aria-label="Read the book aloud in this run"
                     [checked]="narrate()"
                     [disabled]="narrateLocked()"
                     [title]="narrateCheckNote()"
                     (change)="narrate.set($any($event.target).checked)" />
              <button type="button" role="tab" class="nm-tab-name"
                      [attr.aria-selected]="tab() === 'tts'"
                      [disabled]="narrateLocked()"
                      [title]="narrateCheckNote()"
                      (click)="tab.set('tts')">Reading</button>
            </div>
            <!-- ONE CHECK, TWO PASSES. It means "at least one enhancement pass
                 runs"; which of them is answered inside. It is NOT disabled when
                 the conversion engine is missing, because the denoise does not
                 need it — only that section is. -->
            <div class="nm-tab" [class.on]="tab() === 'enhance'" [class.run]="enhance()">
              <input type="checkbox" class="nm-tab-check"
                     aria-label="Run at least one enhancement pass over the sentences"
                     [checked]="enhance()"
                     title="Denoise the sentences, convert them through an RVC voice, or both"
                     (change)="onEnhanceToggled($any($event.target).checked)" />
              <button type="button" role="tab" class="nm-tab-name"
                      [attr.aria-selected]="tab() === 'enhance'"
                      (click)="tab.set('enhance')">Enhance</button>
            </div>
            <div class="nm-tab" [class.on]="tab() === 'assembly'" [class.run]="assemble()">
              <input type="checkbox" class="nm-tab-check"
                     aria-label="Combine the sentences into an M4B"
                     [checked]="assemble()"
                     title="Combine the sentences into an M4B"
                     (change)="assemble.set($any($event.target).checked)" />
              <button type="button" role="tab" class="nm-tab-name"
                      [attr.aria-selected]="tab() === 'assembly'"
                      (click)="tab.set('assembly')">Assembly</button>
            </div>
          </nav>

          @if (narrateLocked()) {
            <p class="nm-locked">{{ narrateLockedNote }}</p>
          }

          @if (stageRefusal(); as why) {
            <p class="nm-plan bad">{{ why }}</p>
          }

          <div class="nm-panel">

            <!-- ── Reading ──────────────────────────────────────────────── -->
            @if (tab() === 'tts') {
              @if (!narrate()) {
                <p class="nm-hint">
                  This run does not read the book — it works from the sentences already
                  rendered for it. Nothing on this tab affects it.
                </p>
              }

              <!-- A half-finished render of this book is on disk. Until this
                   block existed the queue silently resumed it, which is right
                   when it is the same book and wrong when it is not — Owen
                   re-exported an EPUB after new strikes and got the old
                   render's leftovers. -->
              @if (narrate() && resumable(); as cached) {
                <div class="nm-field nm-resume">
                  <label class="nm-label">There is a part-finished narration of this book</label>
                  <p class="nm-hint">
                    {{ cached.completedSentences | number }} of
                    {{ cached.totalSentences | number }} sentences were already rendered{{
                      cached.voice ? ', in ' + cached.voice : '' }}.
                  </p>
                  <!--
                    CARRYING ON MEANS CARRYING ON IN THAT VOICE, so the picker
                    opens on it (see loadCachedSentences) and this says what
                    changing it costs. The prep still refuses the carry-over by
                    name if the two disagree — a book half in one voice and half
                    in another is the outcome that rule exists to prevent — but
                    finding that out on the queue row is finding out late.
                  -->
                  @if (resumeChoice() === 'resume' && cached.voice) {
                    <p class="nm-hint">
                      Those sentences are kept and only the rest are read. Choosing another voice
                      here re-renders the whole book instead.
                    </p>
                  }
                  <div class="nm-choices">
                    <button type="button" class="nm-choice"
                            [class.on]="resumeChoice() === 'resume'"
                            (click)="resumeChoice.set('resume')">Carry on from there</button>
                    <button type="button" class="nm-choice"
                            [class.on]="resumeChoice() === 'fresh'"
                            (click)="resumeChoice.set('fresh')">Start over</button>
                  </div>
                  @if (resumeChoice() === 'fresh') {
                    <p class="nm-hint warn">
                      The rendered sentences are deleted and the book is read again from
                      the beginning. Choose this when the text has changed.
                    </p>
                  }
                </div>
              }

              <div class="nm-field">
                <label class="nm-label">Engine</label>
                <div class="nm-choices">
                  @for (eng of engines(); track eng.id) {
                    <button type="button" class="nm-choice"
                            [class.on]="engine() === eng.id"
                            [disabled]="!narrate()"
                            [title]="eng.statusText"
                            (click)="selectEngine(eng.id)">{{ eng.displayName }}</button>
                  }
                </div>
                <!--
                  WHOSE LIST THAT IS. With the servers' answer in hand these are
                  the engines the ANSWERING machines run; without it they are
                  what this build can render, which is a different statement and
                  is said as one. Never an empty strip with no sentence.
                -->
                @if (enginesUnconfirmed()) {
                  <span class="nm-hint warn">{{ enginesUnconfirmedNote }}</span>
                }
              </div>

              <div class="nm-field">
                <label class="nm-label">Voice</label>
                <desktop-select
                  [options]="voiceOptions()"
                  [disabled]="!narrate()"
                  [ngModel]="shownVoice()"
                  (ngModelChange)="onVoiceChosen($event)"
                  placeholder="Choose a voice"
                />
                <!--
                  THE SERVERS COULD NOT BE ASKED AT ALL. There is no catalog behind
                  the list any more (BF-16), so this is said rather than drawn as an
                  empty dropdown.
                -->
                @if (voicePickerError(); as err) {
                  <p class="nm-hint warn">{{ err }}</p>
                }
                <!--
                  WHICH MACHINES ARE MISSING FROM THAT LIST. Never silent: a
                  server that did not answer contributes no voices, so a voice
                  both machines serve reads as single-server and pins the book to
                  the one that answered. Owen's lock makes this a routing fact,
                  not a status line.
                -->
                @for (m of voiceServersMissing(); track m.server) {
                  <p class="nm-hint warn">{{ m.server }} — {{ m.why }}</p>
                }
                <!--
                  AND THAT LIST IS A SNAPSHOT. The servers are asked once, when
                  this dialog opens; a machine that wakes while it is up stays
                  in the warning above until somebody asks again. Saying WHEN
                  is what turns a stale list into a readable one — and the
                  button is the way out, so the person is not told to close and
                  re-open a dialog they have already filled in.
                -->
                @if (voiceAskedAt(); as asked) {
                  <p class="nm-hint nm-asof">
                    <span>Voices as of {{ asked }}</span>
                    <button type="button" class="nm-recheck"
                            [disabled]="voiceRechecking()"
                            (click)="recheckVoiceServers()">
                      {{ voiceRechecking() ? 'Asking…' : 'Re-check' }}
                    </button>
                  </p>
                }
              </div>

              <!--
                DRAMA 3 ANCHORS AND HISTORY CHUNKS (BF-28). Owen, 2026-12-16: "history
                gets a switch with 0/1/2/3, and anchor gets the same. default is 3
                anchors, 3 history chunks". Stated on every Drama 3 job, 0 and 0
                included: an unstated one is the server's own default.
              -->
              @if (engine() === 'drama3') {
                <div class="nm-field">
                  <label class="nm-label" id="nm-d3-anchors">Anchors</label>
                  <div class="nm-steps" role="group" aria-labelledby="nm-d3-anchors">
                    @for (n of drama3Steps; track n) {
                      <button type="button" class="nm-step" [class.on]="drama3Anchors() === n"
                              [attr.aria-pressed]="drama3Anchors() === n" [disabled]="!narrate()"
                              (click)="pickDrama3Anchors(n)">{{ n }}</button>
                    }
                  </div>
                  <p class="nm-hint">How many of the voice's real recordings of the narrator each chunk hears.</p>
                </div>
                <div class="nm-field">
                  <label class="nm-label" id="nm-d3-history">History chunks</label>
                  <div class="nm-steps" role="group" aria-labelledby="nm-d3-history">
                    @for (n of drama3Steps; track n) {
                      <button type="button" class="nm-step" [class.on]="drama3HistoryChunks() === n"
                              [attr.aria-pressed]="drama3HistoryChunks() === n" [disabled]="!narrate()"
                              (click)="pickDrama3HistoryChunks(n)">{{ n }}</button>
                    }
                  </div>
                  <p class="nm-hint">How many of the chunks just rendered each chunk hears after them. 0 and 0 renders every chunk on its own, fastest.</p>
                </div>
              }

              <div class="nm-field">
                <label class="nm-label">Speed: {{ speed() }}&times;</label>
                <input type="range" class="nm-slider" min="0.5" max="2" step="0.05"
                       [disabled]="!narrate()"
                       [value]="speed()" (input)="speed.set(+$any($event.target).value)" />
              </div>

              <!--
                THE WORKERS SLIDER IS GONE, and the copy beside it is why it had
                to be. "More workers render faster on CPU. A GPU run uses one"
                described a render this app performed itself, on this box, with
                a pool of local python workers. Every render now goes to a
                Crucible server, and the width is the SERVER's — MLX_RENDER_WIDTH
                on the Mac arm, HIGGS_MAX_NUM_SEQS on the CUDA one — decided by
                the machine that owns the card out of its own memory. A slider
                here could only have described somebody else's batch.

                parallelWorkers stays 1 in the run description (see the
                workers signal below), so nothing downstream changed with it.
              -->

              <!-- The sampling trio was the ENGINE's, not the dialog's, and both
                   engines this build renders in fix theirs inside the engine
                   class. The three sliders drew for XTTS alone and went with it
                   on 2026-09-05; what is left is the sentence saying so. -->
              <p class="nm-hint">
                {{ engineDisplayName() }} sets its own temperature, top-p and repetition
                penalty inside the engine, so there is nothing here to move.
              </p>
            }

            <!-- ── Enhance: two GPU passes, and their order ─────────────── -->
            @if (tab() === 'enhance') {
              @if (!enhance()) {
                <p class="nm-hint">
                  This run enhances nothing — it assembles the sentences as they were
                  rendered. Tick this tab's checkbox to run a pass; turning one on below
                  ticks it for you.
                </p>
              }

              <!-- ── Pass one: the denoise ──────────────────────────────
                   First because it is the recommended first pass and the one
                   that needs no choice beyond yes. -->
              <div class="nm-field nm-pass">
                <label class="nm-check">
                  <input type="checkbox" [checked]="finalDenoise()"
                         (change)="onDenoiseToggled($any($event.target).checked)" />
                  <span class="nm-pass-name">Denoise</span>
                </label>
                <span class="nm-hint">
                  Strips the faint hiss bed the voice model was trained on, once, over
                  the whole book — a roformer pass on the GPU, about as long as the
                  narration itself. Its result is kept in the session, so assembling the
                  book again does not pay for it twice.
                </span>
              </div>

              <!-- ── Pass two: the conversion ─────────────────────────── -->
              <div class="nm-field nm-pass">
                <label class="nm-check">
                  <input type="checkbox" [checked]="rvcEnabled()"
                         [disabled]="!rvcInstalled()"
                         [title]="rvcInstalled() ? '' : rvcUnavailableNote"
                         (change)="onRvcToggled($any($event.target).checked)" />
                  <span class="nm-pass-name">Voice conversion (RVC)</span>
                </label>
                <span class="nm-hint">
                  Re-renders every sentence through a second voice model, so the book is
                  read in that voice. Also GPU, also about a narration's worth of it.
                </span>
              </div>

              <!-- ── WHICH GOES FIRST, when both do ──────────────────────
                   Only asked when there are two passes to order. Owen's ruling:
                   both together stay allowed and the ORDER is the user's. The
                   default says WHY it is the default; the reverse is offered
                   without an argument for it, because it is a right rather than
                   a recommendation. -->
              @if (finalDenoise() && rvcEnabled()) {
                <div class="nm-field nm-order">
                  <label class="nm-label">Order</label>
                  <label class="nm-check">
                    <input type="radio" name="nm-enhance-order"
                           [checked]="enhancementOrder() === 'denoise-first'"
                           (change)="enhancementOrder.set('denoise-first')" />
                    <span>Denoise first, then convert <em>(recommended — noise degrades
                    conversion)</em></span>
                  </label>
                  <label class="nm-check">
                    <input type="radio" name="nm-enhance-order"
                           [checked]="enhancementOrder() === 'rvc-first'"
                           (change)="enhancementOrder.set('rvc-first')" />
                    <span>Convert first, then denoise</span>
                  </label>
                  <span class="nm-hint">
                    The conversion reads pitch and content out of whatever it is handed,
                    and noise corrupts that reading; the denoise is measured to leave
                    already-clean audio unchanged. So denoising first cannot make the
                    conversion worse, which is why it is the default — not because the
                    other order is wrong.
                  </span>
                </div>
              }

              @if (!rvcInstalled()) {
                <p class="nm-hint">{{ rvcUnavailableNote }}</p>
              } @else {
                <!-- The preset picker leads, because a preset is a VOICE PAIR
                     and not a set of rates: it carries the reading voice and the
                     conversion voice that were auditioned together. -->
                <div class="nm-field">
                  <label class="nm-label">Preset</label>
                  <desktop-select
                    [options]="presetOptions()"
                    [ngModel]="activePresetId()"
                    (ngModelChange)="applyPreset($event)"
                  />
                  <span class="nm-hint">
                    A preset sets the reading voice and the conversion together — the pair
                    was chosen by ear, and half of one is not a tuning anybody tested.
                  </span>
                </div>

                <div class="nm-field nm-saverow">
                  @if (namingPreset()) {
                    <input type="text" class="nm-text" placeholder="Name this preset"
                           [value]="presetName()"
                           (input)="presetName.set($any($event.target).value)" />
                    <button type="button" class="nm-choice" [disabled]="!presetName().trim()"
                            (click)="savePreset()">Save</button>
                    <button type="button" class="nm-choice"
                            (click)="namingPreset.set(false)">Cancel</button>
                  } @else {
                    <button type="button" class="nm-choice"
                            (click)="namingPreset.set(true)">Save these as a preset…</button>
                  }
                </div>

                <div class="nm-field">
                  <label class="nm-label">Conversion voice</label>
                  <desktop-select
                    [options]="rvcVoiceOptions()"
                    [disabled]="!rvcEnabled()"
                    [ngModel]="rvcVoiceId()"
                    (ngModelChange)="rvcVoiceId.set($event)"
                  />
                </div>

                <div class="nm-field">
                  <label class="nm-label">Pitch extraction</label>
                  <div class="nm-choices">
                    <button type="button" class="nm-choice" [class.on]="rvcF0Method() === ''"
                            [disabled]="!rvcEnabled()"
                            (click)="rvcF0Method.set('')">Engine default</button>
                    @for (m of f0Methods; track m.value) {
                      <button type="button" class="nm-choice"
                              [class.on]="rvcF0Method() === m.value"
                              [disabled]="!rvcEnabled()"
                              (click)="rvcF0Method.set(m.value)">{{ m.label }}</button>
                    }
                  </div>
                  <span class="nm-hint">
                    Engine default leaves the choice to the converter. Which method suits a
                    pair of voices is decided by ear — there is no rule.
                  </span>
                </div>

                <div class="nm-field">
                  <label class="nm-label">
                    Hop length: {{ rvcHopLength() === 0 ? 'engine default' : rvcHopLength() }}
                  </label>
                  <input type="range" class="nm-slider" min="0" max="512" step="32"
                         [disabled]="!rvcEnabled() || !hopApplies()"
                         [value]="rvcHopLength()"
                         (input)="rvcHopLength.set(+$any($event.target).value)" />
                  <span class="nm-hint">
                    @if (hopApplies()) {
                      Analysis interval for the CREPE pitch tracker. 0 leaves it to the engine.
                    } @else {
                      Only CREPE reads this — RMVPE ignores it entirely, so it is off while
                      the method above is not a CREPE.
                    }
                  </span>
                </div>

                <div class="nm-field">
                  <label class="nm-label">Pitch shift: {{ rvcNSemitones() }} semitones</label>
                  <input type="range" class="nm-slider" min="-24" max="12" step="1"
                         [disabled]="!rvcEnabled()"
                         [value]="rvcNSemitones()"
                         (input)="rvcNSemitones.set(+$any($event.target).value)" />
                </div>

                <div class="nm-field">
                  <label class="nm-label">Index rate: {{ rvcIndexRate() }}</label>
                  <input type="range" class="nm-slider" min="0" max="1" step="0.05"
                         [disabled]="!rvcEnabled()"
                         [value]="rvcIndexRate()"
                         (input)="rvcIndexRate.set(+$any($event.target).value)" />
                  <span class="nm-hint">How far the conversion leans on the model's timbre index.</span>
                </div>

                <div class="nm-field">
                  <label class="nm-label">
                    Consonant protection: {{ protectLabel() }}
                  </label>
                  <input type="range" class="nm-slider" min="0" max="0.5" step="0.05"
                         [disabled]="!rvcEnabled()"
                         [value]="rvcProtectRate()"
                         (input)="rvcProtectRate.set(+$any($event.target).value)" />
                  <!-- LABELLED THE WAY THE ENGINE BEHAVES, not the way its own help
                       text reads: urvc gates the whole block on "protect < 0.5",
                       so the scale runs backwards from every doc. -->
                  <span class="nm-hint">
                    Lower protects MORE of the original consonants and breaths; 0.5 turns
                    protection off entirely.
                    @if (rvcIndexRate() === 0) {
                      <strong> It does nothing at index rate 0 — raise the index rate for
                      this to have any effect.</strong>
                    }
                  </span>
                </div>
              }
            }

            <!-- ── Assembly ─────────────────────────────────────────────── -->
            @if (tab() === 'assembly') {
              <!-- THE ALIGN CHECKBOX IS GONE (Owen, 2026-09-08): "remove the
                   align the narration checkbox. lets just have it permanently do
                   it that way. if the user wants an exact alignment they can hit
                   generate sentences on the bookforge library."

                   It stood here for a day, ticked by default, with a CPU/GPU
                   picker beside it. What it bought was a MEASURED sentence
                   transcript; what it cost was a two-hour CPU align holding the
                   assembly's second CPU slot after the m4b was already written,
                   which read as a frozen 99 % row. "That way" is the
                   proportional estimate assembly writes for itself — each
                   chunk's real audio span split among its sentences by character
                   count — and the measurement is the library's "Generate
                   sentences" button. -->
              @if (!assemble()) {
                <p class="nm-hint">
                  This run does not assemble an audiobook, so nothing else on this tab
                  affects it.
                </p>
              }
              <!-- THE DENOISE IS NOT HERE ANY MORE (Owen, 2026-08-29): it is an
                   hour of GPU over the book, which is not the kind of thing an
                   assembly checkbox should look like. It lives on the Enhance
                   tab beside the conversion, where both GPU passes are chosen and
                   ordered together. De-ring left in step 8 (2026-11-05): it was an
                   Orpheus voice's filter, and Orpheus is retired. -->

              <!-- THE VIDEO, made FROM the m4b this tab produces.
                   The one capability the Process wizard had that lives nowhere
                   else, ported here when that page was erased. It is drawn on
                   this tab because it is a second OUTPUT of the assembly, not a
                   stage of its own: without an assembly there is no file to
                   render a video from, which is why it is refused rather than
                   silently dropped when Assembly is unchecked. -->
              <div class="nm-field">
                <label class="nm-check">
                  <input type="checkbox" [checked]="video()" [disabled]="!assemble()"
                         (change)="video.set($any($event.target).checked)" />
                  <span>Also produce a video</span>
                </label>
                <span class="nm-hint">
                  An MP4 of the finished audiobook with its subtitles burned in, made
                  after the M4B and beside it.
                </span>
              </div>

              @if (video()) {
                <div class="nm-field">
                  <label class="nm-label">Video resolution</label>
                  <div class="nm-choices">
                    @for (r of videoResolutions; track r.value) {
                      <button type="button" class="nm-choice"
                              [class.on]="videoResolution() === r.value"
                              [disabled]="!assemble()"
                              [title]="r.pixels"
                              (click)="videoResolution.set(r.value)">{{ r.label }}</button>
                    }
                  </div>
                </div>
              }

              <!-- ALWAYS DRAWN, unlike the sentence gap below it. The silence
                   between chapters is a property of the BOOK, not of the voice,
                   so no provenance has to resolve it and every engine gets the
                   field. -->
              <div class="nm-field">
                <label class="nm-label">Silence between chapters: {{ chapterGap() }}s</label>
                <input type="range" class="nm-slider" min="0" [max]="maxChapterGap" step="0.5"
                       [disabled]="!assemble()"
                       [value]="chapterGap()"
                       (input)="onChapterGapInput(+$any($event.target).value)" />
                <span class="nm-hint">
                  @if (chapterGap() === 0) {
                    Chapters run straight into one another, as they did before this control existed.
                  } @else {
                    Added after every chapter but the last, so the move from one to the next is audible.
                  }
                </span>
              </div>

            }
          </div>

          @if (error(); as e) { <div class="nm-err">{{ e }}</div> }
        }

        <div class="nm-actions">
          <button type="button" class="nm-btn" (click)="onCancel()">Cancel</button>
          <button type="button" class="nm-btn primary"
                  [disabled]="submitDisabled()"
                  (click)="onSubmit()">{{ submitting() ? 'Adding…' : 'Add to queue' }}</button>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .nm-backdrop {
      position: fixed; inset: 0; z-index: 400;
      background: rgba(0,0,0,0.5);
      display: flex; align-items: center; justify-content: center; padding: 24px;
    }
    .nm-modal {
      width: min(620px, 100%); max-height: 88vh;
      display: flex; flex-direction: column;
      background: var(--bg-surface, var(--bg-elevated)); color: var(--text-primary);
      border: 1px solid var(--border-default, rgba(255,255,255,0.12));
      border-radius: 12px; padding: 20px 22px 16px;
      box-shadow: 0 12px 40px rgba(0,0,0,0.4);
    }
    .nm-head { display: flex; flex-direction: column; gap: 10px; }
    .nm-title { margin: 0; font-size: 1.05rem; font-weight: 700; }
    /* The document this run is about. A row of its own, because it is the one
       fact the dialog exists to be unambiguous about. */
    .nm-file {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 10px; border-radius: 8px;
      background: var(--bg-base); border: 1px solid var(--border-default, rgba(255,255,255,0.1));
    }
    .nm-file-icon { font-size: 0.95rem; }
    .nm-file-name {
      font-size: 0.84rem; font-weight: 600;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }

    /* One plain sentence, drawn only to refuse a plan that is not a run. */
    .nm-plan {
      margin: 12px 0 0; padding: 9px 11px; border-radius: 8px;
      font-size: 0.76rem; line-height: 1.5;
      background: var(--bg-base); color: var(--text-secondary);
      border-left: 3px solid var(--accent-primary, #06b6d4);
    }
    .nm-plan.bad { border-left-color: var(--accent-danger, #ef4444); color: var(--text-primary); }

    /* The strip sits at the top because it is the run plan, not navigation:
       what is CHECKED here is what will happen, and the checks are drawn at
       equal weight so all three read at a glance. */
    .nm-tabs {
      display: flex; gap: 2px; margin-top: 16px;
      border-bottom: 1px solid var(--border-default, rgba(255,255,255,0.12));
    }
    .nm-tab {
      display: flex; align-items: center; gap: 7px;
      padding: 7px 12px 8px; border-bottom: 2px solid transparent;
      margin-bottom: -1px; border-radius: 7px 7px 0 0;
    }
    /* CHECKED, not selected: a tab whose stage runs is tinted whether or not it
       is the tab on show, so the plan survives looking at another tab. */
    .nm-tab.run { background: var(--selected-bg-muted, rgba(6,182,212,0.1)); }
    .nm-tab.on { border-bottom-color: var(--accent-primary, #06b6d4); }
    .nm-tab-check { margin: 0; cursor: pointer; accent-color: var(--accent-primary, #06b6d4); }
    .nm-tab-check:disabled { cursor: not-allowed; opacity: 0.4; }
    .nm-tab-name {
      padding: 0; border: none; background: none; cursor: pointer;
      font-family: inherit; font-size: 0.78rem; font-weight: 600;
      color: var(--text-tertiary);
    }
    .nm-tab-name:hover:not(:disabled) { color: var(--text-secondary); }
    .nm-tab.on .nm-tab-name { color: var(--text-primary); }
    .nm-tab-name:disabled { cursor: not-allowed; opacity: 0.45; }
    /* The locked Reading tab says WHY in a line of its own: a disabled control
       whose reason lives in a tooltip is a reason nobody reads. */
    .nm-locked {
      margin: 10px 0 0; padding: 8px 11px; border-radius: 8px;
      font-size: 0.74rem; line-height: 1.5;
      background: var(--bg-base); color: var(--text-secondary);
      border-left: 3px solid var(--border-subtle, rgba(128,128,128,0.4));
    }

    /* The tabs' shared body scrolls; the stage row, the sentence and the buttons
       stay put, so the run's shape is readable whatever tab is open. */
    .nm-panel { flex: 1 1 auto; overflow-y: auto; padding: 4px 2px 0; min-height: 210px; }

    .nm-field { margin-top: 14px; display: flex; flex-direction: column; gap: 6px; }
    .nm-field:first-child { margin-top: 8px; }
    .nm-label { font-size: 0.78rem; font-weight: 600; }
    .nm-hint { font-size: 0.72rem; color: var(--text-secondary); line-height: 1.45; margin: 0; }
    .nm-steps {
      display: inline-flex; align-self: flex-start; overflow: hidden;
      border: 1px solid var(--border-default); border-radius: 7px; background: var(--bg-surface);
    }
    .nm-step {
      font-family: inherit; font-size: 0.75rem; font-weight: 600; min-width: 34px; padding: 4px 10px;
      border: 0; background: transparent; color: var(--text-muted); cursor: pointer;
    }
    .nm-step + .nm-step { border-left: 1px solid var(--border-default); }
    .nm-step:hover:not(:disabled) { color: var(--text-primary); }
    .nm-step:disabled { cursor: default; opacity: 0.55; }
    .nm-step.on { background: var(--accent-subtle); color: var(--accent); }
    .nm-step:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    /* Start over deletes rendered audio, so it says so in a colour that
       is not the same grey as every other hint in the dialog. */
    .nm-hint.warn { color: var(--warning, #f59e0b); }
    /* The voice list's timestamp and its way out. Quiet — it is a fact about
       the list, not a warning about it — and on one line with the button, so
       "as of 9:41" and "Re-check" read as one sentence rather than as a status
       followed by an unrelated control. */
    .nm-asof { display: flex; align-items: baseline; gap: 8px; margin-top: 4px; }
    .nm-recheck {
      background: none; border: none; padding: 0; cursor: pointer;
      font: inherit; color: var(--accent, #f97316); text-decoration: underline;
    }
    .nm-recheck:disabled { cursor: default; opacity: 0.6; text-decoration: none; }
    .nm-resume {
      padding: 10px 12px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.28));
      border-radius: 8px; background: rgba(128,128,128,0.06);
    }
    .nm-check { display: flex; align-items: center; gap: 7px; font-size: 0.8rem; cursor: pointer; }
    /* Two GPU passes on one page, each in a box of its own so neither reads as a
       sub-option of the other — they are siblings, and the user usually wants
       one of them. */
    .nm-pass {
      padding: 10px 12px; border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(128,128,128,0.28));
      background: rgba(128,128,128,0.06);
    }
    .nm-pass-name { font-weight: 600; }
    /* The order question only exists when both passes do, so it is drawn as part
       of the pair rather than as a third setting. */
    .nm-order {
      padding: 10px 12px; border-radius: 8px;
      border: 1px solid var(--accent-primary, #06b6d4);
      background: var(--selected-bg-muted, rgba(6,182,212,0.08));
    }
    .nm-order .nm-check { align-items: flex-start; line-height: 1.45; }
    .nm-order em { font-style: normal; color: var(--text-secondary); }
    .nm-choices { display: flex; flex-wrap: wrap; gap: 6px; }
    .nm-choice {
      padding: 6px 12px; border-radius: 7px; font-size: 0.78rem; cursor: pointer;
      font-family: inherit;
      border: 1px solid var(--border-default, rgba(255,255,255,0.12));
      background: var(--bg-base); color: var(--text-primary);
    }
    .nm-choice.on { border-color: var(--accent-primary, #06b6d4); font-weight: 600; }
    .nm-choice:disabled { opacity: 0.4; cursor: not-allowed; }
    .nm-saverow { flex-direction: row; align-items: center; gap: 6px; }
    .nm-text {
      flex: 1 1 auto; padding: 6px 9px; border-radius: 7px; font-family: inherit;
      font-size: 0.78rem;
      border: 1px solid var(--border-input, var(--border-default, rgba(255,255,255,0.12)));
      background: var(--bg-input, var(--bg-base)); color: var(--text-primary);
    }
    .nm-slider { width: 100%; }
    .nm-slider:disabled { opacity: 0.4; }
    .nm-err {
      margin-top: 12px; font-size: 0.78rem; color: var(--error-text, #ef4444); line-height: 1.45;
    }
    .nm-actions {
      display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px;
      padding-top: 14px; border-top: 1px solid var(--border-subtle, rgba(128,128,128,0.24));
    }
    .nm-btn {
      padding: 7px 14px; border-radius: 7px; font-size: 0.8rem; cursor: pointer;
      font-family: inherit;
      border: 1px solid var(--border-default, rgba(255,255,255,0.12));
      background: var(--bg-base); color: var(--text-primary);
    }
    .nm-btn.primary {
      border-color: var(--accent-primary, #06b6d4);
      background: var(--accent-primary, #06b6d4); color: #06121a; font-weight: 600;
    }
    .nm-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  `],
})
export class NarrationModalComponent {
  private readonly settings = inject(SettingsService);
  private readonly library = inject(LibraryService);
  private readonly components = inject(ComponentService);
  /* `workerCfg` went with the Workers slider (2026-09-19) — it answered
     whether a LOCAL worker pool was enabled, and there is no local pool. */
  private readonly electron = inject(ElectronService);
  private readonly queue = inject(QueueService);
  private readonly voices = inject(NarrationVoicesService);

  /**
   * THE file this run is about — the path the button carried.
   *
   * `required` because a dialog with nothing to narrate is not a state this
   * component has: the button that opens it is on a line that names a document.
   */
  readonly epubPath = input.required<string>();
  /**
   * WHICH VERSION of the book that file is — the other half of its identity.
   *
   * Owen, 2026-08-10: "if the user wants to process a specific TTS document then
   * they click the process button next to it. no ambiguity, no confusion." The
   * row the button is on IS a version of this book and carries its id; nothing
   * on this side could work it out, and a run that guessed would be filed
   * against the wrong edition.
   */
  readonly variantId = input.required<string>();
  readonly projectDir = input.required<string>();
  readonly title = input<string>('');
  readonly author = input<string>('');
  readonly year = input<string>('');
  readonly coverPath = input<string>('');
  readonly outputFilename = input<string>('');
  readonly isArticle = input<boolean>(false);
  /**
   * THE EXPORT THIS RUN READS HAS NOT LANDED — see `NarrateTarget.pending`. The
   * run is chained under the named landing step, no file is probed, and the
   * cleanup answer is Foundry's for the position.
   */
  readonly pending = input<{ jobId: string; stepId: string; cleaned: boolean } | undefined>(undefined);
  /** Where the run hangs on Foundry's tree, from a Foundry press (shared/queue/narrate-target.ts). */
  readonly treeParent = input<{ projectDir: string; parentStepId: string } | undefined>(undefined);
  /**
   * WHICH DOOR opened this — see `NarrationEntryContext`.
   *
   * `required` and never defaulted: it decides whether this run is allowed to
   * read the book at all, and a door that forgot to say would silently get the
   * one this input happened to be written with.
   */
  readonly context = input.required<NarrationEntryContext>();
  readonly cancelled = output<void>();
  /** Rows are in the queue. The host closes and tells the user where to watch. */
  readonly queued = output<void>();

  readonly f0Methods = F0_METHODS;
  readonly rvcUnavailableNote =
    'The voice-conversion engine is not installed, so this run cannot re-render the '
    + 'sentences through another voice. Install it under Settings → Add-ons.';

  /**
   * The engines that can be chosen right now — WHAT THE MACHINES RUN.
   *
   * ── The defect this replaced ─────────────────────────────────────────────
   *
   * It was `selectableEngines((id) => this.components.isInstalled(id))`: an
   * engine appeared only if ITS COMPONENT WAS INSTALLED ON THIS BOX. Every
   * render goes to a Crucible server, so that was BookForge deciding from its
   * own disk about another machine's card — the same shape as the Device
   * control cut on 2026-09-19, and the same shape the voice list had before
   * `voice-inventory.ts` (a catalog answering a question about a machine).
   *
   * So the list is the intersection of what this build can RENDER
   * (`narrationEngineOrder()` — one array, the retirement is that array) with
   * what the answering servers SERVE (`VoicePickerDto.engines`, derived from
   * each server's `/v1/voices` rows). An engine no answering machine runs is
   * not an option; an engine a machine runs that this build retired is not one
   * either, and `assertRunnableTtsEngine` would refuse it anyway.
   *
   * ── When nobody answered ─────────────────────────────────────────────────
   *
   * The catalog's own list, with `enginesUnconfirmed` saying so beside it. An
   * empty strip with no sentence would be the worst of the three: nothing to
   * press and nothing explaining why. The servers' answer is also EMPTY until
   * the tailnet round trip lands, which is a state this passes through on every
   * open — so an empty `engines` is read the same way as an absent picker.
   */
  readonly engines = computed(() => {
    const catalog = narrationEngineOrder().map((id) => TTS_ENGINES[id]);
    const served = this.voices.voicePicker()?.engines ?? [];
    if (served.length === 0) return catalog;
    return catalog.filter((caps) => served.includes(caps.id));
  });

  /** True while the strip is the catalog's list rather than the machines'. */
  readonly enginesUnconfirmed = computed(() => (this.voices.voicePicker()?.engines ?? []).length === 0);

  readonly enginesUnconfirmedNote =
    'No Crucible server has said which engines it runs, so this is what BookForge can render '
    + 'rather than what the machines serve.';

  // ── Seeded from Pipeline Defaults ─────────────────────────────────────────
  //
  // Read ONCE, at construction, rather than through a computed: these are the
  // run's settings from here on, and a defaults change while the dialog is open
  // must not silently move a control the user has already set.
  private readonly defaults = this.settings.getPipelineDefaults();

  /**
   * The run plan each door opens with — the ONE statement of both.
   *
   * The cache door's plan is "assemble what is there": reading is locked off
   * (it is what the door means), and enhancement starts OFF because an hour of
   * GPU is a thing the user asks for by checking it, not something a press on a
   * folder icon should have already decided.
   */
  private entryPlan(context: NarrationEntryContext): {
    tab: NarrationTab; narrate: boolean; enhance: boolean;
    denoise: boolean; convert: boolean; assemble: boolean;
  } {
    /*
     * THE STAGE AND ITS PASSES ARE STATED TOGETHER, because a plan that set one
     * without the other could open with a pass ticked inside an unticked stage —
     * a screen that says two things about whether the conversion runs.
     *
     * The saved default is about the CONVERSION, which is one of the two passes,
     * so it answers both: whether that pass is on, and therefore whether the
     * stage is. The denoise starts off in both doors — it is GPU hours, and a
     * run nobody asked to denoise must not.
     */
    return context === 'cache'
      ? {
          tab: 'assembly', narrate: false,
          enhance: false, denoise: false, convert: false, assemble: true,
        }
      : {
          tab: 'tts', narrate: true,
          enhance: this.defaults.rvcEnhancementEnabled,
          denoise: false,
          convert: this.defaults.rvcEnhancementEnabled,
          assemble: true,
        };
  }

  /*
   * Constructed with the DOCUMENT door's plan because a required input cannot
   * be read from a field initialiser — the effect in the constructor re-seeds
   * these from the real door the moment it can, and again if a second press
   * replaces the target (Foundry's Narrate, while this is already open).
   */
  private readonly openingPlan = this.entryPlan('document');

  readonly tab = signal<NarrationTab>(this.openingPlan.tab);

  readonly narrate = signal(this.openingPlan.narrate);
  /** THE STAGE: at least one enhancement pass runs. Which ones is `finalDenoise`
   *  and `rvcEnabled` below — see the header. */
  readonly enhance = signal(this.openingPlan.enhance);
  readonly assemble = signal(this.openingPlan.assemble);

  readonly engine = signal<TTSEngine>(this.defaults.ttsEngine);
  readonly voice = signal<string>(this.defaults.ttsVoice);
  /**
   * The voice on screen is the USER'S choice, not a pre-fill.
   *
   * `loadCachedSentences` opens the picker on the voice a part-finished render
   * was made in — carrying on is carrying on in that voice — and it arrives
   * asynchronously, after the servers answer. So it must never land on top of a
   * voice somebody has already picked, and this is what says which it is.
   */
  private readonly voiceChosen = signal(false);
  readonly speed = signal(this.defaults.ttsSpeed);
  /** Drama 3 only: anchors and history chunks each chunk is fed (BF-28). A saved value that is not a step is the default. */
  readonly drama3Steps = DRAMA3_CONTEXT_STEPS;
  readonly drama3Anchors = signal<Drama3ContextStep>(
    isDrama3ContextStep(this.defaults.drama3Anchors) ? this.defaults.drama3Anchors : DEFAULT_DRAMA3_CONTEXT.anchors);
  readonly drama3HistoryChunks = signal<Drama3ContextStep>(
    isDrama3ContextStep(this.defaults.drama3HistoryChunks)
      ? this.defaults.drama3HistoryChunks : DEFAULT_DRAMA3_CONTEXT.historyChunks);
  /*
   * A click on either switch is saved at once, not only when the run is queued: the next dialog opens on the
   * last pick even when this one was closed without narrating. Owen, 2026-12-17: "if i pick 0/0 then next time
   * it should have 0/0 highlighted". Settings live per machine, so the Mac and the PC each keep their own.
   */
  pickDrama3Anchors(n: Drama3ContextStep): void {
    this.drama3Anchors.set(n);
    this.settings.updatePipelineDefaults({ drama3Anchors: n });
  }
  pickDrama3HistoryChunks(n: Drama3ContextStep): void {
    this.drama3HistoryChunks.set(n);
    this.settings.updatePipelineDefaults({ drama3HistoryChunks: n });
  }
  /*
   * ONE, ALWAYS, AND NO LONGER A CONTROL — see the Reading tab's comment where
   * the slider was. The render's batch width belongs to the machine holding the
   * card; this number only ever sized a local python pool. It is still STATED,
   * because `NarrationTtsConfig.parallelWorkers` is a required field on the run
   * description and a run that did not say would be a second answer to how many.
   *
   * THE DEVICE SIGNAL WENT WITH IT (Owen, 2026-09-19: *"we don't need device as
   * an option — that's decided by crucible configuration. we can just cut it. it
   * will always be auto"*). `crucible/render.ts` never read it; the bridge
   * resolved it from THIS box's hardware for a render happening elsewhere, so
   * choosing GPU on a machine without the local CUDA pack REFUSED a render that
   * a CUDA server would have run.
   */
  readonly workers = signal(1);

  /**
   * PASS ONE of the enhancement stage — the roformer denoise.
   *
   * It was an Assembly-tab checkbox until 2026-08-29. Same signal, same default
   * (off — it is GPU hours, and a run nobody asked to denoise must not), drawn
   * on the Enhance tab beside the pass it is ordered against.
   */
  readonly finalDenoise = signal(this.openingPlan.denoise);
  /**
   * PASS TWO — the voice conversion. Seeded from Pipeline Defaults through the
   * same entry plan the stage flag is, because they are the same saved answer
   * read twice: one says whether the stage happens, the other which pass it is.
   */
  readonly rvcEnabled = signal(this.openingPlan.convert);
  /**
   * WHICH PASS GOES FIRST when both run. Only read then — with one pass there is
   * no order — and it opens on the recommendation.
   */
  readonly enhancementOrder = signal<NarrationEnhancementOrder>('denoise-first');

  /**
   * A video beside the M4B — seeded from Pipeline Defaults, as the wizard's
   * own check was (`generateVideo`).
   *
   * The RESOLUTION is per-run and starts where the wizard's did. Settings has
   * no field for it, and inventing one here would be this dialog answering a
   * question nobody has asked it yet.
   */
  readonly video = signal(this.defaults.generateVideo);
  readonly videoResolution = signal<VideoResolution>('720p');
  readonly videoResolutions = VIDEO_RESOLUTIONS;

  readonly rvcVoiceId = signal(this.defaults.rvcEnhancementVoiceId);
  readonly rvcIndexRate = signal(this.defaults.rvcEnhancementIndexRate);
  readonly rvcProtectRate = signal(this.defaults.rvcEnhancementProtectRate);
  readonly rvcNSemitones = signal(this.defaults.rvcEnhancementNSemitones);
  /**
   * '' IS "let the converter choose" and is a real answer, not a blank.
   *
   * The two engine-default settings are spelled as a sentinel here rather than
   * as `string | undefined` because they are bound to button groups, where the
   * "no choice" option has to be as clickable as the others — a control you can
   * only leave alone is not a control. They are turned back into absence at
   * submission, which is the only shape the run description accepts.
   */
  readonly rvcF0Method = signal<string>(this.defaults.rvcEnhancementF0Method ?? '');
  /** 0 is the same sentinel for the hop; the engine's own range starts at 1. */
  readonly rvcHopLength = signal<number>(this.defaults.rvcEnhancementHopLength ?? 0);

  readonly submitting = signal(false);
  /** The refusal from the last submission, the builder's or main's, verbatim. */
  readonly error = signal<string | null>(null);

  readonly namingPreset = signal(false);
  readonly presetName = signal('');

  /**
   * The sentences this project already has, or null. Looked up when the dialog
   * opens, from the SAME call the cache-only queue steps make.
   *
   * A failure to look it up leaves this null and the cache-only stages refused
   * with a sentence — which is the safe way to be wrong about a question whose
   * true answer would authorise spending GPU on files nobody has seen.
   */
  readonly cachedSentences = signal<CachedSentences | null>(null);

  /** Only a PART-finished render is something to resume; a complete one is not. */
  readonly resumable = computed(() => {
    const cached = this.cachedSentences();
    return cached !== null && !cached.complete ? cached : null;
  });

  /**
   * Carry on, or start over. Defaults to carrying on — the cached sentences are
   * hours of GPU, and the case where they are stale is the one the user knows
   * about and can say so.
   */
  readonly resumeChoice = signal<'resume' | 'fresh'>('resume');

  /**
   * ── The silence between chapters ─────────────────────────────────────────
   *
   * Owen, 2026-09-09: *"can we artificially insert 3 seconds of silence at the
   * end of every chapter so its easier to tell when it moves from one to the
   * next"*. It opens at BookForge's default and is SENT EVERY TIME — there is
   * nothing behind it for absence to defer to, so a run that did not say would
   * only be taking the same default one layer down, and stating it keeps the
   * queue row a full description of the book it makes.
   */
  readonly chapterGap = signal(DEFAULT_CHAPTER_GAP);
  readonly maxChapterGap = MAX_CHAPTER_GAP;


  constructor() {
    /*
     * THE SERVERS' OWN ANSWER, asked EVERY time this modal opens (BF-16: the only voice list).
     *
     * Deliberately not deduped: one `GET /v1/voices` per enabled Crucible
     * server. The answer changes when a machine wakes, when a server is switched
     * on and when a voice is pulled, so a per-app cache would go stale in exactly
     * the situations the operator opened the modal to act on.
     *
     * Not awaited. The rest of the dialog draws at once; the voice list fills
     * when the machines answer, and says so if they cannot be asked.
     */
    void this.voices.loadVoicePicker();
    /*
     * THE ADD-ON LIST, for the box that is disabled without one — the voice
     * conversion. (The Align box was the other, until Owen removed it on
     * 2026-09-08.) Deduped inside the service (`ensureLoaded`), so a dialog
     * opened in a window that has already asked costs nothing, and a window that
     * has NOT asked no longer draws that box greyed out on a machine that has
     * the engine.
     */
    void this.components.ensureLoaded();

    /*
     * THE DOOR SETS THE PLAN.
     *
     * Re-run rather than read once, because this dialog outlives one press: the
     * host keeps it mounted while `target()` is non-null, so a Narrate pressed
     * in Foundry while a cache-only run is on screen would otherwise inherit
     * the previous door's locked Reading tab.
     */
    effect(() => {
      const plan = this.entryPlan(this.context());
      this.tab.set(plan.tab);
      this.narrate.set(plan.narrate);
      this.enhance.set(plan.enhance);
      this.finalDenoise.set(plan.denoise);
      this.rvcEnabled.set(plan.convert);
      this.assemble.set(plan.assemble);
    });

    effect(() => {
      const dir = this.projectDir();
      this.cachedSentences.set(null);
      this.resumeChoice.set('resume');
      // A new book is a new question about the voice, so the pre-fill is armed
      // again — see `voiceChosen`.
      this.voiceChosen.set(false);
      if (!dir) return;
      void this.loadCachedSentences(dir);
    });
  }

  onChapterGapInput(value: number): void {
    this.chapterGap.set(value);
  }

  /**
   * THE VOICE THIS RUN RECORDS: the Crucible id, and its identity when the servers' answer names one.
   *
   * Resolved against the offer, so a bare id from a saved default records the identity of the one
   * voice the servers list under it. With no answer from the servers the choice is read as it stands:
   * a picker key still carries its identity; a bare id carries none, and the queue places it by id
   * alone (Owen's ruling 7). `stageRefusal` has already refused an id the servers do not list.
   */
  readonly chosenVoice = computed(() => {
    const resolved = resolveVoiceChoice(this.offer(), this.voice());
    if (resolved.kind === 'voice') return { voice: resolved.row.voice, identity: resolved.row.identity };
    return readVoiceChoice(this.voice());
  });

  /** The user picked a voice — see {@link voiceChosen}. */
  onVoiceChosen(value: string): void {
    this.voice.set(value);
    this.voiceChosen.set(true);
  }

  // ── The Enhance stage and its two passes ──────────────────────────────────
  //
  // Three handlers rather than three `.set`s, because the stage check and the
  // pass checks say different things about each other and neither direction is
  // symmetrical. Written out here rather than as effects: an effect that moved a
  // check the user did not touch would be the bouncing control this dialog
  // refuses to have.

  /**
   * The TAB's own check — "at least one enhancement pass runs".
   *
   * Checking it with neither pass on turns the DENOISE on, because that is the
   * pass with nothing left to answer: the conversion needs a voice, and a check
   * that silently picked one would be this dialog choosing a tuning.
   *
   * Unchecking stops both and ERASES NEITHER. Checking is not selecting, so a
   * conversion tuned by ear survives being turned off and on again — the stage
   * flag is what the run reads, and the settings are still there under it.
   */
  onEnhanceToggled(on: boolean): void {
    this.enhance.set(on);
    if (on && !this.finalDenoise() && !this.rvcEnabled()) this.finalDenoise.set(true);
  }

  /**
   * A PASS's own check. Turning either on ticks the stage — asking for the pass
   * is asking for it to run, and leaving the tab unchecked afterwards would be a
   * setting that quietly does nothing.
   *
   * Turning the LAST one off unchecks the stage, for the same reason in reverse:
   * a checked tab with no pass behind it is a refusal waiting to happen, and the
   * user has just said which of the two things they meant.
   */
  onDenoiseToggled(on: boolean): void {
    this.finalDenoise.set(on);
    this.syncEnhanceStage(on);
  }

  onRvcToggled(on: boolean): void {
    this.rvcEnabled.set(on);
    this.syncEnhanceStage(on);
  }

  private syncEnhanceStage(turnedOn: boolean): void {
    if (turnedOn) { this.enhance.set(true); return; }
    if (!this.finalDenoise() && !this.rvcEnabled()) this.enhance.set(false);
  }

  /**
   * Ask main what this project has rendered, and what gap its session implies.
   *
   * Silent on failure: both answers are OFFERS. Without the first the
   * cache-only stages stay refused (with a sentence saying why), and without
   * the second the gap field is simply not drawn, which is exactly what a
   * non-Orpheus session gets anyway.
   */
  private async loadCachedSentences(dir: string): Promise<void> {
    const bridge = (window as unknown as {
      electron?: {
        reassembly?: {
          getBfpSession?: (d: string) => Promise<{
            success: boolean;
            data?: {
              processDir?: string;
              totalSentences?: number;
              completedSentences?: number;
              metadata?: { language?: string };
              provenance?: { voice?: string };
            } | null;
          }>;
        };
      };
    }).electron;
    const ask = bridge?.reassembly?.getBfpSession;
    if (!ask) return;
    try {
      const res = await ask(dir);
      if (this.projectDir() !== dir) return;   // the dialog moved on
      const data = res.success ? res.data : null;
      if (!data || !data.processDir || !data.totalSentences) return;
      const completed = data.completedSentences ?? 0;
      this.cachedSentences.set({
        processDir: data.processDir,
        language: data.metadata?.language ?? 'en',
        completedSentences: completed,
        totalSentences: data.totalSentences,
        complete: completed >= data.totalSentences,
        ...(data.provenance?.voice ? { voice: data.provenance.voice } : {}),
      });
      /*
       * A PART-FINISHED RENDER DECIDES THE VOICE, unless the user has already
       * said otherwise.
       *
       * Continue means "finish these sentences", and sentences are finished in
       * the voice they were started in: prep carries the rendered chunks into
       * the new session only when the voice matches, so a picker opening on
       * this machine's DEFAULT voice turned every Continue into a full
       * re-render — silently, until 2026-09-20. The pre-fill is the offer; the
       * refusal that names the mismatch still stands behind it.
       */
      const renderedIn = data.provenance?.voice;
      if (renderedIn && completed > 0 && completed < data.totalSentences
        && !this.voiceChosen()) {
        this.voice.set(renderedIn);
      }
    } catch { /* silent: an offer that cannot be made is simply not made */ }
  }

  readonly fileLabel = computed(() => fileName(this.epubPath()));

  /**
   * A cache run cannot read the book, so its Reading tab is not a choice.
   *
   * Locked rather than merely unchecked: the cache door means "do something
   * with the sentences that are already there", and a check the user could turn
   * on would turn that press into a fresh read of a book they did not open this
   * from — which is an hour of GPU and a replaced audiobook.
   */
  readonly narrateLocked = computed(() => this.context() === 'cache');

  readonly narrateLockedNote =
    'Narration starts from the book — open this from the EPUB version to narrate a fresh '
    + 'session.';

  /** What the Reading check says about itself, locked or not. */
  readonly narrateCheckNote = computed(() =>
    this.narrateLocked() ? this.narrateLockedNote : 'Read the book aloud in this run');

  /*
   * `caps` AND `maxWorkers` WENT WITH THE WORKERS SLIDER (2026-09-19). The only
   * thing this dialog ever asked the capability row was `maxWorkers`, to decide
   * whether to draw a slider sizing a pool of LOCAL python workers — a render
   * shape that no longer exists. The row is still the authority on what an
   * engine can do; nothing on this screen is a question about it any more.
   */

  readonly engineDisplayName = computed(() =>
    this.engines().find((e) => e.id === this.engine())?.displayName ?? this.engine());

  /**
   * THE OFFER — the ONE list this dialog draws from and validates against.
   *
   * It was two: the dropdown drew the SERVERS' picker and `stageRefusal` /
   * `dropVoiceUnlessItBelongs` checked the flat LOCAL catalog. A voice a server
   * serves and this box's catalog does not list was offered and then refused
   * ("is not a Higgs voice on this machine", about a machine that was never
   * going to render it); a voice the picker marked unavailable was judged by the
   * catalog's reason instead of the server's, sending a person to the wrong
   * machine. `shared/tts/voice-choice.ts` holds both halves and the wording of
   * every refusal; this is the only place either is built.
   */
  private readonly offer = computed(() => voiceOffer(this.voices.voicePicker(), this.engine()));

  /**
   * The value the dropdown shows: the chosen row's key. A saved default or a render's provenance is
   * a bare Crucible id, and it shows as the one voice the servers list under it (Owen's ruling 7).
   */
  readonly shownVoice = computed(() => shownVoiceValue(this.offer(), this.voice()));

  /** Why the servers could not be asked for their voices, or null. */
  readonly voicePickerError = computed(() => this.voices.voicePickerError());

  /**
   * The voices this engine can be asked for.
   *
   * A voice carrying `unavailable` is rendered DISABLED with the server's reason
   * as its tooltip rather than dropped (Owen's ruling 1): a voice that is there
   * but cannot load is one somebody is waiting for. `stageRefusal` refuses it as
   * well, for the case where it arrives from a saved choice rather than a click.
   */
  readonly voiceOptions = computed<DesktopSelectItems>(() => {
    /*
     * DRAWN FROM `offer` — the SAME object `stageRefusal` and
     * `dropVoiceUnlessItBelongs` read, which is the whole point of that
     * computed. Until 2026-09-19 this built the grouped list and they built a
     * different flat one.
     *
     * Owen's rulings, 2026-12-13 (BF-16): a voice the same and available on
     * every server that answered is under "Every server"; any other voice is
     * under its server's name, and a section whose voices render only there says
     * so in its heading.
     */
    const offer = this.offer();
    const asOption = (v: { value: string; label: string; unavailable: string | null; chosenLabel?: string }) => ({
      value: v.value,
      label: v.label,
      ...(v.chosenLabel ? { valueLabel: v.chosenLabel } : {}),
      ...(v.unavailable ? { disabled: true, title: v.unavailable } : {}),
    });
    return offer.sections.map((section) => ({
      // The lock is stated in the heading, where it is read BEFORE the choice
      // is made. A tooltip on the option would arrive after.
      label: section.locks ? `${section.label} — only this server` : section.label,
      options: section.voices.map(asOption),
    }));
  });

  /**
   * The machines whose voices are NOT in the list above, and why.
   *
   * Drawn rather than hidden, because Owen's lock makes this a routing fact: a
   * server that dropped out contributes no voices, so a voice both machines
   * serve looks single-server and pins the book to the one that answered. The
   * operator is owed the sentence that says the list is partial and which
   * machine is missing from it.
   */
  readonly voiceServersMissing = computed(() => this.voices.voicePicker()?.missing ?? []);

  /**
   * WHEN THE MACHINES WERE ASKED — the snapshot line, '' until they answered.
   *
   * `loadVoicePicker()` runs once, at open. A server that wakes while this
   * dialog is up stays in `voiceServersMissing` until somebody asks again, and
   * before this line nothing on screen said the list had a time attached — so a
   * warning about a machine that had since come back read as a standing fact
   * about that machine. Local time, no date: the snapshot is minutes old by
   * construction, and a date would be noise on every one of them.
   */
  readonly voiceAskedAt = computed(() => {
    const at = this.voices.voicePicker()?.askedAt;
    if (at === undefined) return '';
    const when = new Date(at);
    return Number.isNaN(when.getTime())
      ? ''
      : when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  });

  /** True while a Re-check is in flight, so the button cannot be double-pressed. */
  readonly voiceRechecking = signal(false);

  /**
   * ASK THE SERVERS AGAIN, from the dialog the person is already filling in.
   *
   * The alternative was "close this and open it again", which throws away every
   * other choice on three tabs to re-read one list. The chosen VOICE is left
   * alone on purpose: a re-check that cleared it would punish the person for
   * pressing the button, and `stageRefusal` names the mismatch if the new
   * answer no longer carries it.
   */
  async recheckVoiceServers(): Promise<void> {
    if (this.voiceRechecking()) return;
    this.voiceRechecking.set(true);
    try {
      await this.voices.loadVoicePicker();
    } finally {
      this.voiceRechecking.set(false);
    }
  }

  readonly rvcInstalled = computed(() => this.components.isInstalled('rvc-env'));
  readonly rvcVoiceOptions = computed<DesktopSelectItems>(() =>
    this.voices.rvcVoices().map((v) => ({ value: v.value, label: v.label })));

  /** The hop is read only by the crepe family; beside RMVPE it is inert. */
  readonly hopApplies = computed(() => CREPE_FAMILY.has(this.rvcF0Method()));

  /** Protection stated as what it DOES, since the number reads backwards. */
  readonly protectLabel = computed(() => {
    const rate = this.rvcProtectRate();
    if (rate >= 0.5) return 'off (0.5)';
    return `${rate}`;
  });

  // ── Presets ───────────────────────────────────────────────────────────────

  private readonly presets = signal<PipelinePreset[]>(this.settings.getPipelinePresets());

  readonly presetOptions = computed<DesktopSelectItems>(() => [
    { value: '', label: 'No preset' },
    ...this.presets().map((p) => ({ value: p.id, label: p.name })),
  ]);

  /**
   * The preset whose every value the controls currently hold, or ''.
   *
   * Derived rather than remembered: a preset that is "selected" while a control
   * beside it has been moved is a label claiming a tuning nobody is running.
   */
  readonly activePresetId = computed(() => {
    // RVC FIELDS ONLY, since 2026-09-09 — the same set `applyPreset` writes.
    // Matching on the engine/voice/speed a preset used to carry would leave the
    // dropdown reading "No preset" the moment a preset was applied under a
    // different engine, which is now the ordinary case.
    const match = this.presets().find((p) =>
      p.rvcEnhancementEnabled === this.rvcEnabled()
      && p.rvcEnhancementVoiceId === this.rvcVoiceId()
      && p.rvcEnhancementIndexRate === this.rvcIndexRate()
      && p.rvcEnhancementProtectRate === this.rvcProtectRate()
      && p.rvcEnhancementNSemitones === this.rvcNSemitones()
      && (p.rvcEnhancementF0Method ?? '') === this.rvcF0Method()
      && (p.rvcEnhancementHopLength ?? 0) === this.rvcHopLength());
    return match ? match.id : '';
  });

  /**
   * Apply a preset's VOICE-CONVERSION settings. It touches nothing else.
   *
   * IT USED TO SET THE ENGINE, VOICE, DEVICE AND SPEED TOO, on the reading that
   * a preset is a VOICE PAIR — the reading voice and the conversion auditioned
   * against it — so applying half of it would run a tuning nobody tested. Owen
   * reversed that on 2026-09-09: "the preset is designed to change RVC
   * settings, nothing else."
   *
   * WHAT THE OLD READING COST, and it is why the reversal is not a matter of
   * taste. Every shipped preset names `ttsEngine: 'orpheus'`, so applying one
   * SILENTLY MOVED THE RUN OFF HIGGS. Nothing on screen said so, because both
   * engines ship a voice called `deathstalker`: the voice label did not change,
   * and `dropVoiceUnlessItBelongs` had no reason to fire on a name that is
   * valid under both. Owen picked Higgs, applied Deathstalker → Sigma for its
   * conversion rates, and job step_mtuiyir4 (2026-09-09 20:02Z) rendered 826
   * chunks on Orpheus at roughly a third of the speed — found only because the
   * throughput looked wrong, not because anything reported it.
   *
   * So the engine and the voice are the USER'S, held across a preset the way
   * they are held across everything else on this dialog. `selectEngine` remains
   * the only thing that clears a voice, and it still refuses rather than
   * substitutes.
   */
  applyPreset(id: string): void {
    if (!id) return;
    const preset = this.presets().find((p) => p.id === id);
    if (!preset) return;
    // A preset states the CONVERSION, which is one of the two enhancement
    // passes, so it moves that pass's check and the stage follows the same rule
    // a click on the check follows. It says nothing about the denoise, so the
    // denoise is left exactly as the user set it.
    this.onRvcToggled(preset.rvcEnhancementEnabled);
    this.rvcVoiceId.set(preset.rvcEnhancementVoiceId);
    this.rvcIndexRate.set(preset.rvcEnhancementIndexRate);
    this.rvcProtectRate.set(preset.rvcEnhancementProtectRate);
    this.rvcNSemitones.set(preset.rvcEnhancementNSemitones);
    this.rvcF0Method.set(preset.rvcEnhancementF0Method ?? '');
    this.rvcHopLength.set(preset.rvcEnhancementHopLength ?? 0);
  }

  /**
   * Save the CONVERSION controls as they stand, under a name the user typed.
   *
   * The engine, voice, device and speed are deliberately not recorded: since
   * 2026-09-09 `applyPreset` would not read them back, and a preset carrying a
   * value nobody applies is the "inert value that looks like a tuning decision"
   * this file already refuses elsewhere.
   */
  savePreset(): void {
    const name = this.presetName().trim();
    if (!name) return;
    const next = this.settings.savePipelinePreset({
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      rvcEnhancementEnabled: this.rvcEnabled(),
      rvcEnhancementVoiceId: this.rvcVoiceId(),
      rvcEnhancementIndexRate: this.rvcIndexRate(),
      rvcEnhancementProtectRate: this.rvcProtectRate(),
      rvcEnhancementNSemitones: this.rvcNSemitones(),
      // Absent when the run leaves the choice to the converter, so the preset
      // records "engine default" rather than freezing whatever it is today.
      ...(this.rvcF0Method() ? { rvcEnhancementF0Method: this.rvcF0Method() } : {}),
      ...(this.rvcHopLength() ? { rvcEnhancementHopLength: this.rvcHopLength() } : {}),
    });
    this.presets.set(next);
    this.namingPreset.set(false);
    this.presetName.set('');
  }

  selectEngine(id: TTSEngine): void {
    this.engine.set(id);
    // A voice belongs to an engine. Keeping the old one across a change would
    // send Orpheus an XTTS reference clip, which fails inside the job rather
    // than here. Until 2026-09-05 this SILENTLY SELECTED THE FIRST VOICE THE
    // ENGINE HAS instead — and the Higgs catalog's first entry is "default",
    // the base model's own speaker, a real renderable voice. Owen's Mac render
    // of Working Towards the Fuhrer (job step_mtp5pveg, 2026-09-06 01:52Z)
    // went out as that speaker: the modal opened on the saved Orpheus voice,
    // the engine card switched to Higgs, the picker moved to Default with no
    // log line, and nothing downstream had a reason to refuse. Measured by
    // the training agent: ECAPA cosine 0.17 against deathstalker vs 0.89 for
    // the PC renders. Owen's rule: a voice that does not belong is REFUSED by
    // name, never replaced. The choice is cleared and `stageRefusal` says so.
    this.dropVoiceUnlessItBelongs();
  }

  /**
   * Clear the voice when it is not one of `engine`'s. The picker then shows
   * its placeholder and `stageRefusal` names the gap; no engine's first entry
   * is ever chosen on the user's behalf (see `selectEngine`).
   */
  private dropVoiceUnlessItBelongs(): void {
    /*
     * THE OFFER, NOT THE CATALOG, AND IT TAKES NO ENGINE. `offer` is a computed
     * over `engine()`, which `selectEngine` has just written, so it already
     * describes the engine being moved TO — and it is the SAME list the
     * dropdown draws, so a voice visibly on screen can never be cleared out
     * from under the person who just picked it. It read the flat local catalog
     * until 2026-09-19, which cleared voices the servers were offering at that
     * very moment.
     *
     * AN EMPTY OFFER CLEARS NOTHING. The servers are still being asked when
     * this fires on the first engine press; treating "no answer yet" as "not
     * this engine's voice" would blank the picker on every open.
     */
    const offer = this.offer();
    if (offer.sections.every((s) => s.voices.length === 0)) return;
    if (!offerCarries(offer, this.voice())) this.voice.set('');
  }

  // ── What this run will do, and what stops it ──────────────────────────────

  /**
   * Why the chosen stages cannot be run, or null.
   *
   * The two impossible shapes are refused HERE, on screen, rather than by
   * bouncing a toggle: a control that undoes itself when clicked tells the user
   * nothing about why.
   */
  readonly stageRefusal = computed<string | null>(() => {
    if (!this.narrate() && !this.enhance() && !this.assemble()) {
      return 'No tab is checked, so there is nothing to queue. Check at least one of the three '
        + 'above.';
    }
    if (this.enhance() && !this.assemble()) {
      return 'Enhancing the sentences without assembling them would spend the whole pass on the '
        + 'GPU and leave nothing to listen to. Check Assembly as well.';
    }
    if (this.enhance() && !this.finalDenoise() && !this.rvcEnabled()) {
      return 'Enhance is checked but neither pass is turned on, so it would do nothing. Turn on '
        + 'Denoise or Voice conversion on that tab, or uncheck it.';
    }
    if (this.video() && !this.assemble()) {
      // A video is rendered FROM the assembled audiobook and its subtitles, so
      // with no assembly there is no file to render one from. Said here rather
      // than by clearing the check, which would look like the click missed.
      return 'A video is made from the finished audiobook, and this run does not assemble one. '
        + 'Check Assembly, or turn the video off on that tab.';
    }
    if (!this.narrate() && this.cachedSentences() === null) {
      // WHICH INSTRUCTION IS USABLE depends on the door. From the cache row the
      // Reading tab is locked, so "check Reading" would name a control the user
      // cannot reach — the way out of this state is to open the dialog again
      // from the book.
      return this.narrateLocked()
        ? 'This book has no rendered sentences on disk, so there is nothing to enhance or '
          + 'assemble. ' + this.narrateLockedNote
        : 'This book has no rendered sentences on disk, so there is nothing to enhance or '
          + 'assemble. Check Reading to read it first.';
    }
    if (this.enhance() && this.rvcEnabled() && !this.rvcInstalled()) {
      return this.rvcUnavailableNote;
    }
    if (this.enhance() && this.rvcEnabled() && !this.rvcVoiceId()) {
      return 'No conversion voice is chosen, so there is nothing to re-render the sentences '
        + 'through. Pick one on the Enhance tab, or turn the conversion off there.';
    }
    if (this.narrate() && !this.voice()) {
      return 'No voice is selected, so this run would be rendered in whatever voice the queue '
        + 'happened to default to. Pick one on the Reading tab.';
    }
    // A retired engine reaching this far means the choice came from a saved
    // PRESET or from pipeline defaults written before the retirement — the
    // picker itself cannot offer one. Named here rather than left to the bridge
    // because a person with the dialog still open can just pick another engine.
    if (this.narrate() && !isRunnableTtsEngine(this.engine())) {
      const caps = TTS_ENGINES[this.engine()];
      return `${caps.displayName} was retired on ${caps.retired?.since} and cannot render this book. `
        + `${caps.retired?.reason ?? ''} Pick another engine on the Reading tab.`;
    }
    /*
     * THE HIGGS ENVIRONMENT IS NOT THIS DIALOG'S QUESTION ANY MORE.
     *
     * It used to run the local doctor on open — a WSL round trip asking whether
     * THIS machine's serving env was ready — and block the button on the answer.
     * There is no local environment now (docs/LEGACY-REMOVAL.md): the engine runs
     * on a Crucible server, and that server answers for itself through its
     * capability record and its own named refusals at submit time. Asking here
     * would be a second opinion about somebody else's card, and it would refuse a
     * perfectly good Mac render because THIS box has no WSL.
     *
     * What did NOT move is the VOICE check below — but WHO ANSWERS IT did, on
     * 2026-09-19. It used to read this machine's flat catalog while the
     * dropdown above drew the servers' picker: a voice a server serves and this
     * box does not list was offered and then refused *"…is not a Higgs voice on
     * this machine"*, about a machine that was never going to render it. One
     * list answers both now (`offer`), and `refuseVoiceChoice` words the
     * refusal from whichever list it is.
     */
    // NO VOICE, OR A VOICE THE OFFER DOES NOT CARRY, OR ONE IT CARRIES AND
    // CANNOT RENDER. The first is what `selectEngine` leaves behind on purpose;
    // the second and third are a saved default or preset the picker never
    // touched. All three are refused by name — never resolved to a list's first
    // entry (the base speaker), which is how a Higgs book was narrated in the
    // wrong voice on 2026-09-06. The offer may still be loading when the dialog
    // opens; an empty offer is not evidence either way, and the helper says so.
    if (this.narrate()) {
      // `engineDisplayName`, not a ternary. It read
      // `this.engine() === 'higgs' ? 'Higgs' : 'Orpheus'` until 2026-09-14, which
      // was a SECOND table of engine names beside the real one: it answered
      // "Orpheus" for every id that was not Higgs, so after Orpheus was retired a
      // stored `xtts` or `f5` would have been refused with a sentence naming the
      // wrong engine. The shared function knows the retirement and says so.
      const why = refuseVoiceChoice(this.offer(), this.voice(), engineDisplayName(this.engine()));
      if (why !== null) return why;
    }
    return null;
  });

  /**
   * Why this dialog cannot queue anything AT ALL, or null.
   *
   * These are facts about the book rather than about the choices, so they
   * replace the whole form instead of sitting under it.
   */
  readonly refusal = computed<string | null>(() => {
    if (!this.epubPath()) {
      return 'The button did not name a file, so there is nothing to narrate. This is a bug in '
        + 'the page that opened this dialog.';
    }
    // The file is handed over already proved to be on disk; what this side can
    // still say is whether it is a BOOK. An M4B or a PDF reaching here would be
    // queued and would fail an hour later inside the TTS job, naming a path the
    // user cannot place.
    //
    // ONLY when the run could read it. A cache run never opens the document —
    // it converts and assembles sentences rendered weeks ago — and the file it
    // names is there to say WHICH VERSION the audiobook is filed against. So a
    // project whose sole version is not an EPUB can still be reassembled, and
    // refusing it here would have been a rule about a file nothing reads.
    if (!this.narrateLocked() && !/\.epub$/i.test(this.epubPath())) {
      return `${this.fileLabel()} is not an EPUB, so it cannot be narrated. Narration reads a `
        + 'book; start this from an EPUB version of it.';
    }
    if (!this.variantId()) {
      return 'The button did not say which version of the book this file is, so the run could '
        + 'not be filed against one. This is a bug in the page that opened this dialog.';
    }
    if (!this.projectDir()) {
      return 'This book has no project directory, so there is nowhere to put the rendered '
        + 'sentences or the finished audiobook.';
    }
    if (!this.library.audiobooksPath()) {
      return 'No audiobooks folder is set, so there is nowhere to file the finished audiobook. '
        + 'Set one in Settings.';
    }
    return null;
  });

  readonly submitDisabled = computed(() =>
    this.submitting() || this.refusal() !== null || this.stageRefusal() !== null);

  onCancel(): void {
    if (this.submitting()) return;
    this.cancelled.emit();
  }

  /**
   * The video step, as this window's queue takes it.
   *
   * A MAPPING and nothing else — the composition is `narrationVideoStep`
   * (shared/queue/narration-video.ts), for the same reason the narration run's
   * lives in shared/: what a step consists of is not a fact about which window
   * asked for it, and a copy here would be a second answer to what a video job
   * carries. The `config` cast is the one `asJobRequest` makes over in
   * queue/jobs/narration-run.ts, checked on the other side by
   * `VideoAssemblyJobConfig` naming the same fields with the same types.
   */
  private videoRequest(book: NarrationRunBook): CreateJobRequest {
    const plan = narrationVideoStep(book, this.videoResolution(), RUN_LANGUAGE);
    return {
      type: plan.type,
      bfpPath: plan.bfpPath,
      metadata: { ...plan.metadata },
      config: plan.config as CreateJobRequest['config'],
    };
  }

  /**
   * Build the run and queue it — nothing runs here.
   *
   * Everything that can fail is in `buildNarrationJobs`, which throws with
   * nothing built rather than emitting a request with a hole in it: a workflow
   * half in the queue cannot be retried without double-queueing it.
   */
  /**
   * Say this file has not been cleaned, and offer the three answers.
   *
   * ── Owen's ruling, 2026-09-05 ─────────────────────────────────────────────
   *
   * *"make it so i dont HAVE to run cleanup. give me a skip button on that
   * cleanup modal that appears."* And: *"if that flag isnt set, ask the user if
   * they want to run cleanup on the document when they hit the narrate button.
   * yes/no/cancel."*
   *
   * So this is ONE dialog with THREE buttons, not a confirm with the second real
   * answer folded into Cancel. "No" is a real instruction — narrate this book as
   * printed — and a user who pressed Cancel meaning that would have cancelled
   * the thing they came here to do.
   *
   * Its own method because the sentence is the user's whole understanding of why
   * a button they pressed asked them a question first.
   */
  private async offerCleanup(
    book: NarrationRunBook,
    /** Why this file is not cleaned, in the words of whichever gate said so. */
    why: string,
  ): Promise<'run' | 'skip' | 'cancel'> {
    // The row the user pressed, named in the dialog, because on "Yes" the file
    // this run ends up reading is NOT that row's file and saying so is the whole
    // of the honesty here (the second adversarial review's Finding 4, partial).
    const pressed = book.epubPath.split(/[\\/]/).pop() ?? 'this version';
    const answer = await this.electron.showChoiceDialog({
      title: 'Narration text cleanup',
      message: `${why} Run it before narrating?`,
      detail: `You pressed ${pressed}. Yes runs the cleanup on this book first and queues this `
        + 'narration behind it, reading the book the cleanup produced rather than the file on the '
        + 'row you pressed — minutes of model time over the whole book, once. '
        + NARRATION_TEXT_FAILSAFE_NOTICE
        + ' No narrates the text exactly as printed: a year stays four digits for the voice to '
        + 'guess at, and the punctuation is the book’s own.',
      confirmLabel: 'Yes, run cleanup then narrate',
      alternateLabel: 'No, narrate as printed',
      cancelLabel: 'Cancel',
      type: 'question',
    });
    if (answer === 'confirm') return 'run';
    if (answer === 'alternate') return 'skip';
    return 'cancel';
  }

  /**
   * REMEMBER WHAT WAS JUST CHOSEN, so the next run opens on it.
   *
   * Owen, 2026-09-17: *"all of the rest of the options in pipeline defaults are
   * decided at render time. but we can have it remember the decision the user
   * made last and use that as the default. so if they rendered a book with
   * deathstalker last, it can use that as the default until they change to
   * another"*.
   *
   * These stopped being SETTINGS on that date — every one of them was a control
   * on a page nobody visits, duplicating a control on the screen where the
   * decision is actually made. They are still persisted, and read right back by
   * the signals at the top of this class, so the record survives; what changed
   * is who writes it. This does.
   *
   * WRITTEN ON SUBMIT, not on every keystroke: a value somebody scrolled past
   * and changed their mind about is not a decision, and a default that follows
   * a half-made choice is a default that surprises. Committing the run is what
   * makes it one.
   */
  /**
   * THE MODEL A CLEANUP QUEUED FROM HERE RUNS ON: the cleanup window's own choice —
   * the last model a cleanup was sent with, when the server still offers it, else
   * Automatic (`defaultJobModel`, the rule that window's field opens on). This modal
   * makes audiobooks and carries no cleanup setting of its own (Owen, 2026-11-02:
   * *"this modal isnt designed for text cleanup... can we remove the text cleanup
   * settings from the narration modal"*). A list the server will not give is
   * Automatic, exactly as that field falls back: the queue places the row.
   */
  private async cleanupModel(): Promise<string> {
    const res = await this.electron.crucible.jobModels(null);
    if (!res.success || !res.data) return AUTOMATIC_JOB_MODEL;
    return defaultJobModel(res.data, this.settings.getLastJobModel('clean'));
  }

  private rememberChoices(): void {
    this.settings.updatePipelineDefaults({
      ttsEngine: this.engine(),
      // The Crucible id alone: a saved voice is resolved against the servers' answer next time.
      ttsVoice: this.chosenVoice().voice,
      ttsSpeed: this.speed(),
      drama3Anchors: this.drama3Anchors(),
      drama3HistoryChunks: this.drama3HistoryChunks(),
      rvcEnhancementEnabled: this.rvcEnabled(),
      rvcEnhancementVoiceId: this.rvcVoiceId(),
    });
  }

  async onSubmit(): Promise<void> {
    if (this.submitDisabled()) return;
    this.error.set(null);
    this.submitting.set(true);
    this.rememberChoices();
    try {
      const book: NarrationRunBook = {
        epubPath: this.epubPath(),
        projectDir: this.projectDir(),
        variantId: this.variantId(),
        title: this.title(),
        author: this.author(),
        year: this.year(),
        coverPath: this.coverPath(),
        outputFilename: this.outputFilename(),
        isArticle: this.isArticle(),
        ...(this.pending() === undefined
          ? {}
          : { landing: { jobId: this.pending()!.jobId, stepId: this.pending()!.stepId } }),
        ...(this.treeParent() === undefined ? {} : { treeParent: this.treeParent()! }),
      };

      /*
       * ── THE CLEANUP IS OFFERED, NEVER DEMANDED ────────────────────────────
       *
       * Owen, 2026-09-05: *"text cleanup should be an optional (but encouraged)
       * step where the user runs it at any point and everything they do after
       * that carries the cleanup along… There can be a flag set for the project
       * when cleanup is done to tell BookForge that cleanup was done. If that
       * flag isnt set, ask the user if they want to run cleanup on the document
       * when they hit the narrate button. yes/no/cancel."*
       *
       * So there is a "cleanup done" signal and it is DERIVED, never stored — a
       * stored project flag would skip the offer exactly when the user narrates
       * a reading that predates the cleanup (the Foundry agent's point, and it
       * is right). What answers is the FILE this run will read: the OPF
       * narration-text stamp, the same one the render door reads, which travels
       * with every export cut after the pass. Blocks struck out afterwards, a
       * later simplify, a translate: none of them ask again, because the cut
       * they export still carries the stamp — the cleanup is carried along by
       * everything done after it exactly as a translate is.
       *
       * The CHAIN's own answer (`cleanupDone`, the ledger's `narration-text`
       * entry) is asked only when the file could not be read to ask for its
       * stamp. Two sources, in that order, and neither of them a fallback for a
       * bug: a file that can speak for itself always does.
       *
       * The answer travels with the run as `textCleanup`, stated always, and the
       * render door reads it by name. This decision is made BEFORE the settings
       * are built, because the settings are where it is carried.
       *
       * ONLY WHEN SOMETHING WILL BE READ. A cache-context run — "assemble the
       * clips I already rendered" — reads no book text at all, and asking about
       * minutes of model time over a book nobody is reading was the adversarial
       * review's Finding 15.
       */
      let textCleanup: NarrationTextCleanupChoice = 'required';
      let runCleanupFirst = false;
      const pending = this.pending();
      if (this.narrate() && pending !== undefined) {
        /*
         * THE FILE CANNOT BE ASKED — it does not exist yet. Foundry's answer for
         * the POSITION (`cleaned`) is the only source, and it is decisive here
         * rather than a hint: a pending export from a chain with no cleanup in
         * front of it would reach the render door hours from now as an unstamped
         * file with `textCleanup: 'required'` and be refused there, unattended.
         * Refusing NOW, by name, is the same answer said while someone is
         * looking. Offering to run the cleanup first is not possible: the pass
         * would be asked to clean a file that is not there.
         */
        if (!pending.cleaned) {
          throw new Error(
            'This export is queued from a step with no narration text cleanup in front of it, so '
            + 'the book it will produce would be read as printed. Nothing was queued. The cleanup '
            + 'is one press away: press Clean text on the greyed step in Foundry, then Narrate on '
            + 'the export that follows the cleanup — or wait for this export to land and press '
            + 'Narrate on it then, when the yes / no / cancel offer can be made.');
        }
      } else if (this.narrate()) {
        const readiness = await this.electron.narrationTextReadiness(
          book.projectDir, book.epubPath, undefined);
        if (!readiness.success) {
          throw new Error(
            `This book's history could not be read, so there is no way to tell whether the `
            + `narration text cleanup has run: ${readiness.error}`);
        }
        // Absent rather than false: an answer that came back without the flag is
        // an older main process, not a book that has never been cleaned, and
        // reading it as either would be this window deciding.
        if (readiness.cleanupDone === undefined) {
          throw new Error(
            `This book's history was read, but the answer did not say whether the narration `
            + 'text cleanup has run, so there is nothing to ask you about. Nothing was queued.');
        }
        const file = readiness.fileState ?? null;
        /*
         * ASKED ONLY OF A BOOK NEVER CLEANED. A STALE stamp — cleaned by an
         * older rule version (Mutineers' Moon, cleaned at n6 on 2026-09-07,
         * narrated under n19) — is a book that WAS cleaned, and the ruling this
         * dialog serves (Owen, 2026-09-05) asks only "if that flag isn't set".
         * Owen, 2026-10-09: "the system sometimes asks if i want to narrate as
         * printed or if i want to clean first, even though i already cleaned
         * it." A newer cleaner is a re-run worth offering on the version row,
         * not a question at Narrate; the render reads the cleaned text either way.
         */
        const cleaned = file === null ? readiness.cleanupDone : file.ok || file.state === 'stale';
        if (!cleaned) {
          // The gate's OWN sentence, for the one case asked about: never cleaned.
          const why = file !== null && !file.ok
            ? file.reason
            : `${book.title || 'This book'} has not been through the narration text cleanup, so `
              + 'its punctuation is whatever the book printed and its numbers are still digits.';
          const answer = await this.offerCleanup(book, why);
          if (answer === 'cancel') {
            this.error.set(
              'Nothing was queued. Run "Clean text…" on this book when you are ready, or press '
              + 'Narrate again and choose "No, narrate as printed".');
            return;
          }
          if (answer === 'skip') textCleanup = 'skipped';
          else runCleanupFirst = true;
        }
      }

      const settings: NarrationRunSettings = {
        language: RUN_LANGUAGE,
        ttsEngine: this.engine(),
        // THE CRUCIBLE ID AND WHICH VOICE UNDER IT (BF-16): the queue runs it only where they match.
        voice: this.chosenVoice().voice,
        ...(this.chosenVoice().identity !== undefined ? { voiceIdentity: this.chosenVoice().identity! } : {}),
        speed: this.speed(),
        // Drama 3 only, and always stated there (BF-28).
        ...(this.engine() === 'drama3'
          ? { drama3Context: { anchors: this.drama3Anchors(), historyChunks: this.drama3HistoryChunks() } }
          : {}),
        // ONE, ALWAYS — the slider that set it went on 2026-09-19 (see `workers`).
        workers: this.workers(),
        // Non-null by `refusal()`, which `submitDisabled` gates on: a run with
        // nowhere to file the audiobook is refused on screen rather than queued
        // with an empty output folder.
        outputDir: this.library.audiobooksPath()!,
        finalDenoise: this.finalDenoise(),
        // Only read when both passes run; stated always, because the run
        // description refuses a two-pass run that cannot say which order it is.
        enhancementOrder: this.enhancementOrder(),
        // Stated always — see `chapterGap`. Zero is a real answer here and must
        // survive the trip, so it is not spread behind a truthiness check.
        chapterGap: this.chapterGap(),
        rvc: this.rvcEnabled()
          ? {
              voiceId: this.rvcVoiceId(),
              indexRate: this.rvcIndexRate(),
              protectRate: this.rvcProtectRate(),
              nSemitones: this.rvcNSemitones(),
              // The sentinels turn back into absence, which is the only way to
              // say "urvc's own default" to the run description.
              ...(this.rvcF0Method() ? { f0Method: this.rvcF0Method() } : {}),
              ...(this.rvcHopLength() && this.hopApplies()
                ? { hopLength: this.rvcHopLength() }
                : {}),
            }
          : null,
        /*
         * Only ever true when the user was SHOWN the choice and took it. With
         * no part-finished render this stays false: `true` authorises deleting
         * scratch checkpoints, and sending it unasked would throw away an hour
         * of GPU nobody mentioned.
         */
        startFresh: this.resumable() !== null && this.resumeChoice() === 'fresh',
        /*
         * THE USER'S OWN ANSWER ABOUT THE CLEANUP, set explicitly above and
         * never defaulted downstream. 'required' is the ordinary case — the
         * project's flag says the cleanup has run, or the cleanup is queued in
         * front of this run — and 'skipped' is set only when the user was shown
         * the offer and pressed "No, narrate as printed".
         */
        textCleanup,
      };

      /*
       * NO ALIGN STAGE, AND NOTHING TO CHECK FOR ONE (Owen, 2026-09-08): "remove
       * the align the narration checkbox. lets just have it permanently do it
       * that way." The dialog used to send `align` here and call
       * `requireCoverageAligner` first, so a machine with no "Ebook Alignment
       * (WhisperX)" add-on was refused at the press instead of failing a row
       * hours later. There is no row to fail now: the audiobook's sentence
       * transcript is the estimate assembly writes for itself, and the aligner
       * is only wanted by the library's "Generate sentences" door.
       */
      const stages = {
        narrate: this.narrate(),
        enhance: this.enhance(),
        assemble: this.assemble(),
      };

      const jobs = buildNarrationJobs(book, settings, stages);

      /*
       * The video is appended AFTER the run, not built into it.
       *
       * `buildNarrationJobs` describes a narration run — the three steps main's
       * own door composes for Foundry's press too — and a video is not one of
       * them: it is a second rendering of the audiobook the run just made.
       * Adding it to the shared description would widen a contract two other
       * processes read, to carry a field only this dialog can ask about.
       *
       * Order is the lineage. The steps execute in the order they are queued
       * under the master row, so appending it last is what puts it after the
       * assembly that writes the files it reads — which is how the wizard
       * composed it, and it reads them from <projectDir>/output at RUN time,
       * when they exist.
       */
      if (this.video() && this.assemble()) jobs.push(this.videoRequest(book));

      /*
       * ── YES: THE CLEANUP FIRST, THIS RUN CHAINED BEHIND IT ──────────────
       *
       * ONE run through `submitProcessingRun` — `processing:submit-chain` with a
       * `followOn` — so the pass and the whole narration are a single queue-engine
       * job with ordered steps, and there is nothing for the user to press twice.
       */
      if (runCleanupFirst) {
        const cleanModel = await this.cleanupModel();
        const run = await this.queue.submitProcessingRun({
          projectDir: book.projectDir,
          /*
           * The FILE the user pressed, so the planner resolves the chain it
           * belongs to and the pass cleans that book rather than the default
           * family's. The follow-on's own `epubPath` is NOT patched here: the
           * queue gives a chained step its parent's artifact and nothing else,
           * so what a narration step reads is what the pass NAMES — the
           * narration copy it re-cuts from the book it just wrote
           * (electron/processing-passes.ts, `narrationInputPath`). Patching the
           * request was inert, and the adversarial review measured it so.
           */
          sourcePath: book.epubPath,
          passes: [{
            kind: 'narration-text',
            // Absent is AUTOMATIC — the same answer an old row without it gets.
            ...(cleanModel === AUTOMATIC_JOB_MODEL ? {} : { chosenModel: cleanModel }),
          }],
        }, jobs);
        if (!run.success) throw new Error(run.error ?? 'The cleanup run could not be queued.');
        this.queued.emit();
        return;
      }

      /*
       * ── THE WHOLE RUN, IN ONE CALL ──────────────────────────────────────
       *
       * Not a master row and then a child per step. That composition decided
       * whether the book staged into Pending by WHICH STEP HAPPENED TO BE FIRST,
       * and since the prepare row split (2026-09-19) the first one is `prepare` —
       * CPU, non-travelling — so the run was born un-staged and, on a queue that
       * was already moving, prepare started on a server nobody had chosen
       * (job_mubw3zxx, "Mutineer's Moon", 2026-09-21). `submitNarration` carries
       * the measurement and the mechanism.
       *
       * The master is still composed here because it is still the run's own
       * facts — the book, the project, the title, and the export landing this run
       * chains under when Narrate was pressed on a pending export.
       */
      await this.queue.submitNarration({
        type: 'audiobook',
        epubPath: book.epubPath,
        variantId: book.variantId,
        ...(book.isArticle ? { projectDir: book.projectDir } : { bfpPath: book.projectDir }),
        metadata: { title: book.title, author: book.author },
        config: { type: 'audiobook' },
        // Under the landing step of a pending export, when that is what was pressed.
        ...(book.landing === undefined ? {} : { chainAfter: book.landing }),
      }, jobs);
      this.queued.emit();
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.submitting.set(false);
    }
  }
}
