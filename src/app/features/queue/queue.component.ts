/**
 * The queue page — the same four bands the shelf draws, with room to breathe.
 *
 * ── What this replaces ──────────────────────────────────────────────────────
 *
 * A left list of rows beside a right panel that was empty half the time. The
 * list duplicated the shelf; the panel, with nothing selected, followed whatever
 * was RUNNING — which is how a narration's assembly step came to appear on
 * screen only once it had started. Worse, the two surfaces spoke different
 * dialects: the shelf spoke the engine's shape (a run, its steps, their
 * lineage), the page spoke the retired flat one (master rows, child rows,
 * `parentJobId`) translated on the fly.
 *
 * Both read `shared/queue/bench.ts` now, so there is one description of the
 * queue and one set of words for it.
 *
 * ── LANES, not one list with a machine dropdown (Owen, 2026-09-20) ──────────
 *
 * *"maybe pending is along the left side and goes to the bottom, like a side
 * bar… the two cpu slots sit at the top, and then the GPU slots are in a grid
 * underneath"* — and, on what a GPU slot IS: *"gpu slots are crucible servers,
 * and in this case we have 2, so they should be slots 1 of 2 and 2 of 2"*.
 *
 * The old page drew ONE "Up next" list and put the machine question inside each
 * card as a dropdown. The queue's actual shape is a set of MACHINES with books
 * queued behind each of them, and a list plus a dropdown makes the reader
 * reconstruct that shape in their head from N separate answers. So the shape is
 * drawn:
 *
 * The LEFT COLUMN is one scroller with three sections in it, floor to
 * ceiling — Owen, 2026-09-20: *"i think the pending list should stretch to the
 * bottom of the tab. like a sidebar."*
 *
 *   Up next       — the live queue with no machine named. A book here takes the
 *                   first free card, and its POSITION is its assignment.
 *   Pending       — everything held back: released-but-held books and staged
 *                   ones. One thing to the reader — *not ready yet*.
 *   Completed     — today's work as history, behind an accordion: one BLOCK per
 *                   book, its steps inside it.
 *
 * The RIGHT COLUMN scrolls on its own:
 *
 *   Needs you     — failures, with the engine's own sentence and the controls
 *                   that resolve them. Not drawn when there are none. First
 *                   here, so it cannot shorten the sidebar.
 *   Local slots   — this machine's own lanes, as compact tiles. Not drop
 *                   targets: nothing is pinned to a CPU slot, work simply
 *                   arrives there.
 *   GPU slots     — one LANE per Crucible server, dealt into rows of at most
 *                   three that fill the width, each drawing what is on its card
 *                   now and the books pinned behind it, in queue order.
 *
 * ── READY / PENDING, AND POSITION AS THE ANSWER (Owen, 2026-09-20) ──────────
 *
 * *"the send to queue button should be a toggle that says something like
 * 'ready' or 'pending' maybe. … if they click the ready button, it jumps to the
 * top of the queue list and waits for an open gpu."* And: *"remove the 'run on'
 * dropdown. if theyre in the active queue and not the pending queue then they're
 * set automatically to 'any slot' by nature of where they sit. if the user wants
 * to pick a specific slot, they dont do it by dropdown. they drag/drop it to
 * that slot's active queue."*
 *
 * Two answers that used to be spread across six controls. A book's readiness was
 * three different primaries — "Send to queue" on a staged card, "Start this
 * book" on a held one, "Move to top" on a ready one — plus "Send back to
 * Pending" inside a ⋯ menu; and its machine was a dropdown on the card saying
 * what the card's own column already said, in a second grammar that could
 * disagree on screen. Now readiness is ONE segmented toggle (the toolbar's own
 * `.seg`, because it is the same kind of fact) and the machine is WHERE THE CARD
 * IS. The engine learned nothing new: Ready is `sendPlanToQueue` or `startPlan`
 * plus the reorder Move-to-top always did, Pending is `cancelBook` with its
 * warning dialog, and every pin still goes through `setPlanServer`.
 *
 * And the ⋯ menu is gone with them — its last two entries became the toggle and
 * the ✕ in the card's corner, which is also what replaced the word "Staged"
 * (a label repeating its own column heading, in the one corner a person looks
 * for a way out).
 *
 * ── TWO COLUMNS, TWO SCROLLBARS, NO PAGE SCROLL (Owen, 2026-09-20) ──────────
 *
 *
 * *"i think the pending list should stretch to the bottom of the tab. like a
 * sidebar. and on the bottom can be an accordion that slides up and shows
 * completed jobs. the completed jobs can be blocks, just like they were when
 * they were pending. not plain text like they are now. a single block that,
 * when clicked, expand to show which job was done. cleanup, tts, assembly,
 * etc."*
 *
 * The page used to own the only scrollbar, which made "the bottom of the tab" a
 * place nothing could be put: every column was as tall as its own contents, so
 * Pending drew a stub on a quiet day and pushed the machines off screen on a
 * busy one. Now `.page` is a fixed-height flex column that clips, `.layout`
 * takes the whole of it, and the two panes scroll themselves — `.slotcol`
 * inside the aside, everything else inside `.floor`. Below 960px all of that is
 * undone and the page scrolls again, because stacked columns with private
 * scrollbars are three nested scrollers.
 *
 * TWO SCROLLBARS, AND NO MORE THAN TWO. Completed is a labelled rule across the
 * left column and then the blocks, in the SAME flow as Up next and Pending —
 * not a drawer with a scrollbar of its own (Owen: *"an accordion contains them
 * so the user can scroll down and see what finished and when"*). A second
 * scrollbar inside a 320px column is always the one the wheel does not mean.
 *
 * And Finished stopped being a table. Six columns at the very bottom of the
 * page, below the fold, drawn in a shape nothing else here uses, with a book's
 * four chained steps appearing as four unrelated rows sharing a title cell. It
 * is now one card per BOOK from the same family the book had while it waited,
 * and clicking it opens the chain it ran — reusing the running card's own
 * `.rung` ladder, because "what this book ran, in order" must not have two
 * drawings.
 *
 * DRAG IS THE ACCELERATOR, NEVER THE ONLY DOOR. Pending → lane pins, lane →
 * Pending un-pins and holds, and either way the same `setPlanServer` and the
 * same release the Ready toggle presses is what actually writes the answer.
 * A person on a keyboard, or a person who simply does not want to drag, has
 * the toggle and the X on every card and loses nothing but the choice of
 * WHICH machine — which is the one thing the layout already says.
 *
 * ── Pending and the lanes are ONE card in two states ────────────────────────
 *
 * They were two loops drawing two nearly-identical cards, and they drifted:
 * different action sets, different pickers, different words for the same fact.
 * The body of all of them is now a single `#bookCard` template with a `staged`
 * flag, and each list supplies its own wrapper — because every list here is a
 * drop list and `cdkDrag` has to be a real child of the list that owns the drag.
 *
 * THE CARD IS ONE ROW, and the steps are behind a chevron. Owen, 2026-09-20:
 * *"the whole card can be a rectangle that collapses down to see the tasks
 * under it if the user wants to. otherwise its a single small unit, so it
 * doesnt clutter everything"*, and on the Completed blocks: *"like the
 * completed cards. this is a good size and structure. it expands downward to
 * show more info. compact."* So it IS that block — grip, cover, title, one
 * muted line saying what the book is and where it has got to, then the
 * Ready/Pending pill and the ✕ at the right edge — and the row shape is
 * declared once for both (`.fin-block, .book-block`) so they cannot drift.
 * A book that is RUNNING opens by default, because its ladder is the live
 * progress; it folds the same way as any other.
 *
 * Owen, 2026-09-19, on what the row replaced: *"we have like 6 red cancel
 * buttons listed, and they're all the way on the other side of the screen from
 * the name of the job/book."* The per-step controls are inside the fold now,
 * on the row they act on and only under the hand.
 *
 * ── Detail expands in place ─────────────────────────────────────────────────
 *
 * Clicking a step opens its full readout (stages, workers, measurements) under
 * the step itself, rendered by the same `app-job-step` the old panel used. The
 * legacy row it needs is looked up by step id through the mirror — that
 * projection is still the input JobEtaService measures against, and re-deriving
 * throughput here would be a second opinion about a number that must not have
 * two.
 */

import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  CdkDrag, CdkDragHandle, CdkDropList, CdkDropListGroup, moveItemInArray,
} from '@angular/cdk/drag-drop';
import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { CdkScrollable } from '@angular/cdk/scrolling';

import { prepFraction, prepLabel, runLadder } from '@shared/queue/bench';
import type { BookPlan, FinishedRun, LadderRung, PlannedStep, StillReason } from '@shared/queue/bench';
import type { JobType, ServerReach, ServerShadow, StepStatus } from '@shared/queue/engine-types';
import { foldOpen, pressFold, type FoldPresses } from '@shared/queue/fold';
import { runElapsedSeconds } from '@shared/queue/job-timing';
import { BRIEF_STEP_TYPES } from '@shared/queue/job-words';
import { engineDisplayName } from '@shared/tts/engine-caps';
import { LOCAL_WORK_SET, LONGFORM_ALIGN_SET } from '@shared/queue/slot-sets';
import {
  QUEUE_STATE_CONTROL, SERVER_STATE_CONTROL, serverHeldByMaster,
} from '@shared/queue/state-switch';
import {
  DesktopStateSwitchComponent,
} from '../../creamsicle-desktop/components/state-switch/state-switch.component';
import { DialogService } from '../../creamsicle-desktop/services/dialog.service';
import { ElectronService } from '../../core/services/electron.service';
import { ToastService } from '../../core/services/toast.service';
import { JobDetailsComponent } from './components/job-details/job-details.component';
import { JobStepComponent } from './components/job-step/job-step.component';
import { StageBarsComponent } from './components/stage-bars/stage-bars.component';
import { stagesFor } from './models/job-stages';
import { JobEtaService, formatDuration } from './services/job-eta.service';
import { QueueService } from './services/queue.service';
import { QueueTrayService } from './services/queue-tray.service';
import type { BenchSectionView, BookPlanView, LaneView } from './services/queue-tray.service';

/*
 * WHAT RUNNING AND PAUSED MEAN — the words, once (2026-09-19), and since
 * 2026-09-22 in `shared/queue/state-switch.ts` rather than in this file.
 *
 * They moved when the Crucible servers' Enabled/Disabled checkboxes became the
 * same switch one scope down (Owen: *"maybe we can replace it with a
 * running/paused switch, just like the master"*): the same tooltip would
 * otherwise have been spelled here AND in the Settings panel, two features
 * apart, and a copied tooltip is the one that gets edited in one place a month
 * from now. The table's own reasoning travelled with it.
 *
 * What is drawn here is `<desktop-state-switch>`, which is also the lane
 * headers' switch and the Settings rows'. One drawing, one dialect.
 */

/**
 * THE SIDEBAR'S TWO DROP TARGETS, and they mean different things.
 *
 * Owen, 2026-09-20: *"the user can grab a queue item and drag it from a gpu
 * slot back to the pending list and it flips from ready to pending again."*
 * So Up next and Pending are not one list with a divider in it — dropping a
 * card in one RELEASES it and dropping it in the other HOLDS it. Neither is a
 * server's name; the lanes use their own `setId`.
 */
const UP_NEXT_LIST = '__up_next__';
const PENDING_LIST = '__pending__';

/**
 * How many pinned books a lane draws before it folds (Owen's mockup).
 *
 * Four, and the fold is PER LANE: a server with eleven books behind it must not
 * push the server beside it off the bottom of the screen, and "+ 7 more pinned
 * here" is a more useful sentence about that lane than seven more cards are.
 */
const PINNED_FOLD = 4;

/**
 * The widest a row of GPU lanes gets. Three is Owen's number, and it is also
 * the point at which a lane stops having room for its own step ladder.
 */
const LANES_PER_ROW = 3;

/**
 * A row of the Pending column: a book's plan, and which side of the Send-to-
 * queue press it is on. One list, because to the reader they are one kind of
 * thing — *not behind a particular machine* — and the card body is the same
 * `#bookCard` in its two states.
 */
interface PendingEntry {
  plan: BookPlanView;
  staged: boolean;
}

/**
 * WHERE A DROPPED BOOK GOES IN THE ENGINE'S ONE ORDER.
 *
 * `none` is a real answer and not an absence: a book pinned to an EMPTY lane
 * has said nothing about its rank, and moving it anyway — to the back, which is
 * the other plausible reading of "dropped last" — would demote a book for the
 * crime of being given a free machine.
 */
type OrderTarget =
  | { kind: 'none' }
  /**
   * THE FRONT, said outright — what a Ready press means (Owen, 2026-09-20:
   * *"if they click the ready button, it jumps to the top of the queue list
   * and waits for an open gpu"*). It is not `before` the current first book,
   * because by the time the release has landed and main has been re-read the
   * first book may be a different one; "the front" is the durable statement.
   */
  | { kind: 'front' }
  | { kind: 'end' }
  | { kind: 'before'; plan: BookPlanView };

/**
 * WHERE THE DRAWER REMEMBERS WHETHER IT IS OPEN.
 *
 * The renderer's own key, like every other per-machine preference on this side
 * (the library path is the standing example): what a person wants their queue
 * page to look like is a fact about this screen, not about the library, and
 * nothing in main has an opinion about it. Default CLOSED — the page is about
 * what is running, and history that opens itself takes half the sidebar from
 * the list Owen asked to stretch to the bottom.
 */
const FINISHED_OPEN_KEY = 'bookforge.queue.finishedOpen';

/**
 * ONE FINISHED BOOK, with everything it ran today inside it.
 *
 * Owen, 2026-09-20: *"a single block that, when clicked, expand to show which
 * job was done. cleanup, tts, assembly, etc."* — so the unit here is the BOOK
 * and the steps are its contents, which is the opposite of what the table did
 * (one row per step, the title repeated down the page).
 */
interface FinishedBlock {
  /** Stable across re-groupings: the first jobId the book was seen under. */
  key: string;
  title: string;
  cover: string | null;
  /** Oldest first — the order they ran, which is how a chain is read. */
  runs: FinishedRun[];
  /** The worst thing that happened to any step of it. */
  status: 'done' | 'failed' | 'cancelled';
  /** The latest finish in the group. */
  finishedAt?: string;
  /** Every step's own duration, added up: how long the book's work took. */
  took: string;
}

/**
 * Read the drawer's remembered state without letting a storage failure take
 * the page with it. A locked-down or full localStorage is a real thing on a
 * desktop app, and it must cost a preference, never a render.
 */
function readFinishedOpen(): boolean {
  try {
    return localStorage.getItem(FINISHED_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * HOW MANY LANES GO ON EACH ROW, so the GPU slots fill the width the way the
 * local tiles do.
 *
 * Owen, 2026-09-20: *"lets make the gpu slots stretch across the screen the
 * same way cpu slots do. rows of 1, 2, or 3 crucible servers. after 3, it
 * splits into 2 rows of 2, then 2/3, then 3/3, etc."*
 *
 * Three per row at most, then as EVEN a split as the count allows, with the
 * smaller rows first so the widest row is the bottom one:
 *
 *     1 → [1]        4 → [2, 2]      7 → [2, 2, 3]
 *     2 → [2]        5 → [2, 3]      8 → [2, 3, 3]
 *     3 → [3]        6 → [3, 3]      9 → [3, 3, 3]
 *
 * Pure and exported-shaped on purpose: it is the one place the table above is
 * written down, and it takes a COUNT rather than the lanes so nothing about a
 * server can change the shape of the grid.
 */
function laneRowSizes(count: number): number[] {
  if (count <= 0) return [];
  const rows = Math.ceil(count / LANES_PER_ROW);
  const base = Math.floor(count / rows);
  const wide = count % rows;          // how many rows carry one extra
  return Array.from({ length: rows }, (_, i) => (i < rows - wide ? base : base + 1));
}

/**
 * A finished step's place in time, as a number that sorts.
 *
 * A step with no 'finishedAt' sorts LAST rather than first: an unstamped row
 * is one the engine never got to write a time for, and putting it at the head
 * of a chain would claim it ran before the ones that did.
 */
function finishedMs(run: FinishedRun): number {
  if (!run.finishedAt) return Number.POSITIVE_INFINITY;
  const ms = new Date(run.finishedAt).getTime();
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

/** One rung of the step ladder a busy card draws. */
interface ChainRung {
  stepId: string;
  label: string;
  status: StepStatus;
  type: JobType;
  percent: number | null;
  /** What a running step says it is doing (`LadderRung.doing`). */
  doing: string | null;
  /** Finished successfully — the part of the chain a Stop would keep. */
  done: boolean;
  /** Over in moments: drawn with its state and no bar (`BRIEF_STEP_TYPES`). */
  brief: boolean;
}

@Component({
  selector: 'app-queue',
  standalone: true,
  imports: [
    DatePipe, DecimalPipe, NgTemplateOutlet,
    JobStepComponent, JobDetailsComponent, StageBarsComponent,
    DesktopStateSwitchComponent,
    CdkDropList, CdkDropListGroup, CdkDrag, CdkDragHandle, CdkScrollable,
  ],
  template: `
    <!-- ── The toolbar row ─────────────────────────────────────────────────
         HAND-DRAWN, not \'desktop-toolbar\' (2026-09-20). ToolbarItem is a flat
         list of buttons, dropdowns and dividers; what this row has to say is a
         LABELLED STATE — the word "Queue", a segmented pill, and a caption
         underneath that changes with the state — which no combination of those
         item types expresses without lying about which control owns what.

         Everything it presses is the same door it pressed before:
         \'setQueueRunning\' for the pill, \'stopQueue\' for Halt, and
         \'refreshFromBackend\' for the arrow. The queue page is the only page
         with a toolbar of its own shape; every other page still uses the
         component. -->
    <div class="qbar">
      <div class="qstate">
        <span class="qword">Queue</span>
        <!-- Two states of ONE fact (the engine's running latch), drawn as one
             control so it cannot look like two independent buttons. Colour
             carries the meaning: green is moving, amber is holding — never red,
             because pausing throws nothing away.

             PAUSED ACCEPTS ROWS (Owen, 2026-09-19: *"if the queue isn't active
             then it just sits in the active queue doing nothing"*). Send to
             queue is not refused while paused. That is what the caption says,
             and it is why this needed no engine change at all: \'pump()\' has
             always been gated on the latch. -->
        <desktop-state-switch
          label="Queue"
          [running]="tray.isRunning()"
          [wording]="queueState"
          (stateChange)="setQueueRunning($event)"
        />
        <span class="qcaption">{{ stateCaption() }}</span>
      </div>

      <span class="qspacer"></span>

      <!-- The same slot readout the old "On the bench" heading carried. It
           belongs up here now that the bench is two separate bands and neither
           of them can honestly claim the whole count. -->
      <span class="qslots">{{ slotSummary() }}</span>

      <!-- ONE STOPPING GESTURE UP HERE, and it is the destructive one.
           Halt is NOT the latch and never was (Owen, 2026-08-29): it takes the
           card back NOW, cancelling what is running. One button wearing the
           word Pause while doing the halt is how an hour of denoise got
           cancelled to prevent the NEXT hour of denoise. Offered only while
           something is actually running, because there is nothing to halt
           otherwise — and now SAYING HOW MUCH it would stop, behind its own
           rule, so it cannot be pressed as though it were the pill's sibling. -->
      @if (tray.anythingRunning()) {
        <span class="qrule" aria-hidden="true"></span>
        <button
          type="button"
          class="btn halt"
          (click)="halt()"
          title="Stop the queue AND everything it is running, now. Anything stopped resumes from what it has already rendered. To stop just one book, use the Stop on its card."
        >■ Stop running work · {{ runningBooks() }} book{{ runningBooks() === 1 ? '' : 's' }}</button>
      }

      <button
        type="button"
        class="qicon"
        (click)="refresh()"
        aria-label="Refresh the queue"
        title="Re-read the queue from the app’s main process."
      >↻</button>
    </div>

    <div class="page">


      <!-- ── The floor: Pending down the left, the machines on the right ───
           Owen, 2026-09-20: *"maybe pending is along the left side and goes to
           the bottom, like a side bar… the two cpu slots sit at the top, and
           then the GPU slots are in a grid underneath"*.

           ONE cdkDropListGroup around the whole thing, because a book dragged
           out of Pending has to be able to land on any lane and a book dragged
           off a lane has to be able to land back in Pending. The group is what
           connects the lists; nothing here maintains a list of ids. -->
      <div class="layout" cdkDropListGroup>

        <!-- ── THE LEFT COLUMN, FLOOR TO CEILING ──────────────────────────
             Owen, 2026-09-20: *"i think the pending list should stretch to the
             bottom of the tab. like a sidebar."*

             It USED to be 'position: sticky' inside the page's own scroller,
             which is a different thing wearing the same look: it was as tall
             as its contents and slid along as the page moved, so a short queue
             drew a short stub and a long one grew the page until the machines
             beside it scrolled away. Now the aside IS the height of the floor
             beside it, and one scroller inside it carries all three sections —
             Up next, Pending, Completed — in a single flow.

             EACH SECTION IS ITS OWN DROP TARGET, and that is the point rather
             than a detail: Up next means "ready, any machine", Pending means
             "held", and a lane on the right means "ready, that machine". The
             dropdown that used to carry the third answer is gone; where the
             card sits IS the answer, and a drop is how you change it. -->
        <aside class="sidebar">
          <!-- ONE SCROLLER FOR THE WHOLE COLUMN (Owen, 2026-09-20: *"an
               accordion contains them so the user can scroll down and see what
               finished and when"*). Up next, Pending and Completed are three
               sections in ONE flow, so opening Completed is a thing you scroll
               to rather than a second scrollbar appearing inside a drawer.

               'cdkScrollable' is what makes the drag work inside it: CDK finds
               a drop list's scrollable ancestors through the ScrollDispatcher,
               and only registered ones are in that answer. -->
          <section class="slotcol" cdkScrollable>
            <header class="slot-head">
              <div class="slot-line">
                <h2>Queue</h2>
                <span class="slot-count">{{ upNextColumn().length + heldColumn().length }}</span>
              </div>
              <div class="slot-where">Where a book sits is where it runs.</div>
            </header>

            <!-- ── UP NEXT · ANY SLOT ─────────────────────────────────────
                 Owen, 2026-09-20: *"if theyre in the active queue and not the
                 pending queue then they're set automatically to 'any slot' by
                 nature of where they sit. if the user wants to pick a specific
                 slot, they dont do it by dropdown. they drag/drop it to that
                 slot's active queue."*

                 POSITION IS THE ASSIGNMENT. This group is the live queue with
                 no machine named, and dropping a card into it says exactly
                 that — release it if it was staged, un-pin it if it named a
                 server, and put it where the hand let go. The dropdown that
                 used to carry this answer is gone; there is nothing it could
                 say that the column does not. -->
            <section
              class="group"
              cdkDropList
              [cdkDropListDisabled]="reordering()"
              [cdkDropListEnterPredicate]="acceptUnpin"
              (cdkDropListDropped)="onUpNextDrop($event)"
              (cdkDropListEntered)="hoverList.set(upNextList)"
              (cdkDropListExited)="clearHover(upNextList)"
              (mouseenter)="hoverList.set(upNextList)"
              (mouseleave)="clearHover(upNextList)"
            >
              <div class="group-head">
                <span class="gk">Up next</span>
                <span class="gd">· any slot</span>
                <span class="gn">{{ upNextColumn().length }}</span>
              </div>

              @if (dragNote(upNextList); as note) {
                <p class="drop-note">{{ note }}</p>
              }

              @for (plan of upNextColumn(); track plan.key) {
                <article
                  class="card narrow"
                  cdkDrag
                  [cdkDragData]="plan"
                  [cdkDragDisabled]="isLocked(plan)"
                  (cdkDragStarted)="dragStarted(plan)"
                  (cdkDragEnded)="dragEnded()"
                >
                  <!-- HANDLE, not the whole card. The card body carries a
                       Ready/Pending toggle, an X and a step name per row that
                       expands it; making the card itself draggable would arm a
                       drag under every one of those presses.

                       It stays HERE rather than inside the shared body because
                       cdkDrag finds its handle by content query, and a handle
                       rendered from a template declared elsewhere is not in
                       that scope — the card would silently become draggable
                       everywhere. Absent on a book that holds a card: there is
                       nothing a drag of it could honestly mean. -->
                  @if (!isLocked(plan)) {
                    <button
                      type="button"
                      class="grip"
                      cdkDragHandle
                      aria-label="Drag this book onto a machine, down to Pending, or up and down the queue"
                      title="Drag this book onto a machine, down to Pending, or up and down the queue"
                    >⠿</button>
                  }
                  <ng-container
                    [ngTemplateOutlet]="bookCard"
                    [ngTemplateOutletContext]="{ $implicit: plan, staged: false, lane: null }"
                  />
                </article>
              }

              @if (upNextColumn().length === 0) {
                <p class="slot-free">
                  Nothing is ready for a free machine. Press Ready on a book
                  below, or drag one up here.
                </p>
              }
            </section>

            <!-- ── PENDING ────────────────────────────────────────────────
                 Owen: *"the user can grab a queue item and drag it from a gpu
                 slot back to the pending list and it flips from ready to
                 pending again."*

                 So this group is not a parking bay, it is a STATE, and a drop
                 here performs it: un-pin AND hold, which is the same act the
                 toggle's Ready → Pending press makes — down to the dialog it
                 raises when a book has banked work that a return would leave
                 behind. Staged books (never sent at all) sit here too; to the
                 reader they are one kind of thing — *not ready yet*. -->
            <section
              class="group"
              cdkDropList
              [cdkDropListDisabled]="reordering()"
              [cdkDropListEnterPredicate]="acceptHold"
              (cdkDropListDropped)="onPendingDrop($event)"
              (cdkDropListEntered)="hoverList.set(pendingList)"
              (cdkDropListExited)="clearHover(pendingList)"
              (mouseenter)="hoverList.set(pendingList)"
              (mouseleave)="clearHover(pendingList)"
            >
              <div class="group-head">
                <span class="gk">Pending</span>
                <span class="gd">· held until Ready</span>
                <span class="gn">{{ heldColumn().length }}</span>
              </div>

              @if (dragNote(pendingList); as note) {
                <p class="drop-note" [class.no]="holdRefusal(dragging()!) !== null">{{ note }}</p>
              }

              @for (entry of heldColumn(); track entry.plan.key) {
                <article
                  class="card narrow"
                  cdkDrag
                  [cdkDragData]="entry.plan"
                  [cdkDragDisabled]="isLocked(entry.plan)"
                  (cdkDragStarted)="dragStarted(entry.plan)"
                  (cdkDragEnded)="dragEnded()"
                >
                  @if (!isLocked(entry.plan)) {
                    <button
                      type="button"
                      class="grip"
                      cdkDragHandle
                      aria-label="Drag this book up to Up next, or straight onto a machine"
                      title="Drag this book up to Up next, or straight onto a machine"
                    >⠿</button>
                  }
                  <ng-container
                    [ngTemplateOutlet]="bookCard"
                    [ngTemplateOutletContext]="{ $implicit: entry.plan, staged: entry.staged, lane: null }"
                  />
                </article>
              }

              @if (heldColumn().length === 0) {
                <p class="slot-free">Nothing is being held back.</p>
              }
            </section>

            <!-- ── Completed, the third section of the same column ────────
                 Owen, 2026-09-20: *"cards that have finished are at the
                 bottom, maybe separated by a div or something with 'Completed'
                 text, so the user can clearly see theyre done. an accordion
                 contains them so the user can scroll down and see what
                 finished and when."*

                 So it is NOT a drawer pinned to the viewport's edge with a
                 scrollbar of its own — that is two scrollbars in one column
                 and the second one is always the one your wheel does not mean.
                 It is a labelled RULE across the column and then the blocks,
                 in the same flow as Up next and Pending, and "scroll down and
                 see" is literally what it is.

                 THIS REPLACES A TABLE. The old band was a six-column
                 '<table class="ftable">' at the very bottom of the page —
                 below the lanes, below the fold, seen by nobody, written in a
                 shape nothing else here uses, and a book that ran four steps
                 appeared as four unrelated rows sharing a title cell.

                 The BLOCK is the answer to both: one card per BOOK, from the
                 same family as the card it was five minutes ago in Pending,
                 with its steps inside it rather than beside it. The card's own
                 step ladder ('.rung') is what the expansion reuses, because
                 "what this book ran, in order" is the same question a running
                 card answers and must not have two drawings.

                 Only drawn when something finished today — an empty accordion
                 is a control that promises a drawer with nothing in it. -->
            @if (finishedBlocks().length > 0) {
              <section class="finished" [class.open]="finishedOpen()">
                <!-- TWO BUTTONS, not one: the header toggles, and Clear is its
                     own act. Nesting Clear inside the toggle would make it a
                     button in a button (invalid, and a press of it would also
                     open the drawer it just emptied). -->
                <div class="fin-head">
                  <button
                    type="button"
                    class="fin-toggle"
                    [attr.aria-expanded]="finishedOpen()"
                    (click)="toggleFinished()"
                    title="Today’s finished books. Click to open or close."
                  >
                    <span class="chev" aria-hidden="true">▸</span>
                    <!-- OWEN'S WORD, not "Finished today". The rule across the
                         column is what separates the work that is over from the
                         work that is not, and "Completed" is what he called
                         it. The day is still the scope and the Clear button
                         still says so. -->
                    <span class="fin-word">Completed</span>
                    <!-- BOOKS, not steps. The drawer under this header lists
                         books, and a count of the STEPS inside them — which is
                         what the table's heading carried, because the table's
                         rows were steps — would name a number nothing below it
                         adds up to. -->
                    <span class="fin-count">{{ finishedBlocks().length }}</span>
                    @if (finishedFailed() > 0) {
                      <span class="fin-bad">{{ finishedFailed() }} failed</span>
                    }
                  </button>
                  <button
                    type="button"
                    class="btn quiet xs fin-clear"
                    (click)="clearFinished()"
                    title="Clear today’s history. Nothing on disk is touched."
                  >Clear</button>
                </div>

                <!-- THE SLIDE IS 0fr → 1fr on a grid row, not a max-height
                     guess: a max-height animation has to name a number bigger
                     than the content, and any number big enough is also a
                     visibly wrong speed for a short drawer. The clip is what
                     hides the closed content; the list inside it owns the
                     scroll and its own ceiling. -->
                <div class="fin-body">
                  <div class="fin-clip">
                    <div class="fin-list">
                      @for (block of finishedBlocks(); track block.key) {
                        <article class="card narrow fin-card" [class.on]="openFinished() === block.key">
                          <button
                            type="button"
                            class="fin-block"
                            [attr.aria-expanded]="openFinished() === block.key"
                            (click)="toggleFinishedBlock(block)"
                            [title]="'What ' + block.title + ' ran today'"
                          >
                            <!-- ONE AFFORDANCE FOR "there is more under this".
                                 These blocks already expanded downward; they
                                 said so with nothing but a hover. Now they
                                 carry the same chevron the waiting cards grew,
                                 turning the same way. -->
                            <span class="chev" aria-hidden="true">▸</span>
                            @if (block.cover) {
                              <img class="cover" [src]="block.cover" alt="" />
                            } @else {
                              <span class="cover blank" aria-hidden="true"></span>
                            }
                            <div class="min">
                              <div class="title-row"><h3>{{ block.title }}</h3></div>
                              <div class="sub">
                                {{ block.runs.length }} step{{ block.runs.length === 1 ? '' : 's' }}
                                · took {{ block.took }}
                                @if (block.finishedAt) {
                                  · finished {{ block.finishedAt | date:'shortTime' }}
                                }
                              </div>
                            </div>
                            <span
                              class="pill"
                              [class.ok]="block.status === 'done'"
                              [class.bad]="block.status === 'failed'"
                            >{{ block.status }}</span>
                          </button>

                          <!-- WHICH JOB WAS DONE — cleanup, TTS, assembly — in
                               the order it ran, which is the order a person
                               reads a chain in and the reverse of the order the
                               engine hands them over (newest first). -->
                          @if (openFinished() === block.key) {
                            <div class="ladder fin-ladder">
                              @for (run of block.runs; track run.stepId) {
                                <div class="fin-step">
                                  <div class="rung fin-rung" [class.done]="run.status === 'done'">
                                    <span class="rdot" aria-hidden="true"></span>
                                    <span class="rname">{{ run.label }}</span>
                                    <span
                                      class="mk pill"
                                      [class.ok]="run.status === 'done'"
                                      [class.bad]="run.status === 'failed'"
                                    >{{ run.status }}</span>
                                  </div>
                                  <div class="fin-meta">
                                    <span class="fin-num">{{ took(run) }}</span>
                                    @if (run.finishedAt) {
                                      <span aria-hidden="true">·</span>
                                      <span class="fin-num">{{ run.finishedAt | date:'shortTime' }}</span>
                                    }
                                    <!-- The produced file, still a real door:
                                         the table's one genuinely useful cell
                                         was this one, and it is the same
                                         'showInFolder' it always was. -->
                                    @if (run.outputPath; as out) {
                                      <button
                                        type="button"
                                        class="link fin-file"
                                        [title]="out"
                                        (click)="showInFolder(out)"
                                      >{{ fileName(out) }}</button>
                                    }
                                  </div>
                                </div>
                              }
                            </div>
                          }
                        </article>
                      }
                    </div>
                  </div>
                </div>
              </section>
            }
          </section>
        </aside>

        <!-- 'cdkScrollable' EARNS ITS KEEP THE MOMENT THIS COLUMN SCROLLS
             ITSELF. CDK finds a drop list's scrollable ANCESTORS through the
             ScrollDispatcher, and only registered ones are in that answer — so
             without this, a book dragged toward the bottom of the floor would
             hover over a lane that never came up to meet it. Nothing else
             about the drag changed: the group still connects every list. -->
        <div class="floor" cdkScrollable>

          <!-- ── Needs you, at the head of the right column ──────────────
               It used to sit ABOVE the whole floor, which meant one failed
               step pushed Pending, the tiles and every lane down the page —
               the sidebar now runs floor-to-ceiling and nothing may shorten
               it. Here it is the first thing in the column that scrolls, so a
               failure is still the first thing read and the machines below it
               do not move. -->
          @if (tray.failures().length > 0) {
            <section class="band">
              <header class="band-head bad">
                <h2>Needs you · {{ tray.failures().length }}</h2>
              </header>

              @for (run of tray.failures(); track run.stepId) {
                <article class="card failed">
                  <div class="card-head">
                    @if (run.cover) {
                      <img class="cover" [src]="run.cover" alt="" />
                    } @else {
                      <span class="cover blank" aria-hidden="true"></span>
                    }
                    <div class="min">
                      <h3>{{ run.title }} · {{ run.label }}</h3>
                      @if (run.finishedAt) {
                        <div class="sub">Failed {{ run.finishedAt | date:'shortTime' }}</div>
                      }
                    </div>
                    <div class="acts">
                      <button type="button" class="btn bad" (click)="retry(run.stepId)">Retry this step</button>
                      <button type="button" class="btn" (click)="remove(run.jobId)">Remove</button>
                    </div>
                  </div>
                  <p class="error">{{ run.error }}</p>
                </article>
              }
            </section>
          }

          <!-- ── Local slots ───────────────────────────────────────────────
               This machine's own lanes — the 'local-work' CPU pair, and the
               in-app aligner's GPU row when it is on the bench. TILES, not
               lanes, and NOT drop targets: nothing is ever pinned to a CPU
               slot. Work that travels nowhere simply arrives on one, which is
               why those books sit in Pending tagged "CPU" rather than in a
               queue behind a tile. -->
          @if (localLanes().length > 0) {
            <section class="band">
              <header class="band-head">
                <h2>Local slots</h2>
                <span class="note">Assembly, muxing, exports — work this machine does and never sends anywhere.</span>
              </header>
              <div class="tiles">
                @for (lane of localLanes(); track laneKey(lane)) {
                  <article class="lcard tile" [class.idle]="!lane.occupant && !lane.hold">
                    <div class="tile-head">
                      <span class="tile-where">This machine</span>
                      <span class="tile-slot">{{ localSlotLabel(lane) }}</span>
                    </div>
                    <ng-container
                      [ngTemplateOutlet]="slotBody"
                      [ngTemplateOutletContext]="{ $implicit: lane, compact: true }"
                    />
                  </article>
                }
              </div>
            </section>
          }

          <!-- ── GPU slots ─────────────────────────────────────────────────
               ONE LANE PER CRUCIBLE SERVER. Owen, 2026-09-20: *"gpu slots are
               crucible servers, and in this case we have 2, so they should be
               slots 1 of 2 and 2 of 2"* — so the ordinal drawn on a lane head
               is its place among the SERVERS, not 'lane.index'/'lane.of', which
               count slots inside one machine's own pool and read "1 of 1" on
               every card in a two-server bench.

               A Crucible server is a Crucible server wherever it runs (ruling
               7, 2026-09-19), so a loopback engine gets exactly this lane and
               exactly these controls. -->
          @if (gpuLanes().length > 0) {
            <section class="band">
              <header class="band-head">
                <h2>GPU slots · {{ gpuLanes().length }} Crucible server{{ gpuLanes().length === 1 ? '' : 's' }}</h2>
                <span class="note">Drag a book onto a lane to pin it there. Switch one off to keep new work away from it.</span>
              </header>
              <!-- ROWS OF AT MOST THREE, each row sharing the full width —
                   Owen, 2026-09-20: *"lets make the gpu slots stretch across
                   the screen the same way cpu slots do."* The old grid was
                   'repeat(auto-fill, minmax(300px, 1fr))', which packs as many
                   300px lanes as fit and leaves the remainder as white space:
                   two servers on a wide screen drew two narrow cards against an
                   empty right half, and five drew four-and-one. The split is
                   'laneRowSizes' — the table is written there, once — and each
                   row lays its lanes out in equal columns. -->
              @for (row of gpuLaneRows(); track $index) {
                <div class="lanes">
                @for (lane of row; track laneKey(lane)) {
                  <section
                    class="lane"
                    [class.off]="lane.disabled"
                    [class.down]="!lane.disabled && lane.down"
                    cdkDropList
                    [cdkDropListData]="lane"
                    [cdkDropListDisabled]="reordering()"
                    [cdkDropListEnterPredicate]="acceptPin"
                    (cdkDropListDropped)="onLaneDrop(lane, $event)"
                    (cdkDropListEntered)="hoverList.set(lane.setId)"
                    (cdkDropListExited)="clearHover(lane.setId)"
                    (mouseenter)="hoverList.set(lane.setId)"
                    (mouseleave)="clearHover(lane.setId)"
                  >
                    <!-- THE SWITCH, ON THE LANE IT GOVERNS, and only on a lane
                         it can govern. Owen: "each one should have an
                         enable/disable checkbox above it with its name" — and,
                         2026-09-22, "replace it with a running/paused switch,
                         just like the master. the individual ones pause the gpu
                         slots." Same fact, same door; the control now says what
                         the queue will DO with the machine rather than naming a
                         property of it. 'switchOf' answers with the SERVER NAME
                         or null, so nothing on the local tiles gets one: there
                         is no registered server behind them to switch off.

                         THE MASTER SITS ABOVE IT ('masterHold'). With the queue
                         paused a Running server starts nothing either, so the
                         lit side is muted and the tooltip says why — but the
                         switch is NOT rewritten to read Paused and is still
                         pressable. What the operator decided this machine is for
                         is theirs, and it must survive a pause.

                         It writes 'routing.disabled' through the same
                         'setEnabled' the Settings panel has always called. One
                         fact, two doors — and the queue has honoured it all
                         along ('decideWaitFor' holds a named server that is
                         off, and 'any' never tries one).

                         AND 'down' IS A SECOND WORD FOR A SECOND FACT, never
                         for this one. The switch is what the operator decided
                         this machine is for; 'lane.down' is what the machine
                         said when the scheduler last asked it. A sleeping Mac
                         used to draw a lane indistinguishable from a working
                         one, with its books silently never starting. Nothing
                         here writes 'routing.disabled' from it: switching a
                         machine off because it is asleep would leave it off
                         after it woke, and the operator never chose that. -->
                    <header class="lane-head">
                      <span class="lane-name" [title]="lane.down || ''">{{ lane.setLabel }}</span>
                      @if (switchOf(lane); as server) {
                        <desktop-state-switch
                          size="sm"
                          [label]="lane.setLabel"
                          [running]="!lane.disabled"
                          [wording]="serverState"
                          [busy]="switching() === server"
                          [heldReason]="masterHold()"
                          (stateChange)="toggleServer(server, $event)"
                        />
                      }
                      <span class="lane-slot">GPU slot {{ laneOrdinal(lane) }} of {{ gpuLanes().length }}</span>
                      <!-- Per-class bindings, not [class]="tone": a whole-class
                           binding beside a static class attribute is a rule
                           about merging that nobody should have to remember
                           while reading a lane header. -->
                      <span
                        class="lane-state"
                        [class.live]="laneState(lane).tone === 'live'"
                        [class.warn]="laneState(lane).tone === 'warn'"
                        [class.bad]="laneState(lane).tone === 'bad'"
                      >
                        <span class="dot" aria-hidden="true"></span>{{ laneState(lane).word }}
                      </span>
                      @if (lane.thermal; as thermal) {
                        <span class="temp" [class.hot]="thermal.throttleSustained">
                          {{ thermal.tempC }}°C
                          @if (thermal.fanPct !== undefined) { · fan {{ thermal.fanPct }}% }
                        </span>
                      }
                    </header>

                    <!-- The driver's own verdict, not a threshold this app
                         invented. Said above the work because it explains the
                         number below it: a throttled card is why a healthy run
                         misses its band. -->
                    @if (lane.thermal?.throttleSustained) {
                      <div class="hot-note">
                        Running hot — the card is throttling itself, so this run is
                        slower than the machine can go. Check fans and airflow.
                      </div>
                    }

                    <div class="on-card">
                      <div class="on-card-label">On the card now</div>
                      <ng-container
                        [ngTemplateOutlet]="slotBody"
                        [ngTemplateOutletContext]="{ $implicit: lane, compact: false }"
                      />
                    </div>

                    <div class="pinned">
                      <div class="pinned-head">
                        Pinned here · {{ lanePinned(lane).length }}
                      </div>

                      @if (dragNote(lane.setId); as note) {
                        <p class="drop-note" [class.no]="pinRefusal(lane, dragging()) !== null">{{ note }}</p>
                      }

                      @for (plan of laneRows(lane); track plan.key) {
                        <article
                          class="card narrow"
                          cdkDrag
                          [cdkDragData]="plan"
                          (cdkDragStarted)="dragStarted(plan)"
                          (cdkDragEnded)="dragEnded()"
                        >
                          <!-- A RUNNING BOOK CAN BE MOVED TOO (Owen, 2026-10-22): its
                               running step finishes here and the rest of the book
                               follows it to the lane it is dropped on. -->
                          <button
                            type="button"
                            class="grip"
                            cdkDragHandle
                            aria-label="Drag this book to another machine, or up and down this lane"
                            title="Drag this book to another machine, or up and down this lane"
                          >⠿</button>
                          <ng-container
                            [ngTemplateOutlet]="bookCard"
                            [ngTemplateOutletContext]="{ $implicit: plan, staged: false, lane: lane }"
                          />
                        </article>
                      }

                      @if (lanePinned(lane).length === 0) {
                        <p class="pinned-none">Nothing is waiting for this machine.</p>
                      }

                      <!-- THE FOLD IS PER LANE. Expanding one server's queue
                           must not move the server beside it, which is what a
                           page-wide "show all" would do. -->
                      @if (lanePinned(lane).length > laneRows(lane).length) {
                        <button type="button" class="fold" (click)="toggleLaneFold(lane)">
                          + {{ lanePinned(lane).length - laneRows(lane).length }} more pinned here
                        </button>
                      } @else if (lanePinned(lane).length > pinnedFold) {
                        <button type="button" class="fold" (click)="toggleLaneFold(lane)">
                          Show fewer
                        </button>
                      }
                    </div>
                  </section>
                }
                </div>
              }
            </section>
          }

          <!-- ── Routed elsewhere ──────────────────────────────────────────
               An engine forwarding a request to its upstream (crucible PHASE15
               §5.3). Neither this machine's CPU nor a card anybody here owns,
               so it is neither a tile nor a lane you can pin to — drawn as
               tiles, with the section's own words, only when such a lane
               exists. -->
          @for (section of cloudSections(); track section.group) {
            <section class="band">
              <header class="band-head">
                <h2>{{ section.heading }}</h2>
                <span class="note">{{ section.note }}</span>
              </header>
              <div class="tiles">
                @for (lane of section.lanes; track laneKey(lane)) {
                  <article class="lcard tile" [class.idle]="!lane.occupant && !lane.hold">
                    <div class="tile-head">
                      <span class="tile-where">{{ lane.setLabel }}</span>
                      <span class="tile-slot">slot {{ lane.index }} of {{ lane.of }}</span>
                    </div>
                    <ng-container
                      [ngTemplateOutlet]="slotBody"
                      [ngTemplateOutletContext]="{ $implicit: lane, compact: true }"
                    />
                  </article>
                }
              </div>
            </section>
          }

          <!-- NOTHING AT ALL, at the foot of the floor. The lane layout
               above draws machines whether or not anything is queued, so this
               only replaces the whole floor when there is no work, no failure
               and no machine holding anything.

               It sat BELOW the layout until the sidebar grew to full height;
               with '.page' a fixed-height flex column there is no "below" any
               more, so it lives at the end of the column that scrolls. -->
          @if (visiblePlans().length === 0 && busyLanes() === 0 && tray.failures().length === 0
               && tray.pending().length === 0) {
            <section class="band">
              <div class="empty">
                <h2>Nothing is queued</h2>
                <p>
                  Narrate a book from its versions page, or order a read in the Foundry window.
                  Work started anywhere in BookForge is scheduled here.
                </p>
              </div>
            </section>
          }
        </div>
      </div>

      <!-- ── What is on a slot ──────────────────────────────────────────────
           ONE body for a tile and for a lane's "On the card now", because a
           slot is a slot: the same occupant, the same measurements, the same
           three empty states (held off, free, or simply nothing wants it). The
           'compact' flag drops the step ladder, which a 2-across tile has no
           room for and a CPU assembly has little to say in. -->
      <ng-template #slotBody let-lane let-compact="compact">
        @if (lane.occupant; as busy) {
          <div class="lcard-book">
            @if (lane.cover) {
              <img class="cover lg" [src]="lane.cover" alt="" />
            } @else {
              <span class="cover lg blank" aria-hidden="true"></span>
            }
            <div class="min grow">
              <div class="act">{{ busy.verb }} <span>· {{ busy.label }}</span></div>
              <div class="sub">{{ busy.title }}</div>
            </div>
            <!-- The percentage alone up here. The ETA is down in the
                 measurements (Owen, 2026-08-22): it is a measurement, it
                 belongs with the others. -->
            <div class="right">
              @if (busy.percent !== null) {
                <div class="pct">{{ busy.percent | number:'1.0-0' }}%</div>
              }
            </div>
            <!-- THE RUNNING CARD'S FOLD. Owen asked for the book cards to
                 collapse to a single unit; this one is the exception that
                 opens — its ladder is the live progress, which is the one case
                 where the detail is what the reader came for. It still closes,
                 through the same signal and the same chevron, because a lane
                 whose book has six steps is six rows tall whether or not
                 anyone is reading them. Drawn only when there is a ladder to
                 fold: a single-step run has none. -->
            @if (!compact && chainFor(busy.jobId).length > 1) {
              <button
                type="button"
                class="lane-chev"
                [class.open]="occupantOpen(busy.jobId)"
                [attr.aria-expanded]="occupantOpen(busy.jobId)"
                [attr.aria-label]="'The steps ' + busy.title + ' runs'"
                (click)="toggleOccupantChain(busy.jobId)"
                title="The steps this book runs. Click to open or close."
              ><span class="chev" aria-hidden="true">▸</span></button>
            }
            <!-- STOP, TOP RIGHT, POSITIONED LIKE AN X (Owen, 2026-09-20: *"put
                 Stop in the top right, positioned like its an X. and keep it
                 short"*). It is the narrow act and the tooltip says so: the
                 queue keeps running, the book keeps what it rendered.

                 It is NOT wired to 'returnToPending', which resets progress —
                 a known engine defect (PK16) being fixed on its own. A stopped
                 book stays exactly where it is, held, with "Start this book".
                 Asking first, because what a stop keeps is the only thing
                 worth knowing before pressing it. -->
            <button
              type="button"
              class="stop-x"
              (click)="stopLane(lane)"
              title="Stops this step and frees the card. The book keeps everything it has rendered; Start picks it up from there."
            >■ Stop</button>
          </div>

          <div class="bar" [class.dim]="busy.percent === null">
            <i [style.width.%]="busy.percent ?? 0"></i>
          </div>

          <!-- The stage breakdown, because the headline number alone cannot
               show life: an Orpheus batch reports no completions for minutes
               while the stages under it are moving. Drawn by the same
               'app-stage-bars' the expanded step readout uses, so a stage
               cannot read one way here and another there. -->
          @if (busy.stages.length > 0) {
            <app-stage-bars
              [stages]="busy.stages"
              [detail]="tray.detailFor(lane) || undefined"
              [prep]="busy.prep"
            />
          } @else {
            @if (tray.detailFor(lane); as detail) {
              <div class="detail">{{ detail }}</div>
            }
            <!-- Inside the PREPARING stage, before e2a exists. "Preparing
                 book" is honestly at 0% while the number-normalization pass
                 walks the whole book through a local model, which on a long
                 book is minutes of a card that otherwise says nothing. -->
            @if (busy.prep; as prep) {
              <div class="batch-row">
                @if (prepFraction(prep) !== undefined) {
                  <span class="bar thin batch">
                    <i [style.width.%]="prepFraction(prep)! * 100"></i>
                  </span>
                }
                <span class="batch-text">{{ prepLabel(prep) }}</span>
              </div>
            }
          }

          <!-- THE STEP LADDER — where this book has got to in its own chain.
               Read off the mirror rather than off 'plan.steps', because a
               plan drops terminal steps by construction ('plansOf' skips
               them) and the rung a reader most wants is the one that is
               already DONE: it is the part a stop would keep. -->
          @if (!compact && occupantOpen(busy.jobId)) {
            @if (chainFor(busy.jobId); as chain) {
              @if (chain.length > 1) {
                <div class="ladder live">
                  @for (rung of chain; track rung.stepId) {
                    <div class="rung" [class.now]="rung.status === 'running'" [class.done]="rung.done">
                      <span class="rdot" aria-hidden="true"></span>
                      <span class="rname">{{ rung.label }}</span>
                      @if (rung.status === 'running' && rung.brief) {
                        <span class="rval span">now</span>
                      } @else if (rung.status === 'running') {
                        <span class="bar thin"><i [style.width.%]="rung.percent ?? 0"></i></span>
                        <span class="rval">
                          @if (rung.percent !== null) { {{ rung.percent | number:'1.0-0' }}% } @else { now }
                        </span>
                      } @else {
                        <span class="rval span">{{ rung.done ? 'done' : 'waiting' }}</span>
                      }
                    </div>
                    @if (rung.doing; as doing) {
                      <div class="rdoing" [title]="doing">{{ doing }}</div>
                    }
                  }
                </div>
              }
            }
          }

          <!-- The measurements. Rate is the number a long render is judged by;
               absent until an honest window exists, never estimated.

               Drawn whenever the slot is busy, rather than only when something
               has been measured: the ETA cell always says something — a
               duration or "not timed yet" — and a row that appeared partway
               through a run would move every other number down the card at the
               moment the reader was watching them. -->
          <div class="measures">
            @if (lane.count) {
              <!-- CHUNKS, not sentences. lane.count is
                   chunksCompletedInJob/totalChunksInJob, and a chunk packs 2-3
                   sentences — so this read ~3.6x lower than the book's real
                   sentence count and disagreed with the sent/min beside it,
                   which IS raw sentences (Owen, 2026-08-20). -->
              <div class="ro"><div class="k">{{ lane.countNoun }}</div><div class="v">{{ lane.count }}</div></div>
            }
            @if (lane.speed) {
              <div class="ro"><div class="k">Rate</div><div class="v">{{ lane.speed }}</div></div>
            }
            @if (lane.elapsed) {
              <div class="ro"><div class="k">Elapsed</div><div class="v">{{ lane.elapsed }}</div></div>
            }
            <!-- THE WHOLE RUN'S CLOCK. Elapsed above is this step's; a book
                 that narrated for an hour and is now assembling would read a
                 few minutes there. Total is every step of the run, added up
                 (Owen, 2026-10-18: "i'd like to be able to look at the time
                 elapsed total to see how long the whole job took"). A run of
                 one step has no second number to show. -->
            @if (runTotal(busy.jobId); as total) {
              <div class="ro"><div class="k">Total</div><div class="v">{{ total }}</div></div>
            }
            <!-- Last, and pushed to the right edge so it lands under the stage
                 rows' "done" column. Elapsed and ETA end up beside each other,
                 which is the pairing a person actually reads: how long this has
                 taken, and how long is left. -->
            <div class="ro eta-ro">
              <div class="k">ETA</div>
              <div class="v">{{ lane.eta ?? 'not timed yet' }}</div>
            </div>
          </div>
        } @else if (lane.shadow; as sh) {
          <!-- SOMEBODY ELSE'S WORK ON THIS CARD (Owen, 2026-09-26: "poll
               crucible to see if something is holding a lease. if it is, show
               it as a shadow in the bookforge queue with a progress bar").
               Drawn where our own occupant would be, ghosted, with no Stop:
               it is not ours to stop. A job has a denominator and gets a
               real bar; a lease or a stream has none, and its bar moves
               without claiming a number. Our own book waiting behind it says
               so underneath. -->
          <div class="shadow-card" title="Not a BookForge queue row: another client is using this card. The queue takes it as soon as they let go.">
            <div class="lcard-book">
              <span class="cover lg blank shadow-cover" aria-hidden="true"></span>
              <div class="min grow">
                <div class="act">{{ shadowVerb(sh) }} <span>· {{ sh.holder ?? 'another client' }}</span></div>
                <div class="sub">{{ sh.what }}</div>
              </div>
              <div class="right">
                @if (sh.progress !== null) {
                  <div class="pct">{{ sh.progress * 100 | number:'1.0-0' }}%</div>
                }
              </div>
            </div>
            <div class="bar" [class.sweep]="sh.progress === null">
              <i [style.width.%]="sh.progress === null ? 30 : sh.progress * 100"></i>
            </div>
            @if (sh.message) {
              <div class="detail">{{ sh.message }}</div>
            }
            @if (shadowElapsed(sh); as elapsed) {
              <div class="measures">
                <div class="ro"><div class="k">Elapsed</div><div class="v">{{ elapsed }}</div></div>
              </div>
            }
            @if (lane.hold) {
              <p class="why-long">{{ lane.hold }}</p>
            }
          </div>
        } @else if (lane.hold) {
          <div class="held-off">
            <div class="act warn-text">Waiting for the card</div>
            <p class="why-long">{{ lane.hold }}</p>
          </div>
        } @else {
          <div class="free">
            <div class="free-head">Free</div>
            <div class="free-sub">Nothing queued wants this slot.</div>
          </div>
        }
      </ng-template>

      <!-- ── The book card, every list ──────────────────────────────────────
           Declared once and rendered by the Pending column (staged books with
           staged: true, released ones with false) and by every lane's pinned
           list. The WRAPPER stays with each list because every list here is a
           drop list and cdkDrag must be its own child.

           'lane' is the lane this card is drawn ON, or null in Pending. It is
           passed so a Stop can say which card it frees, not so the body can
           decide anything differently. -->
      <ng-template #bookCard let-plan let-staged="staged" let-lane="lane">
        <!-- ── ONE SMALL RECTANGLE, AND THE STEPS UNDER IT ──────────────────
             Owen, 2026-09-20: *"the whole card can be a rectangle that
             collapses down to see the tasks under it if the user wants to.
             otherwise its a single small unit, so it doesnt clutter
             everything"* — and, shown the Completed blocks: *"like the
             completed cards. this is a good size and structure. it expands
             downward to show more info. compact."*

             So this IS the Completed block, not a second drawing of one: the
             same row shape, the same cover, the same title with one muted line
             under it, the same pill holding the right edge, the same downward
             expansion. A book waiting, a book running and a book that finished
             are the same object at three moments, and the page had grown three
             shapes for it. The shared rules are written once, on
             '.fin-block, .book-block', so the two cannot drift apart.

             WHAT THE COLLAPSED ROW ANSWERS, in the order it is asked: which
             book (cover, title), what it will do and where that has got to
             (one muted line — the chain for a book not sent yet, the running
             step and its ETA for a live one, and the machine it is bound to),
             and what can be done about it (the Ready/Pending pill, and the ✕
             beside it). Everything else — the ladder, each step's reason, each
             step's own controls — is behind the chevron, because a column of
             ten books is the normal case and detail on all ten at once is the
             clutter this card exists to remove.

             THE LADDER IS OPEN BY DEFAULT ON A BOOK THAT IS RUNNING, and only
             there: its steps are the live progress, which is the one case
             where the detail is what the reader came for. It still collapses —
             see 'planOpen', where the signal holds the books whose fold is
             FLIPPED from that default rather than the ones that are open, so a
             press means the same thing on either kind of card. -->
        <div class="book-block" [class.open]="planOpen(plan)">
          <button
            type="button"
            class="book-open"
            [attr.aria-expanded]="planOpen(plan)"
            [attr.aria-label]="'The steps ' + plan.title + ' runs'"
            (click)="togglePlanChain(plan)"
            title="The steps this book runs. Click to open or close."
          >
            <span class="chev" aria-hidden="true">▸</span>
            @if (plan.cover) {
              <img class="cover" [src]="plan.cover" alt="" />
            } @else {
              <span class="cover blank" aria-hidden="true"></span>
            }
            <div class="min">
              <div class="title-row">
                <h3>{{ plan.title }}</h3>
                <!-- CPU, on a book that travels nowhere. It is in the sidebar
                     with everything else waiting for a free machine, and
                     without this tag it would look like a book that simply has
                     not been given a server — which is the one thing it can
                     never be given. A pass or an assembly runs on this
                     machine's local slots; there is nothing to pin it to. -->
                @if (!plan.travels) {
                  <span
                    class="cpu-tag"
                    title="This book's work runs on this machine's CPU slots. It cannot be pinned to a Crucible server."
                  >CPU</span>
                }
              </div>
              <!-- THE ONE META LINE. 'bookLine' is the only place it is
                   composed, so "4 steps · TTS 41m left · on <machine>" and the
                   finished block's "4 steps · finished 7:52 PM" stay the same
                   sentence in two tenses. The venue rode here from the "Runs
                   on" chip that used to have a row of its own in a decision
                   column: it is a standing fact about where the book sits,
                   which is exactly what this line is for. -->
              <div class="sub">{{ bookLine(plan, staged) }}</div>
            </div>
          </button>

          <!--
            THE RIGHT EDGE, WHERE THE FINISHED BLOCK PUTS ITS STATUS.

            ── READY / PENDING — ONE PILL, TWO STATES (Owen, 2026-09-20) ─────

            *"the send to queue button should be a toggle that says something
            like 'ready' or 'pending' maybe. … if they click the ready button,
            it jumps to the top of the queue list and waits for an open gpu."*
            And the other way: *"the user can grab a queue item and drag it
            from a gpu slot back to the pending list and it flips from ready to
            pending again."*

            It replaced three primaries that were three words for two states —
            "▶ Send to queue" on a staged card, "▶ Start this book" on a held
            one, "Move to top" on a ready one — plus a "Send back to Pending"
            buried in a menu. It was a two-button segmented control until this
            card collapsed: two buttons and their labels are ~130px, and in a
            320px sidebar that is most of the room the title needs. One pill
            says which state the book is IN and flips on press, which is what
            the segment said, in the shape the block beside it already uses for
            a status.

            READY MEANS THE TOP OF THE LIST, not merely membership: the engine
            claims work by walking 'jobs[]' from the front, so "I pressed
            Ready" and "this one next" are the same sentence. It goes through
            the same 'applyPlanOrder' a drag does.

            THE BUTTON SAYS WHAT IT DOES (Owen, 2026-09-25): "Move to pending"
            on a book in the queue, "Move to queue" on one in Pending. It used
            to name the state it was in ("Ready" / "Pending"), which read as a
            label rather than a press.

            Drawn only where it can be honoured. A book that holds a card is
            locked and its control is Stop; the lock's sentence is the pill's
            tooltip, which is where a hand that failed to drag it looks.
          -->
          <div class="book-right">
            @if (runningSteps(plan) > 0) {
              <button
                type="button"
                class="btn stop xs"
                (click)="stopBookAsked(plan, lane)"
                title="Stop what this book is running, give up its card and move it to Pending. It keeps everything it has rendered; Move to queue picks it up from there. The rest of the queue carries on."
              >■ Stop</button>
            } @else if (isLocked(plan)) {
              <span class="pill" [title]="lockedReason(plan)">on a card</span>
            } @else {
              <button
                type="button"
                class="pill state"
                [class.on]="isReady(plan, staged)"
                [attr.aria-pressed]="isReady(plan, staged)"
                (click)="setReady(plan, staged, !isReady(plan, staged))"
                [title]="readyHint(plan, staged)"
              >{{ isReady(plan, staged) ? 'Move to pending' : 'Move to queue' }}</button>
              <!-- ── THE ✕ ──────────────────────────────────────────────
                   Owen, 2026-09-20: *"get rid of the 'staged' text in the top
                   right and replace it with an X. if the user hits X, it
                   removes it from the queue completely."*

                   Beside the pill rather than absolutely placed in the card's
                   corner, because the card no longer has a corner to spare —
                   it is one row high. Neutral rather than red: red on this
                   page is a failure that has already happened, and this
                   removes a book that has not run. ONE ACT whichever state the
                   card is in: 'removeFromQueue' takes every run of the book
                   out, and nothing already rendered is deleted. -->
              <button
                type="button"
                class="kill-x"
                (click)="removeFromQueue(plan)"
                [attr.aria-label]="'Remove ' + plan.title + ' from the queue'"
                title="Take this book out of the queue altogether. Nothing already rendered is deleted."
              >✕</button>
            }
          </div>
        </div>

        @if (planOpen(plan)) {
          <!-- THE WHOLE CHAIN, finished steps included (Owen, 2026-11-06: *"a list
               of done/to do items for this book"*). 'plan.ladder' is the bench's;
               a rung that is still scheduled is drawn with its controls from
               'plan.steps', and a finished one as a quiet row that says so. -->
          <div class="chain">
            @for (rung of plan.ladder; track rung.stepId) {
              @let step = plannedOf(plan, rung.stepId);
              @if (step === null) {
                <div class="cstep finished-step">
                  <span class="spine" aria-hidden="true"></span>
                  <span class="sdot" [class.done]="rung.status === 'done'" [class.bad]="rung.status === 'failed'"
                        aria-hidden="true"></span>
                  <span class="cname plain">{{ rung.label }}</span>
                  <span class="cmid"></span>
                  <span class="cright">{{ finishedWord(rung) }}</span>
                </div>
              } @else if (staged) {
                <!-- Names only. Nothing staged has a queue position, a slot, or
                     a reason to be still beyond "not sent yet" — and the line
                     above already carries that, once. -->
                <div class="cstep staged-step">
                  <span class="spine" aria-hidden="true"></span>
                  <span class="sdot held" aria-hidden="true"></span>
                  <span class="cname plain">{{ step.label }}</span>
                </div>
              } @else {
                <div class="cstep" [class.on]="step.status === 'running'">
                  <span class="spine" aria-hidden="true"></span>
                  <span
                    class="sdot"
                    [class.run]="step.status === 'running'"
                    [class.wait]="step.status === 'waiting' || step.status === 'queued'"
                    [class.held]="step.status === 'held'"
                    aria-hidden="true"
                  ></span>

                  <!--
                    HOW LONG, BESIDE THE TASK WORD — Owen, 2026-09-20: *"if
                    it's timed we can give a small time estimate next to (not
                    under) the task so the user can see it."*

                    It used to sit at the right edge with the percentage, a
                    column away from the name it was about, under a
                    "not timed on this book" printed on every step that had
                    never run — which is most of the steps on the page. Now:
                    nothing when there is no measurement, and one small muted
                    phrase against the label when there is.

                    The name is the flexible half of this pair, so a long label
                    ellipsises and the duration — the part a person is here
                    for — is never the part that gets cut. 'etaFor' is null
                    unless the step is running: an ETA for a run that has not
                    started would be a prediction with nothing behind it.
                  -->
                  <span class="cnamewrap">
                    <button type="button" class="cname" (click)="toggleStep(step.stepId)">
                      {{ step.label }}
                    </button>
                    @if (voiceFor(step.stepId); as voice) {
                      <span class="ceta cvoice" [title]="'Narrated by ' + voice">· {{ voice }}</span>
                    }
                    @if (etaFor(step.stepId); as eta) {
                      <span class="ceta">· {{ eta }}</span>
                    }
                  </span>

                  <!--
                    WHY IT IS STILL — but only when the answer is not already
                    in the shape of the list. Owen, 2026-09-20: *"the 'waiting
                    for [x] to finish' can be removed too. the user can tell
                    that by how the line is structured."* The ladder is drawn
                    in chain order with a spine down it, so "waiting for the
                    step above" is a sentence the drawing has already made.

                    The rest stay, because they carry what the order cannot: an
                    admission hold ("waiting for the card"), a machine that is
                    not answering, a queue that is paused, a step you stopped
                    and where it stopped, a book held behind something that is
                    not simply the rung above it. 'stepReason' is the one place
                    that decides.

                    And a step with no reason at all now says nothing. It used
                    to print "on the bench" as filler: a running step's state
                    is its progress, and a queued step with nothing to say says
                    nothing.
                  -->
                  <span class="cmid">
                    @if (stepReason(step); as reason) {
                      <span class="why" [class.warn]="reason.kind === 'admission'">
                        <span class="dot" aria-hidden="true"></span>{{ reason.sentence }}
                      </span>
                    }
                  </span>

                  <span class="cright">
                    @if (step.status === 'running' && step.percent !== null) {
                      <span class="bar thin cbar"><i [style.width.%]="step.percent"></i></span>
                    }
                    @if (step.percent !== null) {
                      {{ step.percent | number:'1.0-0' }}%
                    } @else if (step.status === 'running') {
                      now
                    }
                    <!--
                      THE PER-STEP CONTROLS APPEAR ON HOVER OR FOCUS. A book of
                      four steps drew four red buttons in a stripe at the right
                      edge, none of them near the thing they act on, and none of
                      them the thing a reader came to this row for — which is
                      the name, the reason and the percentage.

                      Faded, not display:none, so the keyboard can still reach
                      them: a button removed from the flow cannot be tabbed to,
                      and :focus-within is what brings it back. Always drawn on
                      a coarse pointer, which has no hover to give.
                    -->
                    <span class="ctl">
                      @if (step.startable) {
                        <button type="button" class="btn go xs" (click)="start(step.stepId)">
                          ▶ {{ step.reason?.kind === 'stopped' ? 'Resume' : 'Start' }}
                        </button>
                      }
                      <!-- Every step in the chain can be dropped on its own, and
                           the word changes with what dropping it MEANS: a running
                           step is stopped (and keeps what it rendered), a waiting
                           one is skipped — taken out of the queue. Same call
                           either way — the engine settles a cancelled step held. -->
                      @if (step.status === 'running') {
                        <button
                          type="button"
                          class="btn stop xs"
                          (click)="stopStep(step.stepId)"
                          title="Stop this step and free its slot. It keeps what it has rendered; Start resumes from there."
                        >■ Stop</button>
                      } @else {
                        <button
                          type="button"
                          class="btn quiet xs"
                          (click)="cancelStep(step.stepId)"
                          title="Take this step out of the queue. Nothing already rendered is deleted."
                        >✕ Skip</button>
                      }
                    </span>
                  </span>
                </div>
                @if (rung.doing; as doing) {
                  <div class="cdoing" [title]="doing">{{ doing }}</div>
                }

                @if (expanded().has(step.stepId)) {
                  @if (rowFor(step.stepId); as row) {
                    <div class="expand">
                      <div class="expand-cols">
                        <app-job-step [job]="row" [expanded]="true" />
                        <app-job-details [job]="row" (showInFolder)="showInFolder($event)" />
                      </div>
                    </div>
                  } @else {
                    <div class="expand">
                      <p class="sub">This step has not reported anything yet.</p>
                    </div>
                  }
                }
              }
            }
          </div>
        }
      </ng-template>
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
      min-height: 0;
    }

    /* THE PAGE NO LONGER SCROLLS — its two columns do (Owen, 2026-09-20:
       *"i think the pending list should stretch to the bottom of the tab. like
       a sidebar"*).

       While '.page' owned 'overflow-y', "the bottom of the tab" was not a place
       anything could reach: every column was as tall as its own contents and
       the page grew to the tallest of them. So the page is now a FIXED-HEIGHT
       flex column that clips, '.layout' inside it takes the whole remainder,
       and the scroll is pushed down one level to the two things that actually
       have lists in them — the pending column and the floor. Below 960px this
       is all undone and the page scrolls again (see NARROW). */
    .page {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      padding: 4px 20px 14px;
      background: var(--bg-base);
    }

    /* ── The queue page's own toolbar row ──────────────────────────────────
       Matching 'desktop-toolbar' exactly where it can — same ground, same
       bottom rule, same left padding — because it sits where that component
       sits on every other page and must not read as a different chrome. What
       it adds is the LABELLED state: a word, a pill, and a caption that
       changes with the state. */
    .qbar {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
      padding: 8px 12px;
      background: var(--bg-toolbar);
      border-bottom: 1px solid var(--border-subtle);
      flex-wrap: wrap;
    }

    .qstate { display: flex; align-items: center; gap: 10px; min-width: 0; }

    .qword {
      font-size: 0.6875rem;
      font-weight: 700;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: var(--text-tertiary);
    }

    .qcaption {
      font-size: 0.75rem;
      color: var(--text-muted);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .qspacer { flex: 1; }

    .qslots {
      font-size: 0.6875rem;
      color: var(--text-tertiary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    /* A REAL RULE between the state control and Halt (Owen's mockup). They are
       not siblings: one says whether the queue admits work, the other cancels
       what is on the cards right now, and side by side with nothing between
       them the second reads as the third position of the first. */
    .qrule {
      width: 1px;
      height: 22px;
      background: var(--border-default);
      flex: none;
    }

    /* Halt, outlined in the danger colour and never filled: filled red is what
       this page uses for a failure that already happened. */
    .btn.halt {
      border-color: var(--color-danger);
      color: var(--color-danger);
      font-weight: 600;
    }
    .btn.halt:hover { background: var(--warning-bg); color: var(--color-danger); }

    .qicon {
      font-family: inherit;
      font-size: 0.9375rem;
      line-height: 1;
      width: 30px;
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--border-default);
      background: var(--bg-surface);
      color: var(--text-secondary);
      cursor: pointer;
      flex: none;
    }
    .qicon:hover { color: var(--text-primary); border-color: var(--border-strong); }

    .min { min-width: 0; }
    .grow { flex: 1; }

    /* ── Bands ─────────────────────────────────────────────────────────── */

    .band { margin-top: 20px; }

    /* CENTRED, not baseline: the band head now carries controls — the
       Running/Paused switch and Clear finished — and a button's baseline is
       nowhere near its heading's. */
    .band-head {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 10px;
      min-height: 26px;
    }

    .band-head h2 {
      margin: 0;
      font-size: 0.6875rem;
      font-weight: 700;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: var(--text-tertiary);
    }

    .band-head.bad h2 { color: var(--color-danger); }

    .band-head .note {
      margin-left: auto;
      font-size: 0.6875rem;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      gap: 10px;
    }

    /* A note that BELONGS TO THE HEADING rather than holding the right edge.
       The bench's "3 of 6 slots in use" is a readout and stays right; Pending,
       Finished reads as "<band> · <count> — <what that means>", and
       their right edge is where the band's control goes. */
    .band-head .note.left { margin-left: 0; }

    .band-right {
      margin-left: auto;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    /* ── Running / Paused ──────────────────────────────────────────────────
       The pill itself is the desktop-state-switch component since 2026-09-22 —
       its styles went with it, because the lane headers and the Settings rows
       draw the same control, and three copies of one border-radius is three
       chances to disagree. */

    /* ── Cards ─────────────────────────────────────────────────────────── */

    /* NOT overflow:hidden any more: the overflow menu hangs below its
       button and clipping it to the card would hide the one control the card
       face no longer carries. Relative because the drag grip is placed against
       this edge. */
    .card {
      position: relative;
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      margin-bottom: 10px;
    }

    .card.failed {
      border-color: var(--color-danger);
      background: var(--bg-elevated);
    }

    /* The Needs-you card, which is one line of facts and two buttons and wants
       none of the two-column machinery below. */
    .card-head {
      display: flex;
      align-items: center;
      gap: 11px;
      padding: 11px 14px;
    }

    .card-head h3 {
      margin: 0;
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .sub { font-size: 0.6875rem; color: var(--text-tertiary); }

    /* The book card's own sub-line only. The lane cards use .sub as well, and
       those were not the ones that were hard to read — scoping this keeps the
       GPU/CPU slots exactly as they were. */
    .card-head .sub { font-size: 0.8125rem; }

    /* THE META LINE IS ALWAYS ONE LINE. A collapsed card is a fixed small
       rectangle; a sub that wrapped (a long step label, a long venue) grew it
       into a paragraph (Owen, 2026-09-20). It ellipsises instead — the ladder
       the card opens to carries the full text. */
    .book-open .sub {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }

    .acts { margin-left: auto; display: flex; gap: 6px; flex: none; align-items: center; }

    /* THE X, BESIDE THE PILL — neutral rather than red: red on this page is a
       failure that has already happened, and this takes out a book that has
       not run. It was absolutely placed in the card's top-right corner; the
       card is one row high now and has no corner to spare, so it sits at the
       end of the row with the control it qualifies. Faded until the card is
       under the hand or holds focus, so a column of ten books is not a column
       of ten ✕. */
    .kill-x {
      flex: none;
      font-family: inherit;
      font-size: 0.6875rem;
      line-height: 1;
      padding: 3px 5px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.12s, color 0.12s;
    }

    .card:hover .kill-x,
    .card:focus-within .kill-x { opacity: 1; }
    .kill-x:hover { color: var(--color-danger); background: var(--warning-bg); }

    /* A touch screen has no hover to give. */
    @media (hover: none) { .kill-x { opacity: 1; } }

    /* ── The book card: ONE ROW, and the steps behind a chevron ────────────
       Owen, 2026-09-20: *"the whole card can be a rectangle that collapses
       down to see the tasks under it if the user wants to. otherwise its a
       single small unit, so it doesnt clutter everything"*, and on the
       Completed blocks: *"like the completed cards. this is a good size and
       structure. it expands downward to show more info. compact."*

       WHAT THIS REPLACED: a two-column grid — a fluid book on the left, a
       300px decision column on the right holding a venue row and a segmented
       toggle — about 110px tall per book with its chain drawn under it. Ten
       pending books were a page of their own, and nine of those chains were
       detail nobody had asked for.

       The row shape is declared ONCE for the waiting card and the finished
       block: same padding, same gap, same cover, same two lines, same pill at
       the right edge. A book waiting and the same book an hour later in the
       drawer below cannot drift apart, because there is one rule. */
    .fin-block,
    .book-block {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 8px 10px;
    }

    /* The drag grip is placed against the card's left edge, so the book side
       starts clear of it — the same 24px whether or not a grip is drawn, so a
       staged card's title lines up with a live one's. */
    .book-block { padding-left: 24px; }

    /* THE WHOLE BOOK SIDE IS THE DISCLOSURE. A chevron on its own is a 10px
       target beside a row of text that looks pressable and is not; this way
       the press lands wherever the eye already is, and the keyboard gets one
       button carrying aria-expanded rather than a glyph that answers nothing.
       The controls sit OUTSIDE it: a button inside a button is invalid, and a
       press meant for Ready would also fold the card. */
    .book-open {
      font-family: inherit;
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 0;
      border: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
      text-align: left;
    }

    .book-right { flex: none; display: flex; align-items: center; gap: 4px; }

    .fin-block:hover h3,
    .book-open:hover h3 { color: var(--accent); }

    /* The tag is NOT inside the h3: the title ellipsises, and a tag inside it
       would be the first thing a long title ate. */
    .title-row { display: flex; align-items: center; min-width: 0; }

    /* CPU — a book that travels nowhere, sitting in the sidebar with the books
       that are waiting for a card. The tag is the difference. */
    .cpu-tag {
      flex: none;
      margin-left: 8px;
      font-size: 0.5625rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-secondary);
      background: var(--bg-subtle);
      border: 1px solid var(--border-subtle);
      border-radius: 4px;
      padding: 1px 6px;
    }

    /* READY / PENDING, in the slot the finished block gives its status word.
       It wears the pill's shape because it is the same KIND of fact — one
       word for the state the book is in — and it earns a hover and a pointer
       because, unlike DONE, it is pressable and flips. */
    .pill.state {
      font-family: inherit;
      border: 1px solid transparent;
      padding: 2px 9px;
      font-weight: 600;
      cursor: pointer;
    }

    .pill.state:hover { border-color: var(--border-strong); color: var(--text-primary); }
    .pill.state.on { background: var(--accent-subtle); color: var(--accent); }
    .pill.state.on:hover { border-color: var(--accent); color: var(--accent); }

    /* ── A card inside a 300px lane ────────────────────────────────────────
       The row shape needs no narrowing — it is one row at any width — so what
       is left here is the chain it opens, which still has four columns to fit
       into a 280px card. TIGHT BETWEEN CARDS: 8px, the gap the Completed
       blocks use, so a column of ten reads as ten units rather than ten
       paragraphs. */
    .card.narrow { margin-bottom: 8px; }
    /* THE DRAWER, RULED OFF FROM THE ROW ABOVE IT — the same line and the same
       padding the Completed block's ladder uses, so opening either one looks
       like opening the same thing. */
    .card.narrow .chain {
      padding: 8px 10px;
      border-top: 1px solid var(--border-subtle);
    }
    /* The chain row wraps instead of trying to hold four columns in 280px:
       name on one line, then the reason and the numbers under it. 'justify-self'
       comes off .cright because there is no flexible column left to push it
       against. */
    .card.narrow .cstep { grid-template-columns: 14px minmax(0, 1fr); row-gap: 3px; }
    .card.narrow .cmid, .card.narrow .cright { grid-column: 2; }
    .card.narrow .cright { justify-self: start; flex-wrap: wrap; }
    .card.narrow .cstep.staged-step { grid-template-columns: 14px minmax(0, 1fr); }

    /* ── The floor ─────────────────────────────────────────────────────────
       Owen, 2026-09-20: *"maybe pending is along the left side and goes to the
       bottom, like a side bar… the two cpu slots sit at the top, and then the
       GPU slots are in a grid underneath"*.

       The sidebar is a FIXED column and the floor takes what is left —
       minmax(0, 1fr) so a long book title inside a lane ellipsises instead of
       widening the whole grid. */
    .layout {
      display: grid;
      grid-template-columns: 320px minmax(0, 1fr);
      /* ONE ROW, minmax(0, 1fr) — the row that decides whether this works.
         An 'auto' row is sized to its tallest item, so a floor full of lanes
         would make the row taller than the grid box, spill past the clipped
         page, and leave both columns' own overflow rules with nothing to do.
         Pinned to the container's height, the two panes are shorter than their
         contents and their scrollbars are the ones that appear. */
      grid-template-rows: minmax(0, 1fr);
      gap: 16px;
      /* STRETCH, not 'start'. Both columns are full-height panes now: the
         aside has a drawer that has to sit at ITS bottom, not at the bottom of
         whatever it happens to contain. */
      align-items: stretch;
      flex: 1;
      min-height: 0;
      margin-top: 16px;
    }

    /* THE SIDEBAR IS A FULL-HEIGHT COLUMN OF TWO PARTS: the pending list,
       which takes everything that is left and scrolls inside itself, and the
       Finished drawer docked at its foot. It is not sticky and has no
       max-height of its own — it is exactly as tall as the floor beside it,
       which is what "stretches to the bottom of the tab" means.

       It does NOT scroll. A scroller here would scroll the drawer off the
       bottom, and the drawer is the one thing on this column that must be
       where the hand expects it. */
    .sidebar {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
      min-height: 0;
    }

    /* PENDING, DRAWN LIKE A SLOT. It is the answer "any machine", and a book in
       it is queued exactly as hard as one pinned to a card — so it gets a
       slot's frame rather than a list's. Accent-topped like a GPU lane because
       it is where the GPU work goes when nobody has named a machine. */
    /* SUNKEN, so the cards inside it can be raised. Owen, 2026-09-20: *"give
       the pending blocks a solid outline with a lighter gray background so
       they stand out against the current background color."* A card cannot be
       lighter than a column that is already the lightest surface the theme
       has, so the COLUMN moved down a step — '--bg-sunken' is neutral-150 in
       light and neutral-950 in dark — and the cards sit on '--bg-elevated'
       above it. Both themes read, and neither needed a new token. */
    .slotcol {
      display: flex;
      flex-direction: column;
      background: var(--bg-sunken);
      border: 1px solid var(--border-subtle);
      border-top: 2px solid var(--accent);
      border-radius: 8px;
      padding: 0 11px 12px;
      /* THE SCROLLING MIDDLE. It takes the sidebar's leftover height, so
         opening the drawer below shortens this list rather than pushing it
         off the screen.

         'min-height: 160px' does two jobs at once and both are wanted: it is
         a floor, so an empty queue still draws a column and not a hairline,
         and — because it is not 'auto' — it is also what lets this flex item
         be SHORTER than its contents, which is the whole reason the scrollbar
         lands here instead of on the page. */
      flex: 1;
      min-height: 160px;
      overflow-y: auto;
    }

    /* STICKY INSIDE ITS OWN SCROLLER. The section is the drop list AND the
       scroller (CDK auto-scrolls the drop list's own element, and only that
       one), so the header cannot be lifted out to a fixed sibling — it stays
       a child and pins itself. Opaque, because pending cards pass underneath
       it. The 11px of top padding moved here from the section so the sticky
       edge is flush with the accent rule above it. */
    .slot-head {
      position: sticky;
      top: 0;
      z-index: 3;
      flex: none;
      padding-top: 11px;
      margin-bottom: 10px;
      background: var(--bg-sunken);
    }

    /* ── The column's three sections ───────────────────────────────────────
       Up next, Pending, Completed — in one flow, in one scroller. Each is its
       own drop target and each says what a drop on it MEANS; the heads are
       small, like a lane's "Pinned here", because they label a group rather
       than open a band. */
    .group {
      /* The drop note's anchor — see '.drop-note'. */
      position: relative;
      flex: none;
      min-height: 52px;
    }

    .group + .group { margin-top: 14px; }

    .group-head {
      display: flex;
      align-items: baseline;
      gap: 5px;
      padding: 0 2px 6px;
      border-bottom: 1px solid var(--border-subtle);
      margin-bottom: 9px;
    }

    .group-head .gk {
      font-size: 0.625rem;
      font-weight: 700;
      letter-spacing: 0.11em;
      text-transform: uppercase;
      color: var(--text-secondary);
    }

    .group-head .gd {
      font-size: 0.625rem;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .group-head .gn {
      margin-left: auto;
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }

    /* THE BLOCKS. Solid outline, a step lighter than the column under them. */
    .sidebar .card {
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
    }

    .slot-line { display: flex; align-items: baseline; gap: 8px; }

    .slot-line h2 {
      margin: 0;
      font-size: 0.6875rem;
      font-weight: 700;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: var(--text-tertiary);
    }

    .slot-count {
      margin-left: auto;
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }

    .slot-where {
      margin-top: 3px;
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-primary);
    }

    .slot-free {
      margin: 6px 0 0;
      font-size: 0.6875rem;
      line-height: 1.5;
      color: var(--text-muted);
    }

    /* THE RIGHT COLUMN SCROLLS ON ITS OWN. Needs-you, the tiles, the lanes
       and the empty state all live here, and none of them may move the
       sidebar: Owen's whole point is that Pending holds its place while the
       machines are read. */
    .floor {
      min-width: 0;
      min-height: 0;
      overflow-y: auto;
      /* Room for its scrollbar so a lane's right edge is not sat on. */
      padding-right: 4px;
    }

    /* The first band in a column that starts at the top of the pane needs no
       20px of air above it. */
    .floor > .band:first-of-type { margin-top: 0; }

    /* ── Local slots ───────────────────────────────────────────────────────
       TILES, two across, because a CPU slot has a fraction of a lane's content
       and no queue behind it — nothing is ever pinned to one. */
    .tiles {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }

    .lcard.tile { border-top-color: var(--border-default); }

    .tile-head {
      display: flex;
      align-items: baseline;
      gap: 8px;
      margin-bottom: 8px;
    }

    .tile-where {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-primary);
    }

    .tile-slot {
      margin-left: auto;
      font-size: 0.6875rem;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }

    /* ── GPU lanes ─────────────────────────────────────────────────────────
       auto-fill at a 300px floor: two servers share the width, six wrap into
       rows, and a bench that grows needs no arithmetic here. This replaced
       'benchRows' on this section — that function cut a FLAT list of slots into
       Owen's 1/2/3-per-row shape, and a lane is no longer a slot-sized card: it
       carries a header, an occupant and a queue of its own. */
    /* ONE ROW OF LANES, sharing the row's whole width. 'grid-auto-flow:
       column' with a single auto column track means the row's N lanes become N
       equal columns without this stylesheet having to know N — the split
       itself is 'laneRowSizes', which owns the table.

       It replaced 'repeat(auto-fill, minmax(300px, 1fr))', which packs as many
       300px lanes as fit and leaves the remainder as empty page: two servers
       on a wide screen drew two narrow cards against a blank right half. */
    .lanes {
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: minmax(0, 1fr);
      gap: 12px;
      align-items: start;
    }

    .lanes + .lanes { margin-top: 12px; }

    .lane {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-top: 2px solid var(--accent);
      border-radius: 8px;
      padding: 10px 12px 12px;
      min-width: 0;
    }

    /* SWITCHED OFF or NOT ANSWERING: greyed, still legible, still there. Owen:
       *"if a crucible slot is unchecked, it grays it out until it's
       re-checked/re-enabled."* The lane HEADER keeps full contrast, because the
       switch that undoes it lives there and a greyed-out control is one you
       cannot find. */
    .lane.off, .lane.down { border-top-color: var(--border-default); }
    .lane.off .on-card, .lane.down .on-card,
    .lane.off .pinned, .lane.down .pinned { opacity: 0.55; }

    .lane-head {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border-subtle);
    }

    .lane-name {
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .lane-slot {
      font-size: 0.6875rem;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }

    /* THE STATE WORD. Five facts the snapshot already states, said in one place
       so a lane cannot look busy and idle at once: off, unreachable, finishing,
       waiting for the card, rendering/assembling, idle. The tone is the colour;
       the word is the answer. */
    .lane-state {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.625rem;
      font-weight: 600;
      white-space: nowrap;
      background: var(--bg-subtle);
      color: var(--text-tertiary);
    }
    .lane-state .dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
    .lane-state.live { background: var(--accent-subtle); color: var(--accent); }
    .lane-state.warn { background: var(--warning-bg); color: var(--warning-text); }
    .lane-state.bad { background: var(--warning-bg); color: var(--color-danger); }

    .on-card { padding-top: 10px; }

    .on-card-label {
      font-size: 0.625rem;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 7px;
    }

    .pinned {
      /* The drop note's anchor — see '.drop-note'. */
      position: relative;
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px dashed var(--border-subtle);
      /* The drop target has to be catchable even when the lane is empty: a
         book cannot be pinned to a machine whose queue is a 0px strip. */
      min-height: 72px;
    }

    .pinned-head {
      font-size: 0.625rem;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 7px;
    }

    .pinned-none, .drop-note {
      margin: 0 0 8px;
      font-size: 0.6875rem;
      line-height: 1.45;
      color: var(--text-muted);
    }

    /* WHAT A DROP HERE WOULD MEAN, said inside the target while the hand is
       over it. A refusal reads in the warning tone and still SAYS the reason —
       'cdkDropListEnterPredicate' refuses the drop silently, and a target that
       just will not take a card with no sentence attached is the failure this
       whole page exists to remove. */
    /* LAID OVER THE HEAD, NEVER IN THE FLOW (Owen, 2026-09-22: the card was
       "offset from where the cursor is" and "isnt changing the order"). CDK
       measures every card in a drop list when the drag starts and when the hand
       enters a list, and sorts against those cached rectangles. A note inserted
       above the cards at exactly those two moments pushed every card down by its
       own height AFTER the measurement, so the placeholder moved at the wrong
       places and the drop index was off by the difference. Absolute, it moves
       nothing CDK measured. */
    .drop-note {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      z-index: 2;
      margin: 0;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--accent-subtle);
      color: var(--accent);
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .pinned > .drop-note { top: 6px; }
    .drop-note.no { background: var(--warning-bg); color: var(--warning-text); }

    .fold {
      font-family: inherit;
      font-size: 0.6875rem;
      font-weight: 600;
      padding: 4px 0;
      border: 0;
      background: transparent;
      color: var(--text-tertiary);
      cursor: pointer;
    }
    .fold:hover { color: var(--accent); }

    /* ── The step ladder on a busy card ────────────────────────────────────
       Where this book has got to in its own chain, at a glance: a done rung, a
       moving one with its bar, and the rest waiting. */
    .ladder { display: grid; gap: 4px; margin-top: 9px; }

    .rung {
      display: grid;
      grid-template-columns: 10px minmax(0, 1fr) 46px 40px;
      align-items: center;
      gap: 7px;
      font-size: 0.6875rem;
      color: var(--text-muted);
    }

    /* THE RUNNING CARD'S LADDER IS ONE GRID, its rungs the rows (Owen,
       2026-09-22: *"make the progress bars stretch from the word to the
       percentage instead of being tiny. they should be uniform length"*). Each
       rung was a grid of its own — name '1fr', bar a fixed 46px — so the name
       took the spare width and the bar was a stub. Sharing the columns makes
       the name column as wide as the LONGEST name (capped, so one long label
       cannot eat the bar), and every bar then starts at the same x and ends at
       the same percentage: one length, whatever the words.

       'live' only: the Completed ladder ('.fin-ladder') wraps each rung in a
       '.fin-step' with its measurements under it, so its rungs are not cells of
       one grid and keep their own. */
    .ladder.live {
      grid-template-columns: 10px fit-content(55%) minmax(0, 1fr) minmax(40px, auto);
      align-items: center;
      column-gap: 7px;
      row-gap: 4px;
    }

    /* 'contents', so a rung's children are cells of the ladder's grid. Colour
       and size still inherit through it; nothing is drawn on the row itself. */
    .ladder.live .rung { display: contents; }

    /* A still rung's word takes the bar's cell and the percentage's, ending at
       the same right edge the running rung's percentage does. */
    .ladder.live .rval.span { grid-column: 3 / 5; }
    .rung.now { color: var(--text-primary); }
    .rung .rdot {
      width: 7px; height: 7px; border-radius: 50%;
      border: 1px dashed var(--text-muted);
    }
    .rung.done .rdot { background: var(--text-tertiary); border-style: solid; }
    .rung.now .rdot { background: var(--accent); border: 0; }
    .rname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rval { text-align: right; font-variant-numeric: tabular-nums; }
    .rung .bar.thin { height: 4px; margin: 0; }

    /* ── NARROW ────────────────────────────────────────────────────────────
       Below ~960px the sidebar stops being a sidebar: it stacks ABOVE the
       machines, because Pending is the thing you add to and the machines are
       the thing you watch.

       AND THE PANES GO BACK TO BEING ONE PAGE. Full-height columns are a
       two-column idea; stacked, they would give a phone-width screen three
       scrollbars inside each other and a drawer pinned to the bottom of a
       block halfway down it. So '.page' takes its 'overflow-y' back and every
       inner scroller is released — the same normal flow this page had before
       the sidebar grew. */
    @media (max-width: 960px) {
      .page {
        display: block;
        overflow-y: auto;
        padding-bottom: 40px;
      }
      .layout {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: auto;
        align-items: start;
        flex: none;
        min-height: auto;
      }
      .sidebar { display: block; min-height: auto; }
      .slotcol {
        flex: none;
        overflow: visible;
        padding-top: 11px;
      }
      .slot-head { position: static; padding-top: 0; }
      .floor { overflow: visible; padding-right: 0; }
      .finished { margin-top: 14px; }
      .tiles { grid-template-columns: minmax(0, 1fr); }
    }

    /* ── Pending ───────────────────────────────────────────────────────────
       Dashed, because nothing about a staged book is committed: it is a plan on
       the bench, not work in the queue. Otherwise the SAME card a released book
       gets, so the press between them is the only difference a reader has to
       hold. */

    /* NOT DASHED ANY MORE (Owen, 2026-09-20: *"a solid outline"*). A dashed
       border said "nothing here is committed", which is now the Pending
       heading's job — and saying it twice cost the card the one thing it
       needed, which was to look like a block. */
    .card.staged { border-style: solid; }

    .cstep.staged-step { grid-template-columns: 16px minmax(0, 1fr); }

    .cname.plain { color: var(--text-tertiary); cursor: default; }

    /* ── Reordering ────────────────────────────────────────────────────────
       Styled after studio-list's list rows (the house precedent for CdkDrag):
       a handle that fades in on hover, a dimmed placeholder, a lifted preview.
       Sizes and colours are this page's tokens, not that component's.

       PLACED AGAINST THE CARD'S EDGE rather than in the row, so that the
       staged card — which has no grip — still lines its title up with the live
       one. Both cards reserve the same 30px of left padding. */

    .grip {
      position: absolute;
      left: 6px;
      /* Against the COLLAPSED row's middle, and staying there when the card
         opens: a centred grip would ride down into the middle of an expanded
         book's ladder, nowhere near the row it drags. */
      top: 20px;
      z-index: 2;
      width: 18px;
      padding: 0;
      border: 0;
      background: none;
      font-size: 0.875rem;
      line-height: 1;
      color: var(--text-muted);
      cursor: grab;
      opacity: 0;
      transition: opacity 0.15s;
    }

    .card:hover .grip,
    .grip:focus-visible { opacity: 0.65; }

    .grip:active { cursor: grabbing; }

    /* A disabled drop list still draws its handles, and a handle that cannot be
       dragged must not say it can — a drop still settling. The selector follows
       the lists, which are now the Pending column and each lane rather than one
       band. */
    .cdk-drop-list-disabled .grip { cursor: default; }

    .cdk-drag-preview .book-block { background: var(--bg-elevated); }

    /* A card lifted out of a 300px lane keeps its narrow shape in flight: the
       preview is re-parented to the body, where the 'card.narrow' rules still
       apply because they are class-based and the class rides with it. */
    .cdk-drag-preview .grip { opacity: 0.65; }

    .cdk-drag-preview {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
      overflow: hidden;
    }

    .cdk-drag-placeholder { opacity: 0.28; }

    .cdk-drag-animating { transition: transform 200ms ease; }

    .cdk-drop-list-dragging .card:not(.cdk-drag-placeholder) {
      transition: transform 200ms ease;
    }

    .error {
      margin: 0;
      padding: 0 14px 12px;
      font-size: 0.75rem;
      color: var(--text-secondary);
      line-height: 1.5;
      white-space: pre-wrap;
    }

    /* ── Covers ────────────────────────────────────────────────────────── */

    .cover {
      width: 26px;
      height: 38px;
      border-radius: 4px;
      flex: none;
      object-fit: cover;
      background: var(--bg-input);
      display: block;
    }

    .cover.lg { width: 34px; height: 50px; }
    .cover.blank { border: 1px solid var(--border-subtle); }

    /* ── Buttons ───────────────────────────────────────────────────────── */

    .btn {
      font-family: inherit;
      font-size: 0.6875rem;
      padding: 4px 10px;
      border-radius: 5px;
      border: 1px solid var(--border-default);
      background: transparent;
      color: var(--text-secondary);
      cursor: pointer;
      white-space: nowrap;
    }

    .btn:hover { color: var(--text-primary); border-color: var(--border-strong); }

    .btn.go {
      border-color: transparent;
      background: var(--accent-subtle);
      color: var(--accent);
      font-weight: 600;
    }

    .btn.bad {
      border-color: transparent;
      background: var(--warning-bg);
      color: var(--color-danger);
      font-weight: 600;
    }

    .btn.xs { padding: 2px 8px; font-size: 0.625rem; }

    .btn:disabled {
      opacity: 0.45;
      cursor: default;
    }

    .btn:disabled:hover { color: var(--text-secondary); border-color: var(--border-default); }

    /* The SECOND act on a card, and a second act must not look like the first.
       Borderless: it is available, not offered. Skip and Discard wear it —
       both were red, and neither throws anything away. */
    .btn.quiet {
      border-color: transparent;
      background: transparent;
      color: var(--text-tertiary);
    }

    .btn.quiet:hover {
      color: var(--text-primary);
      border-color: var(--border-default);
    }

    /* Stopping running work is destructive-looking but not destructive — the
       step comes back held with everything it rendered. So: outlined in the
       danger colour (findable at a glance on a busy card) rather than filled
       (which would read as "this throws the work away"). */
    .btn.stop {
      border-color: color-mix(in srgb, var(--color-danger) 45%, transparent);
      color: var(--color-danger);
      font-weight: 600;
    }

    .btn.stop:hover {
      border-color: var(--color-danger);
      background: var(--warning-bg);
      color: var(--color-danger);
    }

    /* ── The slot card ─────────────────────────────────────────────────
       The shared frame for a local TILE and for the occupant area inside a GPU
       lane. The per-slot switch moved onto the lane header (it belongs to the
       MACHINE, not to the card drawn inside it), and the row of small-caps slot
       words moved there with it — a lane says its own name, ordinal and state
       in one line now, so the card below is nothing but the work. */

    .lcard {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-top: 2px solid var(--border-default);
      border-radius: 8px;
      padding: 11px 13px 13px;
      min-width: 0;
    }

    .lcard.gpu { border-top-color: var(--accent); }
    .lcard.warn { border-top-color: var(--warning); }
    /* A throttling card outranks the accent: heat is the fact of the moment. */
    .lcard.hot { border-top-color: var(--color-danger); }
    .lcard.idle { border-style: dashed; border-top-style: solid; }

    .temp {
      margin-left: auto;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0;
      text-transform: none;
      font-size: 0.625rem;
      color: var(--text-tertiary);
    }

    .temp.hot { color: var(--color-danger); font-weight: 700; }

    .hot-note {
      font-size: 0.6875rem;
      line-height: 1.45;
      color: var(--color-danger);
      background: var(--warning-bg);
      border-radius: 5px;
      padding: 6px 9px;
      margin-bottom: 10px;
    }

    /* ── Stop, positioned like an X ────────────────────────────────────────
       Owen, 2026-09-20: *"put Stop in the top right, positioned like its an X.
       and keep it short"*. Top-right of the busy card, the size and place a
       close button would take, and two words long. It is a real destructive-ish
       act, so it wears the stop colours on hover rather than the close glyph's
       silence — but it is NOT red at rest: red at rest on the one card that is
       working reads as an error. */
    .stop-x {
      flex: none;
      align-self: flex-start;
      font-family: inherit;
      font-size: 0.625rem;
      font-weight: 600;
      line-height: 1;
      padding: 4px 7px;
      border-radius: 5px;
      border: 1px solid var(--border-default);
      background: var(--bg-surface);
      color: var(--text-tertiary);
      cursor: pointer;
      white-space: nowrap;
    }

    .stop-x:hover {
      border-color: var(--color-danger);
      background: var(--warning-bg);
      color: var(--color-danger);
    }

    .lcard-book { display: flex; gap: 10px; align-items: flex-start; }

    .act {
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .act span { font-weight: 400; color: var(--text-secondary); }
    .act.warn-text { color: var(--warning-text); }

    .right { text-align: right; flex: none; font-variant-numeric: tabular-nums; }
    .pct { font-size: 1.0625rem; font-weight: 600; color: var(--accent); }

    .bar {
      height: 5px;
      border-radius: 3px;
      background: var(--progress-track);
      overflow: hidden;
      margin-top: 10px;
    }

    .bar i {
      display: block;
      height: 100%;
      border-radius: 3px;
      background: linear-gradient(90deg, var(--accent-hover), var(--progress-fill));
      transition: width 0.4s ease;
    }

    .bar.dim i { background: transparent; }

    .stages { display: grid; gap: 5px; margin-top: 10px; }

    .stage-row {
      display: grid;
      /* Wide enough for the longest label this pipeline produces ("Assembling
         audiobook", "Converting sentences") — the LABEL is the information and
         the bar is decoration, so the bar shrinks, never the words. */
      grid-template-columns: 128px 1fr 42px;
      align-items: center;
      gap: 8px;
      font-size: 0.625rem;
      color: var(--progress-label);
    }

    .stage-row.on { color: var(--text-primary); }
    .stage-row .s-val { color: var(--progress-value); font-weight: 600; }

    .stage-row .bar.thin { height: 4px; margin-top: 0; }

    /* A finished stage still has to be READABLE. This was --text-muted, which
       in dark mode is $neutral-600 laid on a $neutral-800 track — the bar that
       says "this part is done" was the one bar you could not see (Owen,
       2026-08-21). Done now reads near-white: settled, not live, but present. */
    .stage-row .bar.done i { background: var(--progress-fill-done); }

    /* Quieter than the stage bars above it: this measures work that has not
       landed yet, and it must not out-shout the bar that measures work that
       has. Short track, the words carrying the detail.

       The MLX batch bar was the other user of this row until 2026-09-11, when
       the batch's retired rows moved into the chunk bar itself; the prep pass
       keeps it. Quiet is a lighter grey against a real track, not a fill the
       same value as the track — it was invisible in dark mode as the latter. */
    .batch-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 6px;
      font-size: 11px;
      color: var(--progress-label);
    }
    .batch-row .bar.thin.batch {
      height: 3px;
      margin-top: 0;
      flex: 0 0 120px;
    }
    .batch-row .bar.thin.batch i { background: var(--progress-fill-quiet); }
    .batch-text { white-space: nowrap; }

    .s-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .s-val { text-align: right; font-variant-numeric: tabular-nums; }

    .detail {
      font-size: 0.6875rem;
      color: var(--text-tertiary);
      margin-top: 7px;
    }

    .measures {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 18px;
      margin-top: 10px;
      padding-top: 9px;
      border-top: 1px solid var(--border-subtle);
    }

    .measures .k {
      font-size: 0.5625rem;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-muted);
    }

    .measures .v {
      font-size: 0.75rem;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }

    /* Pushed to the far right so it sits under the stage rows' value column —
       the "done" markers at the end of those bars — rather than trailing the
       other measures at whatever offset they happen to end at. An auto margin
       rather than a fixed width: the measures wrap, and a hard column would
       have to guess how many made it onto the last line. */
    .measures .eta-ro {
      margin-left: auto;
      text-align: right;
    }

    .held-off { padding: 4px 0 2px; }

    /* ── A shadow: somebody else's work on this card ─────────────────────
       Ghosted and dashed so it can never be mistaken for one of our own
       books: the same shape as an occupant, at half the presence. */
    .shadow-card {
      opacity: 0.62;
      border: 1px dashed var(--border-subtle);
      border-radius: 6px;
      padding: 8px;
    }
    .shadow-card .pct { color: var(--text-secondary); }
    .shadow-cover { border-style: dashed; }
    .shadow-card .bar i { background: var(--text-tertiary); }
    .bar.sweep { position: relative; }
    .bar.sweep i {
      position: absolute;
      animation: shadow-sweep 1.8s ease-in-out infinite;
    }
    @keyframes shadow-sweep {
      from { left: -30%; }
      to { left: 100%; }
    }

    .why-long {
      margin: 6px 0 0;
      font-size: 0.6875rem;
      color: var(--warning-text);
      line-height: 1.45;
    }

    .free { padding: 12px 0 6px; text-align: center; }
    .free-head { font-size: 0.75rem; color: var(--text-tertiary); }
    .free-sub { font-size: 0.625rem; color: var(--text-muted); margin-top: 3px; }

    /* ── The chain ─────────────────────────────────────────────────────── */

    .chain { padding: 0 14px 10px; }

    /* THE QUEUE ITEM IS READ, NOT GLANCED AT — Owen, 2026-08-22: "its very,
       very tiny. and very spaced out."

       Two separate faults, and the spacing one was doing most of the damage.
       The name sat in a FIXED 160px column, so every step whose label was
       shorter than that — which is most of them — put a gap between the name
       and its status, and then a flexible column put a second, larger gap before
       the numbers. Three related facts about one step read as three unrelated
       columns.

       Now the name and its status are both content-sized and sit together, and
       the one flexible column is at the END, holding the numbers against the
       right edge where a ledger's numbers belong. The name still ellipsises: it
       is capped, so a long label cannot push the status off the row. */
    .cstep {
      display: grid;
      grid-template-columns: 16px minmax(0, 260px) minmax(0, max-content) 1fr;
      align-items: center;
      gap: 10px;
      padding: 7px 0;
      position: relative;
      border-radius: 4px;
    }

    /* The row lights up because its controls do: something appears on hover, and
       a row that gains a button without otherwise reacting reads as a glitch. */
    .cstep:not(.staged-step):hover,
    .cstep:not(.staged-step):focus-within { background: var(--bg-hover); }

    .spine {
      position: absolute;
      left: 7px;
      top: -4px;
      bottom: -4px;
      width: 2px;
      background: var(--border-default);
    }

    .cstep:first-child .spine { top: 50%; }
    .cstep:last-child .spine { bottom: 50%; }

    .sdot {
      width: 15px;
      height: 15px;
      border-radius: 50%;
      position: relative;
      z-index: 1;
      background: var(--bg-surface);
      box-sizing: border-box;
      display: grid;
      place-items: center;
    }

    .sdot.run { border: 2px solid var(--accent); }

    .sdot.run::after {
      content: '';
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--accent);
      animation: q-pulse 1.4s ease-in-out infinite;
    }

    .sdot.wait { border: 2px dashed var(--text-muted); }
    .sdot.done { background: var(--text-tertiary); }
    .sdot.bad { background: var(--danger-text, var(--warning-text)); }
    .cstep.finished-step .cname { color: var(--text-tertiary); }
    .cbar { width: 72px; }

    /* What the running step says it is doing, under its row: the line a step with
       no fraction to report is read by. */
    .cdoing, .rdoing {
      font-size: 0.75rem;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .cdoing { margin: -4px 0 4px 26px; }
    .rdoing { grid-column: 2 / -1; margin-top: -2px; }
    .sdot.held { border: 2px dashed var(--text-tertiary); background: var(--bg-input); }

    @keyframes q-pulse {
      0%, 100% { opacity: 0.35; transform: scale(0.75); }
      50% { opacity: 1; transform: scale(1); }
    }

    /* The name and its ETA are ONE thing in column two: the name is the half
       that shrinks and ellipsises, so the duration — the part a person is
       here for — is never the part that gets cut. */
    .cnamewrap { display: flex; align-items: baseline; gap: 6px; min-width: 0; }

    .cname {
      font-family: inherit;
      min-width: 0;
      font-size: 0.875rem;
      text-align: left;
      color: var(--text-secondary);
      background: transparent;
      border: none;
      padding: 0;
      cursor: pointer;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .cname:hover { color: var(--accent); }
    .cstep.on .cname { color: var(--text-primary); font-weight: 600; }

    .cmid { min-width: 0; }

    .why {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 0.8125rem;
      color: var(--text-tertiary);
      background: var(--bg-input);
      border-radius: 3px;
      padding: 2px 8px;
      max-width: 100%;
      /* Its column is content-sized now, so a long admission sentence would
         otherwise push the numbers off the right edge. The column may shrink
         below the text; this is what makes that degrade quietly instead. */
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .why.warn { color: var(--warning-text); background: var(--warning-bg); }

    .why .dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: currentColor;
      flex: none;
    }

    .cright {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 0.8125rem;
      color: var(--text-tertiary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      /* The one flexible column ends here, so the numbers hold the right edge. */
      justify-self: end;
    }

    /* SMALL AND MUTED, against the task word rather than out at the right edge
       — Owen, 2026-09-20: *"if it's timed we can give a small time estimate
       next to (not under) the task so the user can see it."* Quieter than the
       label it follows: the label is what the row IS, and this is one fact
       about it. */
    .ceta {
      flex: none;
      font-size: 0.75rem;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    /* The voice may be long ("deathstalker-drama3-dslen5200"): it gives way
       before the ETA and the step name do. */
    .ceta.cvoice { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }

    /* ── The per-step controls ─────────────────────────────────────────────
       Hidden until the row is hovered or something in it has focus. FADED,
       never display:none — a button taken out of the flow cannot be tabbed
       to, and :focus-within is exactly what brings these back for a keyboard.

       The row keeps their width whether or not they are drawn, so nothing
       jumps sideways under the pointer. */
    .ctl {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      opacity: 0;
      transition: opacity 0.12s;
    }

    .cstep:hover .ctl,
    .cstep:focus-within .ctl { opacity: 1; }

    /* A touch screen has no hover to give, so it gets them always. */
    @media (hover: none) {
      .ctl { opacity: 1; }
    }

    .expand {
      margin: 2px 0 8px 26px;
      border-left: 2px solid var(--border-default);
      padding: 8px 0 4px 14px;
    }

    /* The step's own bars beside the facts about it — the two halves the old
       right-hand panel showed one at a time behind a "Sub-tasks" toggle. */
    .expand-cols {
      display: grid;
      grid-template-columns: 1.4fr 1fr;
      gap: 18px;
      align-items: start;
    }

    @media (max-width: 900px) { .expand-cols { grid-template-columns: 1fr; } }

    /* ── Finished: the drawer at the sidebar's foot ────────────────────────
       It replaced a '<table class="ftable">' six columns wide at the bottom of
       the page. Nothing of that is kept — a table is a shape for comparing
       rows, and these rows are not compared, they are a book's own history.

       Docked, never scrolled with the list above it: it is 'flex: none' in the
       sidebar's column, which is what puts it AT the bottom rather than after
       whatever Pending happens to contain. */
    /* A LABELLED RULE ACROSS THE COLUMN, not a panel docked to the viewport.
       Owen, 2026-09-20: *"cards that have finished are at the bottom, maybe
       separated by a div or something with 'Completed' text … an accordion
       contains them so the user can scroll down and see what finished and
       when."* So it has no frame and no scrollbar of its own — it is the third
       section of one flow, and the column's own scroll is the one that reaches
       it. A second scrollbar inside a 320px column is always the one the
       wheel does not mean.

       'margin-top: auto' puts it at the FOOT of the column on a quiet day and
       does nothing at all on a busy one: an auto margin absorbs free space,
       and an overflowing flex column has none. */
    .finished {
      flex: none;
      margin-top: auto;
      padding-top: 14px;
    }

    .fin-head {
      flex: none;
      border-top: 1px solid var(--border-default);
    }

    .fin-head {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 0;
    }

    .fin-step { min-width: 0; }

    .fin-toggle {
      font-family: inherit;
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 9px 4px 9px 2px;
      border: 0;
      background: transparent;
      color: var(--text-tertiary);
      cursor: pointer;
      text-align: left;
      font-size: 0.6875rem;
      font-weight: 700;
      letter-spacing: 0.13em;
      text-transform: uppercase;
    }

    .fin-toggle:hover { color: var(--text-primary); }

    /* A CHEVRON THAT TURNS, so the header says which way the drawer will go
       before it is pressed. */
    .chev {
      display: inline-block;
      font-size: 0.625rem;
      line-height: 1;
      color: var(--text-muted);
      transition: transform 0.22s ease;
      flex: none;
    }

    /* SCOPED TO THE DRAWER'S OWN HEADER. The blocks inside it carry the same
       chevron now, and an unscoped rule turned every one of them the moment
       the drawer opened. */
    .finished.open > .fin-head .chev { transform: rotate(90deg); }

    /* THE SAME AFFORDANCE ON EVERY BOOK, open or shut: the pending card, the
       card pinned to a lane, the block in Completed, and the running card's
       ladder. One glyph, one direction, one meaning. */
    .book-block.open .chev,
    .fin-card.on .chev,
    .lane-chev.open .chev { transform: rotate(90deg); }

    /* The running card's fold. Its ladder IS the live progress, so it opens by
       default — this is how it closes. Top-aligned with the Stop beside it. */
    .lane-chev {
      flex: none;
      align-self: flex-start;
      padding: 4px 5px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      line-height: 1;
    }

    .lane-chev:hover { color: var(--text-primary); }

    .fin-word { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .fin-count {
      font-size: 0.8125rem;
      font-weight: 600;
      letter-spacing: 0;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      flex: none;
    }

    /* SAID ONLY WHEN IT IS TRUE, and in the danger colour, because "0 failed"
       is a sentence nobody needs and a number in red that means nothing. */
    .fin-bad {
      margin-left: auto;
      font-size: 0.625rem;
      font-weight: 600;
      letter-spacing: 0;
      text-transform: none;
      color: var(--color-danger);
      flex: none;
    }

    .fin-clear { flex: none; }

    /* 0fr → 1fr: the row itself animates, so the drawer slides to whatever its
       content is instead of to a number this stylesheet had to guess. */
    .fin-body {
      flex: 0 1 auto;
      min-height: 0;
      display: grid;
      grid-template-rows: 0fr;
      transition: grid-template-rows 0.22s ease;
    }

    .finished.open .fin-body { grid-template-rows: 1fr; }

    /* The clip hides the closed content and nothing else: the column scrolls,
       not this. */
    .fin-clip { min-height: 0; overflow: hidden; }

    .fin-list { padding: 8px 0 2px; }

    /* ── A finished BOOK, as a block ───────────────────────────────────────
       Owen: *"the completed jobs can be blocks, just like they were when they
       were pending."* Same '.card.narrow' family, so a book that finished
       reads as the same object it was while it waited — one card, one cover,
       one title — and the only difference is that its chain is history. */
    .fin-card { margin-bottom: 8px; background: var(--bg-elevated); }
    .fin-card:last-child { margin-bottom: 0; }
    .fin-card.on { border-color: var(--border-default); }

    .fin-block {
      font-family: inherit;
      width: 100%;
      border: 0;
      background: transparent;
      color: inherit;
      cursor: pointer;
      text-align: left;
    }

    .fin-block .min,
    .book-open .min { flex: 1; }

    .fin-block h3,
    .book-open h3 {
      margin: 0;
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .fin-block .sub,
    .book-open .sub { font-size: 0.6875rem; }
    .fin-block .pill { flex: none; }

    /* ── The steps inside a block ──────────────────────────────────────────
       THE RUNNING CARD'S LADDER, reused: '.rung' with its dot and its
       ellipsising name, because "what this book ran, in order" is the same
       readout and a second drawing of it would drift from the first. What
       changes is the last column — a live rung ends in a percentage, a
       finished one ends in what it turned out to be. */
    .fin-ladder {
      gap: 7px;
      margin: 0;
      padding: 0 10px 9px 10px;
      border-top: 1px solid var(--border-subtle);
      padding-top: 8px;
    }

    .fin-rung { grid-template-columns: 10px minmax(0, 1fr) auto; }

    /* A cancelled or failed step keeps the dashed, unfilled dot a waiting rung
       has: it did not finish, and the ladder should not say it did. */
    .mk {
      justify-self: end;
      flex: none;
    }

    /* The measurements under the step's own name, indented to the dot's
       column, so a 320px sidebar reads down rather than across. */
    .fin-meta {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 5px;
      margin: 2px 0 0 17px;
      font-size: 0.625rem;
      color: var(--text-muted);
    }

    .fin-num { font-variant-numeric: tabular-nums; }

    .fin-file {
      font-size: 0.625rem;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .link {
      font-family: inherit;
      font-size: inherit;
      background: transparent;
      border: none;
      padding: 0;
      color: var(--accent);
      cursor: pointer;
      text-align: left;
    }

    .pill {
      display: inline-block;
      font-size: 0.5625rem;
      padding: 1px 8px;
      border-radius: 9px;
      background: var(--bg-input);
      color: var(--text-tertiary);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }

    .pill.ok { background: var(--accent-subtle); color: var(--accent); }
    .pill.bad { background: var(--warning-bg); color: var(--color-danger); }

    /* ── Empty ─────────────────────────────────────────────────────────── */

    .empty {
      text-align: center;
      padding: 48px 20px;
      color: var(--text-tertiary);
    }

    .empty h2 {
      margin: 0 0 8px;
      font-size: 1.125rem;
      font-weight: 600;
      color: var(--text-primary);
    }

    .empty p { margin: 0 auto; max-width: 44ch; font-size: 0.8125rem; line-height: 1.55; }

    /* ── Focus ─────────────────────────────────────────────────────────────
       The controls this page grew have their own backgrounds, and a borderless
       one shows no default ring against them. Said once, for all of them. */
    /* (.seg-btn used to head this list. The switch is its own component now
       and carries its own ring — a parent's styles do not reach into it.) */
    .kill-x:focus-visible,
    .fin-toggle:focus-visible,
    .fin-block:focus-visible,
    .book-open:focus-visible,
    .lane-chev:focus-visible,
    .pill.state:focus-visible,
    .btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .sdot.run::after { animation: none; opacity: 1; }
      .bar i { transition: none; }
      .bar.sweep i { animation: none; left: 0; }
      .ctl, .grip { transition: none; }
      /* The drawer still opens and closes — it just stops sliding there. */
      .fin-body, .chev { transition: none; }
    }
  `],
})
export class QueueComponent {
  readonly tray = inject(QueueTrayService);
  private readonly queueService = inject(QueueService);
  private readonly electronService = inject(ElectronService);
  private readonly eta = inject(JobEtaService);
  private readonly toasts = inject(ToastService);
  private readonly dialog = inject(DialogService);

  constructor() {
    /*
     * THIS PAGE BEING OPEN IS WHAT SETS THE POLL (Owen, 2026-09-26: *"if theres
     * something in the queue, and the user is on the queue page, it should poll
     * crucible"*). A hidden window is not being looked at, so it counts as
     * closed. A failed report is logged, not thrown: the page still draws, and
     * the poll simply stays on its slower tier.
     */
    const say = (on: boolean): void => {
      this.queueService.watchPage(on).catch((err: unknown) => {
        console.error('[QUEUE] could not tell main whether the queue page is open:', err);
      });
    };
    const onVisibility = (): void => say(document.visibilityState === 'visible');
    say(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      say(false);
    });
  }

  /** Steps whose full readout the user has opened. Closed is the default. */
  readonly expanded = signal<ReadonlySet<string>>(new Set());

  readonly finished = computed(() => this.tray.finishedToday());

  /**
   * How many finished BOOKS ended badly — counted the same way the header's
   * total is, so "3 · 1 failed" means one of those three books. A step count
   * here would disagree with the number beside it, and a book with two failed
   * steps is still one book that needs looking at.
   */
  readonly finishedFailed = computed(
    () => this.finishedBlocks().filter(b => b.status === 'failed').length);

  /** Whether the Finished drawer is open. Remembered per machine. */
  readonly finishedOpen = signal<boolean>(readFinishedOpen());

  /** Which finished book has its steps showing. One at a time. */
  readonly openFinished = signal<string | null>(null);

  /**
   * TODAY'S FINISHED STEPS, GROUPED INTO ONE BLOCK PER BOOK.
   *
   * Two passes, and both are needed:
   *
   *  - BY jobId first, because that is the engine's own idea of "these steps
   *    belong together" and it is exact. Every step of one narration run
   *    carries the same job id whatever its label says.
   *
   *  - THEN BY TITLE, because a book's work is not one job. A read that was
   *    converted, then simplified, then narrated is three jobs against one
   *    book, and drawing it as three blocks would put the same cover and the
   *    same title on screen three times — the exact complaint about the table,
   *    reshaped into cards. The title is what a person calls the book, so it
   *    is what the merge is on; case and surrounding space are ignored because
   *    they are typing, not identity.
   *
   * The engine hands these over NEWEST FIRST ('finishedSince'), so the block
   * order here is "most recently finished book first" — and the runs inside
   * each block are reversed into the order they actually ran, which is the
   * only order a chain reads in.
   */
  readonly finishedBlocks = computed<readonly FinishedBlock[]>(() => {
    const byJob = new Map<string, FinishedBlock>();
    const byTitle = new Map<string, FinishedBlock>();
    const order: FinishedBlock[] = [];

    for (const run of this.finished()) {
      const titleKey = run.title.trim().toLowerCase();
      let block = byJob.get(run.jobId) ?? byTitle.get(titleKey);
      if (!block) {
        block = {
          key: run.jobId,
          title: run.title,
          cover: null,
          runs: [],
          status: 'done',
          took: '',
        };
        order.push(block);
        byTitle.set(titleKey, block);
      }
      byJob.set(run.jobId, block);
      block.runs.push(run);
      // The cover is the book's, not the step's, so the first job that can
      // answer answers for all of them.
      if (block.cover === null) block.cover = this.tray.coverForJobId(run.jobId);
    }

    for (const block of order) {
      // THE WORST THING THAT HAPPENED WINS. A book whose narration succeeded
      // and whose assembly failed did not have a good day, and a green pill on
      // it would be the page lying about work that needs attention.
      block.status = block.runs.some(r => r.status === 'failed')
        ? 'failed'
        : block.runs.some(r => r.status === 'cancelled')
          ? 'cancelled'
          : 'done';

      block.runs.sort((a, b) => finishedMs(a) - finishedMs(b));
      const last = block.runs[block.runs.length - 1];
      block.finishedAt = last?.finishedAt;
      block.took = formatDuration(runElapsedSeconds(
        block.runs.map(r => ({ startedAt: r.startedAt, completedAt: r.finishedAt })),
        Date.now(),
      ));
    }

    return order;
  });

  /**
   * OPEN OR CLOSED, and remembered. A write that throws costs the memory of
   * the choice and nothing else — the drawer still opens.
   */
  toggleFinished(): void {
    const next = !this.finishedOpen();
    this.finishedOpen.set(next);
    try {
      localStorage.setItem(FINISHED_OPEN_KEY, next ? '1' : '0');
    } catch {
      // A preference is not worth failing a page for.
    }
  }

  /** One book's steps at a time; pressing the open one closes it. */
  toggleFinishedBlock(block: FinishedBlock): void {
    this.openFinished.set(this.openFinished() === block.key ? null : block.key);
  }

  /** The toolbar's half of the shared Running / Paused wording. */
  readonly queueState = QUEUE_STATE_CONTROL;
  /** The lane headers' half of it — the same two words, one scope down. */
  readonly serverState = SERVER_STATE_CONTROL;
  /**
   * Why a Running server will not start anything anyway, or null.
   *
   * The hierarchy the master owns: with the queue paused, every server switch is
   * held whatever it says. Computed here rather than per lane because it is one
   * fact about the whole page.
   */
  readonly masterHold = computed(() => serverHeldByMaster(this.tray.isRunning()));

  /** The sentence under the pill — what the state the queue is IN does. */
  stateCaption(): string {
    return this.tray.isRunning()
      ? QUEUE_STATE_CONTROL.running.caption
      : QUEUE_STATE_CONTROL.paused.caption;
  }

  /**
   * "GPU 1 of 2 busy · CPU 0 of 2" — the readout the old "On the bench"
   * heading carried, moved to the toolbar now that the bench is two bands and
   * neither can honestly claim the whole count.
   *
   * GPU counts the SERVER lanes, because that is what a GPU slot is (Owen,
   * 2026-09-20: *"gpu slots are crucible servers"*) — the in-app aligner's own
   * GPU row is this machine's and is counted with the local slots, where it is
   * drawn.
   */
  slotSummary(): string {
    const gpu = this.gpuLanes();
    const local = this.localLanes();
    const busy = (lanes: readonly LaneView[]) => lanes.filter((l) => l.occupant !== null).length;
    return `GPU ${busy(gpu)} of ${gpu.length} busy · CPU ${busy(local)} of ${local.length}`;
  }

  /** How many BOOKS Halt would stop. Books, not steps: it is a book's card. */
  runningBooks(): number {
    return this.visiblePlans().filter((plan) => this.runningSteps(plan) > 0).length;
  }

  /**
   * THE HARD STOP: latch off AND every running step cancelled. The soft one —
   * the latch by itself — is Running / Paused.
   *
   * Halt is NOT that latch and never was (Owen, 2026-08-29): it takes the card
   * back NOW. One button wearing the word Pause while doing the halt is how an
   * hour of denoise got cancelled to prevent the NEXT hour of denoise.
   */
  halt(): void {
    this.report(this.queueService.stopQueue());
  }

  /**
   * Re-read the queue from main.
   *
   * The server list is NOT refreshed separately and needs no door of its own:
   * it rides the snapshot this call re-reads (`waitForChoices`).
   */
  refresh(): void {
    this.report(this.queueService.refreshFromBackend());
  }

  // ── Which server a book waits for ────────────────────────────────────────
  //
  // crucible docs/PHASE7-LANES.md §4.2.1. The picker is per BOOK, not per step
  // (§4.4: one book = one GPU), and it offers EVERY registered server in rank
  // order plus Any — a switched-off one greyed rather than gone.
  //
  // ── Why every server, and why off the snapshot ─────────────────────────────
  //
  // This list used to be the ENABLED servers, fetched once through
  // `crucible.servers()` when the page opened, and it was wrong in both halves
  // at once (Owen, 2026-09-19: *"if one of the crucible servers is disabled with
  // an unchecked checkbox, that crucible server doesnt appear as an option in
  // the queue dropdown. if i re-check it, it still doesnt appear"*).
  //
  //  - FILTERED: a machine you can see on the bench, with its own switch on its
  //    own card, simply was not in the list beside it. The two controls are
  //    about the same hardware and disagreed about whether it exists. Drawn and
  //    DISABLED is the same answer the bench already gives a switched-off lane
  //    (`BenchLane.disabled`): *a card you own and turned off must never look
  //    like one BookForge cannot find.*
  //
  //  - READ ONCE: flipping the switch made the list stale with nothing to
  //    refresh it, so re-enabling a server left it missing until the page was
  //    rebuilt. The cure is not a second fetch on the toggle — it is to stop
  //    holding a copy. `QueueSnapshot.servers` is this same list, ranked,
  //    disabled ones included, recomputed on every publication from the reach
  //    cache admission itself reads. One fact, one owner (crucible
  //    docs/ARCHITECTURE.md R1): a picker that polled on its own could show a
  //    machine as available in the exact moment the scheduler was holding a book
  //    off it.
  //
  // Offering a disabled server is not offering a trap: the option cannot be
  // chosen, and a book that already names one keeps showing that name rather
  // than appearing to have no answer.

  /** Every registered server, best first, each with the operator's switch. */
  readonly waitForChoices = computed<readonly ServerReach[]>(
    () => this.tray.servers());


  /**
   * THE BOOK'S ONE ANSWER, or '' for none/disagreeing.
   *
   * It has no picker to feed any more — the column the card sits in is the
   * answer (see the card's decision column). It survives because `applyMove`
   * memos it for the Undo, which has to put back exactly what was there.
   */
  waitForValue(plan: BookPlan): string {
    if (plan.waitFor.length !== 1) return '';
    return plan.waitFor[0] ?? '';
  }

  /**
   * WRITE THE BOOK'S ANSWER, and let a refusal out.
   *
   * The one door: the picker, the ⋯ menu's *Run on…*, a drag onto a lane and a
   * drag back to Pending all come through here, so a pin made by hand and a pin
   * made by dragging cannot be two different acts. It THROWS, because a drag
   * that was refused must not go on to reorder the queue for a pin that never
   * happened (see `applyMove`), whose caller puts main's own refusal on
   * screen.
   */
  private async setPlanServer(plan: BookPlan, value: string): Promise<void> {
    /*
     * ONE CHAIN, ONE GPU — WHILE IT IS ACTIVE, and no memory of it after.
     *
     * Owen, 2026-09-21: *"one chain gets one gpu ... if a book is split up and
     * done at different times with different chains, its perfectly fine for it to
     * take any gpu. the chain stays on one gpu while its active."* The hold is a
     * fact about a CHAIN (an engine job, `waitForResolved` set once at launch),
     * never about the book.
     */
    // EVERY chain moves now. The engine carries a move out on a chain a card has
    // already taken, too: its running step finishes where it is and the rest
    // follows (Owen, 2026-10-22: "it isnt a limit for the user, it's a limit for
    // the system's logic").
    for (const jobId of plan.jobIds) await this.queueService.setWaitFor(jobId, value);
  }

  // ── Running / Paused ─────────────────────────────────────────────────────
  //
  // ONE fact — the engine's `running` latch — and this is the only method on
  // the page that writes it. The band switch and its toolbar twin are two
  // drawings of it, both pressing here, so neither can hold a stale opinion of
  // the state. Both halves go through the doors that already
  // existed: Start is `startQueue` (which also releases anything stopped),
  // Paused is `pauseQueue`, the DRAIN — the running steps finish what they are
  // doing and nothing new claims a slot.
  //
  // PAUSED ACCEPTS ROWS (Owen, 2026-09-19, from the admission ruling: *"if the
  // queue isn't active then it just sits in the active queue doing nothing"*).
  // Send to queue is not refused while paused; a book added lands in Pending
  // or on its machine's lane and waits there. That is why this needed no engine change at all: `pump()`
  // has always been gated on the latch.

  // PRESSING THE STATE IT IS ALREADY IN IS NOT A NO-OP, and the guard that
  // made it one had to go: `startQueue` also RELEASES everything that was
  // stopped, which was the toolbar Start button's second job. With the latch
  // already on and a book sitting held, a Running press is the gesture that
  // picks it back up — and both calls are idempotent, so nothing is spent on
  // the press that changes nothing.
  setQueueRunning(running: boolean): void {
    this.report(running ? this.queueService.startQueue() : this.queueService.pauseQueue());
  }

  // ── The floor: which lane draws what ─────────────────────────────────────
  //
  // Every one of these is a CUT of `tray.sections()`, which is `benchSections`
  // plus the decoration only a renderer can add. Nothing here re-derives a lane
  // or decides where work goes — the scheduler owns that, and a second opinion
  // drawn on the page is how a surface comes to disagree with the engine it is
  // reporting on.
  //
  // `benchRows` is gone from this page. It cut a FLAT list of slots into Owen's
  // 1/2/3-per-row shape (2026-09-15) and is still the right answer for a list of
  // slot-sized cards — the tray still draws one. A LANE is not a slot-sized
  // card: it carries a header, an occupant and a queue of its own, so the
  // section is a CSS auto-fill grid instead and the arithmetic has nowhere to
  // apply.

  /**
   * THE CRUCIBLE SERVERS' LANES — one per registered engine, in rank order.
   *
   * Owen, 2026-09-20: *"gpu slots are crucible servers, and in this case we have
   * 2, so they should be slots 1 of 2 and 2 of 2."* So the GPU section is the
   * `gpu` group MINUS the lanes that have no server behind them: `local-work`
   * (this app's CPU pair, which can hold a GPU row only in theory) and
   * `local-longform-align` (the in-app aligner). That is the same test
   * {@link switchOf} makes about the switch, and for the same reason — a lane
   * with no registered server is not a machine you can be told to stop sending
   * work to, and it is not a slot you can pin a book to either.
   */
  readonly gpuLanes = computed<LaneView[]>(() =>
    this.tray.sections()
      .filter((section) => section.group === 'gpu')
      .flatMap((section) => section.lanes)
      .filter((lane) => this.switchOf(lane) !== null));

  /**
   * WHAT THIS MACHINE DOES FOR ITSELF — the `local-work` CPU pair, plus the
   * in-app aligner's GPU row when it is on the bench.
   *
   * Drawn as tiles above the lanes and NOT as drop targets, because nothing is
   * ever pinned to one: assembly, muxing and the passes travel nowhere (crucible
   * `docs/PHASE7-LANES.md` §4), so the work simply arrives here. A book of those
   * waits in Pending tagged "CPU" rather than in a queue behind a tile.
   */
  readonly localLanes = computed<LaneView[]>(() =>
    this.tray.sections()
      .filter((section) => section.group === 'gpu' || section.group === 'cpu')
      .flatMap((section) => section.lanes)
      .filter((lane) => lane.resource !== 'gpu' || this.switchOf(lane) === null));

  /** The `cloud` sections, with the bench's own words, drawn only when present. */
  readonly cloudSections = computed<BenchSectionView[]>(() =>
    this.tray.sections().filter((section) => section.group === 'cloud'));

  /** A lane's identity for `track`: machine, pool and slot together. */
  laneKey(lane: LaneView): string {
    return `${lane.setId}|${lane.resource}|${lane.index}`;
  }

  /** "CPU slot 2 of 2" — the tile's own pool position, which IS `index`/`of`. */
  localSlotLabel(lane: LaneView): string {
    return `${lane.resource === 'gpu' ? 'GPU' : 'CPU'} slot ${lane.index} of ${lane.of}`;
  }

  /**
   * WHAT A LANE IS DOING, in one word, from facts the snapshot already states.
   *
   * The order is the order a person needs them in. `disabled` first because a
   * switched-off machine is not being asked anything, so nothing else said
   * about it would be a measurement. `down` next, because an unreachable
   * machine's idleness is not idleness. Then the work, then the reasons a free
   * lane is free.
   */
  laneState(lane: LaneView): { word: string; tone: string } {
    if (lane.disabled) return { word: 'off', tone: 'off' };
    if (lane.down) return { word: 'unreachable', tone: 'bad' };
    const occupant = lane.occupant;
    if (occupant) {
      const assembling = /assembl/i.test(occupant.verb) || /assembl/i.test(occupant.label);
      return { word: assembling ? 'assembling' : 'rendering', tone: 'live' };
    }
    if (lane.retiring) return { word: 'finishing', tone: 'warn' };
    if (lane.shadow) return { word: `in use by ${lane.shadow.holder ?? 'another client'}`, tone: 'warn' };
    if (lane.hold) return { word: 'waiting for the card', tone: 'warn' };
    return { word: 'idle', tone: 'off' };
  }

  /** The shadow's headline verb: what kind of hold it is. */
  shadowVerb(shadow: ServerShadow): string {
    switch (shadow.kind) {
      case 'job': return 'Running';
      case 'session': return 'Holding the machine';
      case 'streaming': return 'Streaming';
      case 'claim': return 'Holding the card';
    }
  }

  /** How long the shadow's holder has had the card, ticking; null when the server did not say. */
  shadowElapsed(shadow: ServerShadow): string | null {
    this.eta.tick();
    if (shadow.since === null) return null;
    const started = Date.parse(shadow.since);
    if (Number.isNaN(started)) return null;
    return formatDuration((Date.now() - started) / 1000);
  }

  // ── Which books belong to which lane ─────────────────────────────────────

  /**
   * THE SERVER A RELEASED BOOK IS BEHIND, or null for "any machine".
   *
   * `waitForResolved` wins because it is where the work ACTUALLY went and the
   * answer is no longer a question (§4.3 — a job finishes on the machine it
   * started on). Otherwise the book's own `waitFor`, with `any` and the two
   * honest absences (`null`, nothing recorded) all meaning the same thing here:
   * it is waiting for the first free machine, which is the Pending column.
   */
  private serverOf(plan: BookPlan): string | null {
    const resolved = plan.waitForResolved[0];
    if (resolved !== undefined) return resolved;
    const says = plan.waitFor[0];
    if (says === undefined || says === null || says === 'any') return null;
    return says;
  }

  /** The job ids currently holding a slot, anywhere on the bench. */
  private readonly onSlotJobIds = computed<ReadonlySet<string>>(() => {
    const ids = new Set<string>();
    for (const lane of this.tray.lanes()) {
      if (lane.occupant) ids.add(lane.occupant.jobId);
    }
    return ids;
  });

  /**
   * EVERY RELEASED BOOK, FILED UNDER THE MACHINE IT NAMES.
   *
   * Keyed by `setId`, and only for servers that actually have a lane: a book
   * naming a server that has since been removed must not vanish, so it falls
   * through to the sidebar (see {@link sidebarPlans}) rather than into a map entry
   * nothing draws.
   *
   * A book that is ON a slot is not ALSO in the queue behind it. It is drawn
   * once, as the lane's occupant, because two cards for one book reads as two
   * books.
   */
  private readonly pinnedByLane = computed<ReadonlyMap<string, BookPlanView[]>>(() => {
    const lanes = new Set(this.gpuLanes().map((lane) => lane.setId));
    const busy = this.onSlotJobIds();
    const out = new Map<string, BookPlanView[]>();
    for (const plan of this.visiblePlans()) {
      const server = this.serverOf(plan);
      if (server === null || !lanes.has(server)) continue;
      if (plan.jobIds.some((jobId) => busy.has(jobId))) continue;
      const list = out.get(server);
      if (list === undefined) out.set(server, [plan]);
      else list.push(plan);
    }
    return out;
  });

  /** Every book pinned to this lane, in the engine's own order. */
  lanePinned(lane: LaneView): BookPlanView[] {
    return this.pinnedByLane().get(lane.setId) ?? [];
  }

  /** The ones actually drawn — the first {@link PINNED_FOLD} unless unfolded. */
  laneRows(lane: LaneView): BookPlanView[] {
    const all = this.lanePinned(lane);
    if (this.expandedLanes().has(lane.setId)) return all;
    return all.slice(0, PINNED_FOLD);
  }

  readonly pinnedFold = PINNED_FOLD;

  /**
   * THE GPU LANES, DEALT INTO ROWS OF AT MOST THREE — see {@link laneRowSizes}
   * for the table. The lanes keep the order `gpuLanes` put them in; all this
   * does is decide where each row breaks, so "GPU slot 2 of 5" still counts
   * across the whole bench and not within a row.
   */
  readonly gpuLaneRows = computed<LaneView[][]>(() => {
    const lanes = this.gpuLanes();
    const rows: LaneView[][] = [];
    let at = 0;
    for (const size of laneRowSizes(lanes.length)) {
      rows.push(lanes.slice(at, at + size));
      at += size;
    }
    return rows;
  });

  /** A lane's place among ALL the GPU lanes — its slot number, 1-based. */
  laneOrdinal(lane: LaneView): number {
    return this.gpuLanes().findIndex((row) => row.setId === lane.setId) + 1;
  }

  /** Lanes whose pinned queue the user has unfolded. Folded is the default. */
  readonly expandedLanes = signal<ReadonlySet<string>>(new Set());

  toggleLaneFold(lane: LaneView): void {
    const next = new Set(this.expandedLanes());
    if (next.has(lane.setId)) next.delete(lane.setId);
    else next.add(lane.setId);
    this.expandedLanes.set(next);
  }

  /**
   * THE PENDING COLUMN — everything waiting for ANY machine, in one list.
   *
   * Three kinds of book end up here and they are one kind to the reader: *this
   * is not behind a particular machine.*
   *
   *  - a released book that names no server, or names `any`;
   *  - a STAGED book, which has not been sent at all (its server is chosen here
   *    while nothing is committed — docs/PENDING-QUEUE-AND-GPU-DIAL.md §1-§3);
   *  - a book that TRAVELS NOWHERE, tagged "CPU": it runs on this machine's
   *    local slots and there is no card to pin it to.
   *
   * AND ANYTHING THE LANES DID NOT CLAIM. The filter is "not pinned to a lane
   * that exists, and not on a slot" rather than a list of the three cases
   * above, so a book naming a server that has since been unregistered lands
   * here instead of disappearing off the page. A queue page that can silently
   * stop drawing a queued book is worse than one that draws it in the wrong
   * column.
   *
   * Released first, staged after: the live queue is what a person watches; a
   * staged book is parked until they come back for it (Owen, 2026-09-19: *"put
   * pending at the bottom and active items/up next above it"* — the same
   * ordering, now down a column instead of down the page).
   */
  private readonly sidebarPlans = computed<BookPlanView[]>(() => {
    const busy = this.onSlotJobIds();
    const pinned = new Set<string>();
    for (const list of this.pinnedByLane().values()) for (const plan of list) pinned.add(plan.key);
    return this.visiblePlans()
      .filter((plan) => !pinned.has(plan.key))
      .filter((plan) => !plan.jobIds.some((jobId) => busy.has(jobId)));
  });

  /**
   * UP NEXT · ANY SLOT — released books with no machine named, in the engine's
   * own order. This IS the active queue, and its order is the one `pump()`
   * walks, so the top card is genuinely the next one out.
   */
  readonly upNextColumn = computed<BookPlanView[]>(
    () => this.sidebarPlans().filter((plan) => !plan.allHeld));

  /**
   * PENDING — everything being held back. Two engine states, one thing to the
   * reader: *not ready yet.* The card knows which it is (`staged`), because the
   * toggle's Ready press is `sendPlanToQueue` for one and `startPlan` for the
   * other.
   *
   * IN THE ENGINE'S ONE ORDER, held and staged interleaved (Owen, 2026-09-22:
   * *"if i drag it above another item, it should sit above that item"*). Both
   * kinds are runs in the same `jobs[]`, so a drop here is a `reorder` like any
   * other — but only if the column draws that order. It used to draw held
   * books first and staged after, which is two orders, and a staged book
   * dropped above a held one would have been moved in `jobs[]` and then drawn
   * back underneath it.
   *
   * During a drop the column draws the order the hand made
   * ({@link droppedHeld}), for `visiblePlans`' reason: the move is one
   * `reorder` per run and each pushes a snapshot.
   */
  readonly heldColumn = computed<PendingEntry[]>(() => {
    const held: PendingEntry[] = this.sidebarPlans()
      .filter((plan) => plan.allHeld)
      .map((plan) => ({ plan, staged: false }));
    const staged: PendingEntry[] = this.tray.pending().map((plan) => ({ plan, staged: true }));
    const entries = [...held, ...staged];
    const dropped = this.droppedHeld();
    const rank = dropped !== null
      ? new Map(dropped.map((key, index) => [key, index]))
      : this.engineRank(entries.map((entry) => entry.plan));
    // A book staged by someone else while a drop is in flight is not in the
    // drawn order the hand made; it goes last until the drop settles and the
    // engine's order takes over again.
    const place = (key: string): number => rank.get(key) ?? Number.MAX_SAFE_INTEGER;
    return entries.sort((a, b) => place(a.plan.key) - place(b.plan.key));
  });

  /** Pending's drawn order while a drop onto it is being applied. Null otherwise. */
  private readonly droppedHeld = signal<string[] | null>(null);

  /** Each plan's place in `jobs[]` — the position of its earliest run. */
  private engineRank(plans: readonly BookPlan[]): Map<string, number> {
    const at = new Map(this.queueService.snapshot().jobs.map((job, index) => [job.id, index]));
    return new Map(plans.map((plan) => [
      plan.key, Math.min(...plan.jobIds.map((jobId) => at.get(jobId) ?? Number.MAX_SAFE_INTEGER)),
    ]));
  }

  /** The part of the sidebar that has a queue order at all. */
  private pendingOrdered(): BookPlanView[] {
    return this.upNextColumn();
  }

  // ── Dragging a book onto a machine ───────────────────────────────────────
  //
  // Owen, 2026-09-20, on the shape this replaces: a list with a machine
  // dropdown made the reader reconstruct "which books are behind which
  // machine" from N separate answers. Dragging a card onto a lane IS the
  // answer, and it writes the same `waitFor` the dropdown wrote.
  //
  // THE ENGINE HAS ONE ORDER. There is no per-lane queue in `queue.json` —
  // `pump()` walks a single flat `jobs[]` from the front — so a lane-local drop
  // has to be translated into a statement about the global order. The rule is
  // the only one that survives a book being pinned anywhere:
  //
  //   the dropped book goes BEFORE the lane-neighbour that now follows it;
  //   dropped last in a lane, before the next global plan after that lane's
  //   last book; and with no neighbours at all, nowhere — the order is left
  //   exactly as it was.
  //
  // That last case is deliberate. Pinning a book to an EMPTY lane says nothing
  // about where it belongs in the queue, and sending it to the back (the other
  // plausible reading of "dropped last") would demote a book for the crime of
  // being given a free machine.

  /** The plan under the hand, while a drag is in flight. Null the rest of the time. */
  readonly dragging = signal<BookPlanView | null>(null);

  /** Which list the hand is over: a lane's `setId`, or {@link PENDING_LIST}. */
  readonly hoverList = signal<string | null>(null);

  readonly pendingList = PENDING_LIST;
  readonly upNextList = UP_NEXT_LIST;

  dragStarted(plan: BookPlanView): void {
    this.dragging.set(plan);
  }

  dragEnded(): void {
    this.dragging.set(null);
    this.hoverList.set(null);
  }

  clearHover(key: string): void {
    if (this.hoverList() === key) this.hoverList.set(null);
  }

  /**
   * WHAT A BOOK RUNNING A STEP ON A CARD CAN AND CANNOT DO, in one sentence.
   *
   * It can be moved to another server — the running step finishes where it is
   * and the rest follows (2026-10-22) — but not to Pending or Up next while the
   * step runs: that is Stop's job, which gives the card up properly. The
   * sentence is on the "on a card" pill and on the columns that refuse it.
   */
  lockedReason(plan: BookPlan): string | null {
    if (!this.isLocked(plan)) return null;
    return 'This book is running a step on a card. Drag it to another server and the rest of it '
      + 'follows once that step lands, or Stop it to send it to Pending; it keeps what it has finished.';
  }

  /**
   * LOCKED MEANS ON THE CARD RIGHT NOW — a running step, and nothing else.
   *
   * Owen, 2026-09-20: *"i canceled one that was currently in the queue but its
   * still taking up the slot. i cant move it out."* This read `true` for any
   * book with a resolved venue, so a book he STOPPED — held, not running, but
   * still pinned to the machine it started on (kept for §4.3, "a job finishes
   * where it started", so a resume lands on the same card) — was undraggable
   * and drawn as a card occupant. A stopped book is not on the card; pinning it
   * only says WHERE it would resume.
   *
   * So the pin no longer locks. Dragging a stopped book to Pending routes
   * through `returnToPending`, which clears the pin when nothing stands on the
   * card and keeps it when the book is genuinely mid-hold across GPU acts — the
   * same guarded release the engine already owns. Only a running step forbids
   * the drag, because you cannot move a render off a card mid-chunk.
   */
  isLocked(plan: BookPlan): boolean {
    return plan.steps.some((step) => step.status === 'running');
  }

  /**
   * WHY THIS LANE WILL NOT TAKE THIS BOOK, or null when it will.
   *
   * Every refusal is a fact the SNAPSHOT already states — the operator's switch,
   * the transport's last answer, the step module's own `travels`, the engine's
   * published capability. Nothing is re-measured here and nothing is invented: a
   * page that decided for itself whether a machine was reachable would be a
   * second opinion about a decision the scheduler has already made.
   */
  pinRefusal(lane: LaneView, plan: BookPlanView | null): string | null {
    if (plan === null) return null;
    if (!plan.travels) {
      return `${plan.title} runs on this machine's CPU slots. It cannot be pinned to a card.`;
    }
    // A RUNNING book is taken too: its running step finishes where it is and the
    // rest of the book follows (`followMove` in the queue engine).
    // A PAUSED LANE TAKES WORK (Owen, 2026-09-22: *"i should be able to drag
    // something to a gpu slot even if it's paused. it should stay there until i
    // start the slot's queue rather than moving to another"*). Pausing is the
    // operator's switch, not a fault: `decideWaitFor` already HOLDS a book that
    // names a server that is off and never re-routes it to another, so the drop
    // is the queue being filled for later, and `dragNote` says it waits.
    if (!lane.disabled && lane.down) return `${lane.setLabel} is not answering — ${lane.down}`;
    /*
     * THIS ENGINE HAS PUBLISHED IT CANNOT SERVE THE BOOK'S CLASS — the drop
     * refused at the lane, mirroring what the scheduler does at admission (Owen's
     * pages-refused report, 2026-09-21). Only an EXPLICIT `false` refuses: a
     * class this engine has said nothing about is `unknown`, which is capable, so
     * a fresh lane never turns a book away. Crucible has no `summary` on the
     * capability decision yet, so the line is derived from the class name rather
     * than pasting the engine's internal reason.
     */
    const refused = plan.classes.filter((klass) => lane.servedClasses[klass] === false);
    if (refused.length > 0) {
      return `${lane.setLabel} can't serve ${refused.join(', ')} — drop it on a server that can.`;
    }
    return null;
  }

  /**
   * THE DROP PREDICATES. Stable arrow properties, not methods called from the
   * template: a predicate rebuilt on every change-detection pass would hand CDK
   * a new function mid-drag.
   *
   * The lane reads its refusal off its OWN `cdkDropListData`, so one predicate
   * serves every lane.
   */
  readonly acceptPin = (drag: CdkDrag<BookPlanView>, drop: CdkDropList<LaneView>): boolean =>
    this.pinRefusal(drop.data, drag.data ?? null) === null;

  /** Up next takes anything that could be dragged at all. "Any machine" refuses nobody. */
  readonly acceptUnpin = (drag: CdkDrag<BookPlanView>): boolean =>
    drag.data === undefined || !this.isLocked(drag.data);

  /** Pending takes what can be held — see {@link holdRefusal}. */
  readonly acceptHold = (drag: CdkDrag<BookPlanView>): boolean =>
    drag.data === undefined || this.holdRefusal(drag.data) === null;

  /**
   * WHY PENDING WILL NOT TAKE THIS BOOK, or null when it will.
   *
   * A book that travels nowhere has no staging to return to —
   * `returnToPending` refuses it by name. The ⋯ menu's Cancel removes such a
   * book, and a drag used to do the same through `cancelBook`: a card dragged
   * to Pending simply vanished. Deleting is never what a drag means, so the
   * column refuses it and says so. One already held is only being moved.
   */
  holdRefusal(plan: BookPlanView): string | null {
    if (this.isLocked(plan)) return this.lockedReason(plan);
    const alreadyHeld = plan.allHeld && this.serverOf(plan) === null;
    if (!plan.travels && !alreadyHeld) {
      return `${plan.title} runs on this machine's CPU slots and can't go back to Pending.`;
    }
    return null;
  }

  /**
   * WHAT A DROP HERE WOULD MEAN, said inside the target while the hand is over
   * it — or why it would be refused.
   *
   * The refusal sentence is shown even though `cdkDropListEnterPredicate` has
   * already refused the drop, and that is the point: a target that simply will
   * not take a card, with nothing on screen saying why, is exactly the failure
   * this page exists to remove.
   */
  dragNote(key: string): string | null {
    const plan = this.dragging();
    if (plan === null || this.hoverList() !== key) return null;
    // THREE DROPS, THREE MEANINGS, and the note says which one this is. They
    // look identical to the hand — a card over a list — and two of them change
    // whether the book runs at all.
    if (key === UP_NEXT_LIST) {
      return `Ready — ${plan.title} takes the first free card.`;
    }
    if (key === PENDING_LIST) {
      return this.holdRefusal(plan) ?? `Pending — ${plan.title} is held until you press Ready.`;
    }
    const lane = this.gpuLanes().find((row) => row.setId === key);
    if (lane === undefined) return null;
    const refusal = this.pinRefusal(lane, plan);
    if (refusal !== null) return refusal;
    if (lane.disabled) {
      return `Paused — ${plan.title} waits on ${lane.setLabel} until you start it.`;
    }
    return `Ready, on ${lane.setLabel} — ${plan.title} runs after the books above it.`;
  }

  /**
   * A DROP ON A LANE IS ALSO A READY PRESS (Owen, 2026-09-20: *"if it's
   * dragged from the pending list to a gpu slot, it automatically flips from
   * pending to ready"*).
   *
   * Release first, pin second, place third — in that order, because a pinned
   * book that is still held is a card sitting under a machine that will never
   * pick it up, which is exactly the state a person dragging it there is
   * trying to leave. The release is the SAME door the toggle presses.
   */
  onLaneDrop(lane: LaneView, event: CdkDragDrop<LaneView>): void {
    const plan = event.item.data as BookPlanView | undefined;
    if (plan === undefined) return;
    const siblings = this.lanePinned(lane).filter((row) => row.key !== plan.key);
    const pinning = this.serverOf(plan) !== lane.setId;
    this.report((async () => {
      /*
       * PIN BEFORE RELEASE, and refuse an already-running book before anything
       * is started.
       *
       * `applyMove` pins AFTER a release, and for a drop onto a SPECIFIC slot
       * that order is the bug Owen hit (2026-09-21): `release` (startPlan) makes
       * the book runnable with NO server named, and main's pump launches it on
       * the first reachable card — "any" — in the gap before the pin lands. That
       * stamps `waitForResolved` on the wrong machine and then REFUSES the pin
       * the drop actually asked for, so a book dropped on the WSL slot flipped to
       * "any" and ran on the Mac. Pinning while the row is still editable makes
       * it START on the slot it was dropped on. A row already taken by a card is
       * MOVED (2026-10-22): its running step finishes where it is and the rest
       * of the book follows to this lane (`followMove` in the queue engine).
       */
      const memo = {
        waitFor: this.waitForValue(plan) || 'any',
        index: this.tray.plans().findIndex((row) => row.key === plan.key),
      };
      if (pinning) await this.setPlanServer(plan, lane.setId);
      const released = await this.release(plan);
      const now = released ?? plan;
      await this.placeBefore(now, this.targetFor(siblings, event.currentIndex));
      this.toasts.show({
        tone: 'success',
        kicker: pinning ? `Ready on ${lane.setLabel}` : 'Moved up this lane',
        title: now.title,
        meta: pinning ? 'Its server changed for every step of the book.' : 'Moved in the queue.',
        cover: now.cover,
        action: { label: 'Undo', run: () => this.report(this.undoMove(now, memo)) },
      });
    })());
  }

  /**
   * A DROP ON *UP NEXT* MEANS READY, ON ANY MACHINE.
   *
   * Release it if it was held or staged, un-name its server if it had one, and
   * put it where the hand let go. Owen: *"if theyre in the active queue and not
   * the pending queue then they're set automatically to 'any slot' by nature of
   * where they sit."* — this is that sentence, executed.
   *
   * A book dropped here with no position to speak of (it was staged, so it is
   * not in `jobs[]` at all until the release lands) goes to the FRONT, which is
   * the same place the Ready button puts it.
   */
  onUpNextDrop(event: CdkDragDrop<unknown>): void {
    const plan = event.item.data as BookPlanView | undefined;
    if (plan === undefined) return;
    const siblings = this.pendingOrdered().filter((row) => row.key !== plan.key);
    const index = Math.min(event.currentIndex, siblings.length);
    const unpinning = this.serverOf(plan) !== null;
    this.report((async () => {
      const released = await this.release(plan);
      const placed = this.targetFor(siblings, index);
      await this.applyMove(
        released ?? plan,
        unpinning ? 'any' : null,
        // A book that was staged has no rank at all until the release lands,
        // so "dropped into an empty Up next" has no neighbour to sit behind
        // and `none` would leave it wherever the engine appended it. The drop
        // was a Ready press; the front is what a Ready press means.
        released !== null && placed.kind === 'none' ? { kind: 'front' } : placed,
        released === null && !unpinning ? 'Moved up the queue' : 'Ready',
      );
    })());
  }

  /**
   * A DROP ON *PENDING* MEANS HELD, AT THE PLACE THE HAND LET GO.
   *
   * Owen: *"the user can grab a queue item and drag it from a gpu slot back to
   * the pending list and it flips from ready to pending again."*
   *
   * NO DIALOG (Owen, 2026-09-22: *"it sohuldnt ask if i want to drag it back to
   * pending. i just dragged it back to pending. obviously thats where i want
   * it."*). The ⋯ menu's Back to Pending still asks through `cancelBook`,
   * because a click can be a slip; a drag carried all the way to the Pending
   * column cannot. Banked work is NOT lost by this — a return keeps what a run
   * finished, and the resume picks it up — so what the dialog used to say is
   * said in the toast instead, after the fact, where it informs rather than
   * blocks.
   *
   * THEN PLACED, because Pending has an order: it is the same `jobs[]` as
   * everything else (see `heldColumn`). A book already held is only moved.
   */
  onPendingDrop(event: CdkDragDrop<unknown>): void {
    const plan = event.item.data as BookPlanView | undefined;
    if (plan === undefined) return;
    const drawn = this.heldColumn().map((entry) => entry.plan);
    const siblings = drawn.filter((row) => row.key !== plan.key);
    const index = Math.min(event.currentIndex, siblings.length);
    const returning = !(plan.allHeld && this.serverOf(plan) === null);
    const order = [...siblings.slice(0, index), plan, ...siblings.slice(index)];
    if (!returning && order.every((row, at) => row.key === drawn[at]?.key)) return;
    this.report((async () => {
      this.droppedHeld.set(order.map((row) => row.key));
      try {
        let warning: string | null = null;
        if (returning) {
          try {
            warning = await this.tray.returnPlanWarning(plan);
          } catch {
            // `cancelBook`'s rule: the caveat is a courtesy, and a page that
            // could not look it up must not refuse the move over it.
            warning = null;
          }
          await this.tray.returnPlanToPending(plan);
          await this.queueService.refreshFromBackend();
        }
        await this.placeAmong(plan, siblings, index);
        await this.queueService.refreshFromBackend();
        if (returning) {
          this.toasts.show({
            tone: 'success',
            kicker: 'Back to Pending',
            title: plan.title,
            meta: warning ?? 'Held until you press Ready.',
            cover: plan.cover,
            action: null,
          });
        }
      } finally {
        this.droppedHeld.set(null);
      }
    })());
  }

  /**
   * PUT A BOOK AT `index` AMONG `siblings` — a list that is a subsequence of
   * `jobs[]` and does not hold the book — in the engine's one order.
   *
   * In front of the sibling now at `index`; dropped past the last one, in
   * front of whatever run follows that sibling in `jobs[]` (or at the very end
   * when nothing does). An empty list says nothing about position, so nothing
   * moves — `targetFor`'s rule for an empty lane.
   *
   * Every run of the book goes before the same target, which keeps the book's
   * own chain in order (`reorderPlans` says why).
   */
  private async placeAmong(plan: BookPlan, siblings: readonly BookPlan[], index: number): Promise<void> {
    if (siblings.length === 0) return;
    const jobs = this.queueService.snapshot().jobs.map((job) => job.id);
    const moving = new Set(plan.jobIds);
    let before: string | null;
    const next = siblings[index];
    if (next !== undefined) {
      before = next.jobIds[0];
    } else {
      const last = siblings[siblings.length - 1];
      const lastAt = Math.max(...last.jobIds.map((jobId) => jobs.indexOf(jobId)));
      before = jobs.slice(lastAt + 1).find((jobId) => !moving.has(jobId)) ?? null;
    }
    for (const jobId of plan.jobIds) await this.queueService.reorderJobsById(jobId, before);
  }

  /**
   * MAKE A BOOK RUNNABLE, and answer with the version of it the engine now
   * holds — or null when it was already running.
   *
   * Two doors because there are two states behind "not ready": a STAGED book
   * has never been in `jobs[]` (`sendPlanToQueue`) and a HELD one is in it with
   * every step latched off (`startPlan`). Both end in the same place.
   *
   * THE RE-READ IS NOT OPTIONAL. A staged book gets its rank the moment it is
   * sent, and everything after this — the placement, the move to the top — is
   * arithmetic on `tray.plans()`. Acting on the snapshot from before the send
   * would be arithmetic on a list the book is not in yet, which is silently no
   * move at all. Success is a verified state, so we re-read main and look the
   * book up again.
   */
  private async release(plan: BookPlanView): Promise<BookPlanView | null> {
    const staged = this.tray.pending().some((row) => row.key === plan.key);
    if (!staged && !plan.allHeld) return null;
    if (staged) await this.tray.sendPlanToQueue(plan);
    else await this.tray.startPlan(plan);
    await this.queueService.refreshFromBackend();
    return this.tray.plans().find((row) => row.key === plan.key) ?? null;
  }

  /**
   * WHICH GLOBAL PLAN THE DROPPED BOOK GOES IN FRONT OF.
   *
   * `siblings` is the destination list WITHOUT the dragged book, which is what
   * `currentIndex` counts against in both of CDK's cases (a move within a list
   * reports the index after the lift; a move between lists reports the
   * insertion index in a list that never held it).
   *
   * The folded tail needs no special case: `laneRows` draws a PREFIX of
   * `lanePinned`, so an index past the drawn cards lands on the first folded
   * one — which is exactly where the eye says the card went.
   */
  private targetFor(siblings: BookPlanView[], index: number): OrderTarget {
    const before = siblings[index];
    if (before !== undefined) return { kind: 'before', plan: before };
    const last = siblings[siblings.length - 1];
    if (last === undefined) return { kind: 'none' };
    const plans = this.tray.plans();
    const at = plans.findIndex((row) => row.key === last.key);
    const next = at < 0 ? undefined : plans[at + 1];
    return next === undefined ? { kind: 'end' } : { kind: 'before', plan: next };
  }

  /**
   * PIN, THEN PLACE — and say so, with an Undo.
   *
   * The order of the two halves is load-bearing: `setWaitFor` is the one main
   * can REFUSE (the book was taken by a card before the change arrived), and a
   * reorder applied first would leave the queue rearranged for a pin that never
   * happened. A refusal is rethrown to `report`, which puts main's own sentence
   * on screen.
   *
   * THE UNDO IS BEST-EFFORT AND SAYS SO BY BEING AN UNDO RATHER THAN A REVERT:
   * it puts the book's server back and moves it back to the index it held, in
   * the queue AS IT STANDS THEN. If the queue moved on — a book finished, two
   * more were added — the index is the honest target, not a promise that the
   * whole queue returns to a previous state. Nothing here caches a queue; main
   * owns it.
   */
  private async applyMove(
    plan: BookPlanView, server: string | null, target: OrderTarget, kicker: string,
  ): Promise<void> {
    const memo = {
      waitFor: this.waitForValue(plan) || 'any',
      index: this.tray.plans().findIndex((row) => row.key === plan.key),
    };
    if (server !== null) await this.setPlanServer(plan, server);
    await this.placeBefore(plan, target);
    this.toasts.show({
      tone: 'success',
      kicker,
      title: plan.title,
      meta: server === null ? 'Moved in the queue.' : 'Its server changed for every step of the book.',
      cover: plan.cover,
      action: { label: 'Undo', run: () => this.report(this.undoMove(plan, memo)) },
    });
  }

  private async undoMove(plan: BookPlanView, memo: { waitFor: string; index: number }): Promise<void> {
    await this.setPlanServer(plan, memo.waitFor);
    if (memo.index < 0) return;
    const plans = this.tray.plans();
    const from = plans.findIndex((row) => row.key === plan.key);
    if (from < 0 || from === memo.index) return;
    const optimistic = [...plans];
    moveItemInArray(optimistic, from, memo.index);
    this.droppedPlans.set(optimistic);
    await this.applyPlanOrder(plans, from, memo.index);
  }

  /**
   * Put a book in front of another one, in the engine's ONE order.
   *
   * Goes through the SAME `applyPlanOrder` a Move-to-top does, so the optimistic
   * redraw, the refusal and the re-read are one path with one set of rules.
   */
  private async placeBefore(plan: BookPlanView, target: OrderTarget): Promise<void> {
    if (target.kind === 'none') return;
    const plans = this.tray.plans();
    const from = plans.findIndex((row) => row.key === plan.key);
    // A STAGED book is not in `plans()` at all — it has been pinned, which is
    // the whole of what a drop onto a lane means for it, and it has no rank to
    // change. It still needs Send to queue.
    if (from < 0) return;
    const remaining = plans.filter((_, index) => index !== from);
    const to = target.kind === 'front'
      ? 0
      : target.kind === 'end'
        ? remaining.length
        : remaining.findIndex((row) => row.key === target.plan.key);
    if (to < 0 || to === from) return;
    const optimistic = [...plans];
    moveItemInArray(optimistic, from, to);
    this.droppedPlans.set(optimistic);
    await this.applyPlanOrder(plans, from, to);
  }

  /**
   * THE SERVER THIS LANE'S SWITCH WOULD GOVERN, or null when it has none.
   *
   * A switch is only honest above a lane whose work the registry can actually
   * be told to stop sending. Two GPU lanes have no server behind them —
   * `local-longform-align` is this app's own aligner (until it becomes a
   * Crucible job) and `local-work` is the CPU pair — and a checkbox over either
   * would be one that writes nothing, or worse, writes `routing.disabled` for a
   * name no registry has.
   *
   * Owen on the CPU pair: *"those belong to the local system... they obviously
   * cant be disabled. no enable/disable button for them."* The same reasoning
   * reaches the aligner row, which he did not name: there is nowhere else for
   * that work to go either.
   */
  switchOf(lane: LaneView): string | null {
    if (lane.resource !== 'gpu') return null;
    if (lane.setId === LOCAL_WORK_SET || lane.setId === LONGFORM_ALIGN_SET) return null;
    return lane.setId;
  }

  /** The server whose switch is mid-flight, so its box cannot be double-clicked. */
  readonly switching = signal<string | null>(null);

  /**
   * FLIP ONE MACHINE ON OR OFF — `routing.disabled`, through the same
   * `setEnabled` the Settings panel writes. Nothing here decides where work
   * goes: `decideWaitFor` has always held a named server that is off and has
   * always skipped one for `any`. This is the switch, not the rule.
   *
   * It DEFERS: a render already on that
   * card keeps it (§4.3 — a job finishes where it started), and the row says so
   * by staying `retiring` until its occupant lands. Switching a machine off can
   * never take work off it.
   *
   * A refusal is SAID. The only one main can give is a name this machine does
   * not have, which would mean the bench and the registry had come apart — and
   * a switch that silently sprang back would be the worst way to learn it.
   */
  async toggleServer(server: string, enabled: boolean): Promise<void> {
    if (this.switching() !== null) return;
    this.switching.set(server);
    try {
      const res = await this.electronService.crucible.setEnabled(server, enabled);
      if (!res.success) {
        this.toasts.problem(res.error || `"${server}" could not be switched ${enabled ? 'on' : 'off'}.`);
      }
    } catch (err) {
      this.toasts.problem((err as Error)?.message
        || `"${server}" could not be switched ${enabled ? 'on' : 'off'}.`);
    } finally {
      this.switching.set(null);
    }
  }

  // ── READY / PENDING ──────────────────────────────────────────────────────
  //
  // Owen, 2026-09-20: *"the send to queue button should be a toggle that says
  // something like 'ready' or 'pending' maybe. … if they click the ready
  // button, it jumps to the top of the queue list and waits for an open gpu."*
  // And, on the other direction: *"the user can grab a queue item and drag it
  // from a gpu slot back to the pending list and it flips from ready to pending
  // again."*
  //
  // THIS IS ONE STATE WITH TWO SPELLINGS IN THE ENGINE, which is why it was
  // four buttons before: a STAGED book is not in `jobs[]` at all and a HELD one
  // is in it with its steps latched off. The card knows which it is drawn from
  // and the toggle picks the door; the user only ever sees "ready" and "not".
  //
  // Nothing new was taught to main. Ready is `sendPlanToQueue` or `startPlan`
  // plus the reorder a Move-to-top always did; Pending is `cancelBook`, warning
  // dialog included.

  /** Is this book in the live queue and free to be claimed? */
  isReady(plan: BookPlan, staged: boolean): boolean {
    return !staged && !plan.allHeld;
  }

  /**
   * FLIP IT — and, going Ready, put it at the FRONT.
   *
   * "Ready" that only meant "a member of the list" would be a press with no
   * visible effect on a queue of eleven: the engine claims work from the front,
   * so the honest reading of *"it jumps to the top of the queue list and waits
   * for an open gpu"* is the reorder, and it goes through the same
   * `applyPlanOrder` a drag and Move-to-top do.
   *
   * The reorder is attempted only once the release has been VERIFIED (see
   * `release`): a staged book has no rank until it is in `jobs[]`, and moving
   * a row that is not there yet is silently nothing.
   */
  setReady(plan: BookPlanView, staged: boolean, ready: boolean): void {
    if (ready === this.isReady(plan, staged)) return;
    if (!ready) {
      void this.cancelBook(plan);
      return;
    }
    this.report((async () => {
      const released = await this.release(plan);
      await this.applyMove(released ?? plan, null, { kind: 'front' }, 'Ready');
    })());
  }

  /**
   * THE X — out of the queue altogether (Owen: *"if the user hits X, it removes
   * it from the queue completely"*).
   *
   * One call for both states, because `cancelPlan` already walks every run of
   * the book whether it was staged or released. Nothing already rendered is
   * deleted, which is what the button's tooltip says and what `removeRun`
   * actually does.
   */
  removeFromQueue(plan: BookPlan): void {
    this.cancelPlan(plan);
  }

  /**
   * THE COLLAPSED CARD'S ONE MUTED LINE — what this book is, and where that
   * has got to. Owen, 2026-09-20: the card is *"a single small unit"* with the
   * tasks behind a chevron, so this line is the whole of what a book says
   * until someone opens it.
   *
   * Composed in ONE place, in the same grammar the finished block uses
   * ("4 steps · finished 7:52 PM"), so a book reads the same way in all three
   * of its tenses:
   *
   *   staged   4 steps · Narrate → Enhance (RVC) → Assemble M4B
   *   running  4 steps · Narrate 41m left · on <machine>
   *   held     4 steps · held
   *
   * A BOOK NOT SENT YET SHOWS ITS CHAIN, because it has no state worth a word
   * — "held" is what the column it sits in already says — and the chain is the
   * question the card was carrying four repeated rows to answer.
   *
   * A LIVE ONE SHOWS THE STEP THAT IS MOVING and how long it has left, falling
   * back to its percentage when nothing has been measured yet and to neither
   * when there is nothing honest to say. The venue rode here from the "Runs
   * on" chip: it is a standing fact about where the book sits, which is what
   * this line is for.
   */
  bookLine(plan: BookPlan, staged: boolean): string {
    const parts = [`${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}`];
    if (staged) {
      // NOT the chain. Owen, 2026-09-20: a staged card's meta was every step's
      // full label joined with " → ", and a step label carries the whole book
      // ("Read the pages — Unspeakable Truths… (2022).pdf"), so a one-step read
      // wrapped the collapsed card to six lines while a queued card stayed one.
      // The chain lives in the ladder the card opens to; the collapsed line just
      // says the book is parked.
      parts.push('not sent yet');
      return parts.join(' · ');
    }
    const running = plan.steps.find((step) => step.status === 'running') ?? null;
    if (running !== null) {
      const measured = this.etaFor(running.stepId)
        ?? (running.percent === null ? null : `${Math.round(running.percent)}%`);
      parts.push(measured === null ? running.label : `${running.label} ${measured}`);
    } else if (plan.allHeld) {
      parts.push('held');
    } else {
      parts.push('waiting');
    }
    if (plan.travels && plan.waitForResolved.length > 0) {
      parts.push(`on ${plan.waitForResolved.join(' + ')}`);
    }
    return parts.join(' · ');
  }

  /** Which way the Ready/Pending pill will flip, said before it is pressed. */
  readyHint(plan: BookPlan, staged: boolean): string {
    return this.isReady(plan, staged)
      ? 'In the queue — it starts on the first machine that will take it. Press to move it to '
        + 'Pending instead, or drag it onto a lane to name one.'
      : 'In Pending — nothing starts it, and it keeps its settings and anything it has rendered. '
        + 'Press to move it to the front of the queue.';
  }

  /**
   * THE CHEVRON PRESSES, each with whether its book was running when pressed —
   * not the books that are open.
   *
   * The default is not the same on every card (`planOpen`): a book that is
   * running opens, because its ladder is the live progress; every other book
   * is one small rectangle. A press turns the default the other way, and only
   * while the book is still in the state it was pressed in
   * (shared/queue/fold.ts): a waiting card opened to look at its steps must not
   * read as CLOSED once that book is on a card (Owen, 2026-11-07).
   */
  readonly foldPresses = signal<FoldPresses>(new Map());

  /** Open by default while something is on a card; folded otherwise. */
  planOpen(plan: BookPlan): boolean {
    return foldOpen(this.foldPresses(), plan.key, this.runningSteps(plan) > 0);
  }

  togglePlanChain(plan: BookPlan): void {
    this.foldPresses.set(pressFold(this.foldPresses(), plan.key, this.runningSteps(plan) > 0));
  }

  /**
   * The same fold, reached from a lane's "On the card now" — which draws the
   * SLOT rather than the book, and so knows a job id and not a plan key.
   *
   * Open when the job belongs to no plan the tray can see: that is the beat
   * between a run starting and the next snapshot describing it, and folding a
   * running book away because the page has not caught up yet would hide the
   * one readout the lane exists for.
   */
  occupantOpen(jobId: string): boolean {
    const plan = this.planForJob(jobId);
    return plan === null ? true : this.planOpen(plan);
  }

  toggleOccupantChain(jobId: string): void {
    const plan = this.planForJob(jobId);
    if (plan !== null) this.togglePlanChain(plan);
  }

  /**
   * WHY A STEP IS STILL, or null when the ladder has already said it.
   *
   * Owen, 2026-09-20: *"the 'waiting for [x] to finish' can be removed too. the
   * user can tell that by how the line is structured."* The chain is drawn in
   * order, with a spine down it, so `waiting-parent` is the drawing's own
   * sentence written out a second time under every step but the first.
   *
   * EVERY OTHER KIND STAYS. They carry what the order cannot: an admission
   * hold ("waiting for the card"), a machine that is not answering, a paused
   * queue, a step you stopped and the percentage it stopped at, a book held
   * behind something that is not simply the rung above it. One place decides,
   * so a new kind in `shared/queue/bench.ts` arrives on screen rather than
   * arriving silent.
   */
  stepReason(step: PlannedStep): StillReason | null {
    if (step.reason === null) return null;
    return step.reason.kind === 'waiting-parent' ? null : step.reason;
  }

  // ── What a live card's ONE primary button is ─────────────────────────────

  /** How many of this book's steps hold a slot right now. */
  runningSteps(plan: BookPlan): number {
    return plan.steps.filter((step) => step.status === 'running').length;
  }

  /**
   * STOP WHAT THIS BOOK IS RUNNING, leaving the queue running — the same
   * narrow act the slot's own Stop performs, applied to every step of the book
   * at once rather than making the user find them on the bench.
   */
  stopBook(plan: BookPlan): void {
    this.report(this.tray.stopPlan(plan));
  }

  // ── Stopping, and what a stop KEEPS ──────────────────────────────────────
  //
  // Owen, 2026-09-20: *"put Stop in the top right, positioned like its an X.
  // and keep it short"*. The button is two words; the sentence about what it
  // keeps is the dialog, because that is the only thing worth knowing before
  // pressing it and it is different for every book.
  //
  // STOP IS NOT "SEND BACK TO PENDING". That path currently resets progress —
  // a defect in the engine (PK16), being fixed on its own — so this side does
  // not reach for it. A stopped book stays exactly where it is, held, with
  // "Start this book", which resumes from what is already rendered.
  //
  // STOP AND DISCARD IS THE THIRD ANSWER (BF-29). Owen, 2026-12-16: "there
  // should be a full cancel option. if i delete rendered sentences, it should
  // start over fully." It stops the book, takes it out of the queue and deletes
  // what it rendered, so the next Narrate starts from the first sentence with
  // whatever settings are on screen then.

  /** Stop what is on a lane's card, after saying what it keeps. */
  async stopLane(lane: LaneView): Promise<void> {
    const occupant = lane.occupant;
    if (occupant === null) return;
    const plan = this.planForJob(occupant.jobId);
    const answer = plan === null ? 'keep' : await this.confirmStop(plan, lane);
    if (answer === 'cancel') return;
    if (answer === 'discard' && plan !== null) { this.report(this.stopAndDiscard(plan)); return; }
    this.stopStep(occupant.stepId);
  }

  /** Stop every step of a book that holds a slot, after saying what it keeps. */
  async stopBookAsked(plan: BookPlanView, lane: LaneView | null): Promise<void> {
    const answer = await this.confirmStop(plan, lane);
    if (answer === 'cancel') return;
    if (answer === 'discard') { this.report(this.stopAndDiscard(plan)); return; }
    this.stopBook(plan);
  }

  /**
   * "Here is what it keeps" — the dialog, built from the book's own chain, with
   * the third answer that keeps nothing (BF-29).
   *
   * Keep with no dialog when nothing is running: there is no progress to be
   * anxious about and a confirmation would be ceremony.
   */
  private async confirmStop(plan: BookPlanView, lane: LaneView | null): Promise<'keep' | 'discard' | 'cancel'> {
    if (this.runningSteps(plan) === 0) return 'keep';
    const lines = this.chainFor(plan.jobIds[0] ?? '').map((rung) => this.keepLine(rung, lane));
    const answer = await this.dialog.choose({
      title: 'Stop this book?',
      message: `${plan.title} comes off the card and stays here, held. Start picks it up from `
        + 'what it has already rendered. Stop and discard takes it out of the queue and deletes '
        + 'the sentences it rendered, so narrating it again starts from the beginning.',
      detail: lines.join('\n'),
      confirmLabel: 'Stop, keep what’s done',
      alternateLabel: 'Stop and discard',
      cancelLabel: 'Keep going',
      type: 'warning',
    });
    return answer === 'confirm' ? 'keep' : answer === 'alternate' ? 'discard' : 'cancel';
  }

  /**
   * STOP, REMOVE, DELETE WHAT IT RENDERED (BF-29). Stopping first, so the render
   * lets go; removing the runs, so nothing restarts it; then main deletes the
   * book's scratch sessions and its part-finished cached session, after waiting
   * for the stop's own save to land. The audiobooks in output/ are not touched.
   */
  private async stopAndDiscard(plan: BookPlanView): Promise<void> {
    const jobs = this.queueService.snapshot().jobs;
    const projectDir = plan.jobIds.map((id) => jobs.find((job) => job.id === id)?.projectId).find((dir) => !!dir);
    const discard = (window as unknown as {
      electron?: { parallelTts?: { discardBookNarration?: (dir: string) =>
        Promise<{ success: boolean; data?: { scratch: number; published: number }; error?: string }> } };
    }).electron?.parallelTts?.discardBookNarration;
    if (!projectDir || !discard) {
      throw new Error(`${plan.title} names no project folder, so there are no rendered sentences to discard; `
        + 'it was not stopped.');
    }
    await this.tray.stopPlan(plan);
    await this.tray.cancelPlan(plan);
    const res = await discard(projectDir);
    if (!res.success) throw new Error(`${plan.title} was stopped and removed, but its rendered sentences were not deleted: ${res.error}`);
    this.toasts.show({
      tone: 'success',
      kicker: 'Stopped and discarded',
      title: plan.title,
      meta: 'Its rendered sentences are deleted. Narrating it again starts from the beginning.',
      cover: plan.cover,
      action: null,
    });
  }

  /**
   * ONE LINE PER STEP, saying whether the stop keeps it.
   *
   * The count comes from the LANE (`lane.count` is chunks done over total,
   * measured by the bridge) rather than from a number this page works out, for
   * the reason every measurement on this page goes through one owner: two
   * opinions about how much is rendered is the worst possible thing to show
   * somebody deciding whether to stop.
   *
   * ALIGNMENT IS THE EXCEPTION AND IS NAMED. A coverage align has no resumable
   * state — it re-measures the whole book — so promising it is kept would be a
   * promise about a file that does not exist.
   */
  private keepLine(rung: ChainRung, lane: LaneView | null): string {
    if (rung.done) return `KEEP · ${rung.label}`;
    if (rung.status !== 'running') return `—    · ${rung.label}`;
    if (rung.type === 'align') return `—    · ${rung.label} (starts over — nothing to keep)`;
    const onThisLane = lane?.occupant?.stepId === rung.stepId;
    const count = onThisLane ? lane?.count ?? null : null;
    if (count !== null) return `KEEP · ${rung.label} — ${count} rendered so far`;
    return `KEEP · ${rung.label} — what it has rendered so far`;
  }

  /**
   * A RUN'S WHOLE CHAIN, terminal steps included — the step ladder, and the
   * keep-list above.
   *
   * Read off the mirrored snapshot rather than off `BookPlan.steps`, because a
   * plan drops terminal steps by construction (`plansOf` skips them) and the
   * rung a reader most wants is the one that is already DONE: it is the part a
   * stop would keep, and a ladder that begins at the running step cannot show
   * a book is three-quarters through its chain.
   */
  chainFor(jobId: string): ChainRung[] {
    // The bench's ladder, so this lane and the book card below it cannot read a run two ways.
    return runLadder(this.queueService.snapshot(), [jobId]).map((rung) => ({
      stepId: rung.stepId,
      label: rung.label,
      status: rung.status,
      type: rung.type,
      percent: rung.percent,
      doing: rung.doing,
      done: rung.status === 'done',
      brief: BRIEF_STEP_TYPES.has(rung.type),
    }));
  }

  /** The schedulable half of a rung — null for a step that has finished. */
  plannedOf(plan: BookPlan, stepId: string): PlannedStep | null {
    return plan.steps.find((step) => step.stepId === stepId) ?? null;
  }

  /** The word a finished rung wears in the book card. */
  finishedWord(rung: LadderRung): string {
    return rung.status === 'done' ? 'done' : rung.status === 'failed' ? 'failed' : 'removed';
  }

  /**
   * HOW LONG THE WHOLE RUN HAS BEEN WORKING, ticking — every step's own
   * duration added up (`runElapsedSeconds`, which says why a sum and not the
   * wall clock). Null for a run of one step, where it would only repeat that
   * step's Elapsed.
   */
  runTotal(jobId: string): string | null {
    this.eta.tick();
    const job = this.queueService.snapshot().jobs.find((row) => row.id === jobId);
    if (job === undefined || job.steps.length < 2) return null;
    return formatDuration(runElapsedSeconds(
      job.steps.map((step) => ({ startedAt: step.startedAt, completedAt: step.finishedAt })),
      Date.now(),
    ));
  }

  /** The plan a run belongs to, or null while the snapshot catches up. */
  planForJob(jobId: string): BookPlanView | null {
    return this.tray.plans().find((plan) => plan.jobIds.includes(jobId)) ?? null;
  }

  busyLanes(): number {
    return this.tray.lanes().filter(lane => lane.occupant !== null).length;
  }

  // ── Reordering ───────────────────────────────────────────────────────────
  //
  // Owen, 2026-08-27: "give me the ability to drag/drop queue items to different
  // spots in the queue." Order is a real lever here and not decoration — the
  // engine claims work by walking `jobs[]` from the front (queue-engine.ts
  // `pump`), so a book moved up genuinely runs sooner.
  //
  // The mapping from "card dropped at index N" to the engine's run-level
  // `reorder` lives in QueueTrayService.reorderPlans, with the whole book's
  // runs. This half is the affordance and the beat between the drop and main's
  // answer.
  //
  // THE ONE FLAT-LIST DROP HANDLER IS GONE with the band it served. It read
  // `previousIndex`/`currentIndex` straight off the event, which only works
  // while every queued book is in ONE list; a lane-local drop says nothing
  // about a global index, so `targetFor` + `placeBefore` above translate it
  // into the statement the engine can take. The Ready press comes through
  // `applyPlanOrder` for the same reason a drop does: one path, one set of
  // rules for the optimistic redraw, the refusal and the re-read.

  /**
   * The order the user just dropped, held only while its reorder calls are in
   * flight. Null the rest of the time, which is nearly always.
   */
  private readonly droppedPlans = signal<BookPlanView[] | null>(null);

  /** True while a drop is being applied. Move to top is refused meanwhile. */
  readonly reordering = computed(() => this.droppedPlans() !== null);

  /**
   * What the lists draw.
   *
   * Normally the tray's plans, which are the engine's answer and the only order
   * worth believing. During a drop it is the array the user made, because one
   * dropped book is SEVERAL `reorder` calls — one per run in its chain — and
   * every one of them pushes a fresh snapshot. Drawing those would replay the
   * card walking to its new place a run at a time under a hand that has already
   * let go, and would animate from an array that is half-moved.
   */
  readonly visiblePlans = computed<BookPlanView[]>(() => {
    const dropped = this.droppedPlans();
    if (dropped !== null) return dropped;
    return this.tray.plans();
  });

  /**
   * Apply a drop, then take main's word for the result.
   *
   * The refusal is HELD rather than swallowed: it is rethrown for `report` to
   * put on screen, and it is caught here only so the re-read still happens. A
   * book whose second run refused to move has left the queue in a state only
   * main can describe, and that is precisely the moment the band must stop
   * drawing the move that was asked for and start drawing the one that happened.
   */
  private async applyPlanOrder(
    plans: BookPlan[], previousIndex: number, currentIndex: number,
  ): Promise<void> {
    let refusal: unknown = null;
    try {
      await this.tray.reorderPlans(plans, previousIndex, currentIndex);
    } catch (err) {
      refusal = err;
    }
    try {
      await this.queueService.refreshFromBackend();
    } finally {
      this.droppedPlans.set(null);
    }
    if (refusal !== null) throw refusal;
  }

  /** Both shared, so the shelf and this card word the prep pass identically. */
  readonly prepLabel = prepLabel;
  readonly prepFraction = prepFraction;

  /**
   * The mirror's legacy row for a step, or null.
   *
   * Null is a real answer during the beat between a step being composed and the
   * first `queue:changed` carrying it, and the template says so rather than
   * rendering an empty readout that would look like a step reporting nothing.
   */
  rowFor(stepId: string) {
    return this.queueService.jobs().find(row => row.id === stepId) ?? null;
  }

  /**
   * THE ENGINE AND VOICE a narration step renders with, on its line — "Drama 3 ·
   * deathstalker-drama3" — or null for any other step. Owen, 2026-12-16: "we
   * should probably have something to tell the user which voice a queue item is
   * going to use for tts ... maybe just the tts line item says the voice/model".
   * The same two config facts the expanded step's tags show (job-step's
   * configTags), on the line itself, so nobody has to open a row to learn it.
   */
  voiceFor(stepId: string): string | null {
    const row = this.rowFor(stepId);
    if (row === null || row.type !== 'tts-conversion') return null;
    const config = (row.config ?? {}) as Record<string, unknown>;
    const engine = typeof config['ttsEngine'] === 'string' && config['ttsEngine'] ? engineDisplayName(config['ttsEngine']) : null;
    const voice = typeof config['fineTuned'] === 'string' && config['fineTuned'] ? config['fineTuned'] : null;
    const said = [engine, voice].filter((part): part is string => part !== null).join(' · ');
    return said || null;
  }

  /**
   * "1h 12m left" for a running step, or null when nothing honest can be said.
   *
   * Goes through `JobEtaService` rather than doing arithmetic here, because that
   * service is where the ONE throughput sample per job lives: a second
   * measurement taken in this component would drift against the lane card's and
   * show two different answers for the same work on the same screen.
   *
   * `etaDisplay` never returns null — it says "Calculating…" or "Loading
   * models…" while a rate is still being established, which is the honest
   * answer and worth showing. Only the states it renders as `-` (not running,
   * or already complete) collapse to null and draw nothing.
   */
  etaFor(stepId: string): string | null {
    const row = this.rowFor(stepId);
    if (!row) return null;
    const display = this.eta.etaDisplay(row, stagesFor(row));
    if (display === '-') return null;
    // "Calculating…" and "Loading models…" are sentences about the measurement,
    // not durations. Only a duration takes "left" — "Calculating… left" reads as
    // a bug in the app rather than as a state of the work.
    return display.endsWith('…') || display === 'Complete' ? display : `${display} left`;
  }

  toggleStep(stepId: string): void {
    const next = new Set(this.expanded());
    if (next.has(stepId)) next.delete(stepId);
    else next.add(stepId);
    this.expanded.set(next);
  }

  /** How long a finished step took, from its own timestamps. */
  took(run: FinishedRun): string {
    if (!run.startedAt || !run.finishedAt) return '—';
    const seconds = (new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000;
    if (!Number.isFinite(seconds) || seconds < 0) return '—';
    const s = Math.floor(seconds);
    if (s < 60) return `${s}s`;
    const hours = Math.floor(s / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
    return `${minutes}m ${s % 60}s`;
  }

  fileName(filePath: string): string {
    const parts = filePath.replace(/\\/g, '/').split('/');
    return parts[parts.length - 1];
  }

  // ── Controls ─────────────────────────────────────────────────────────────
  //
  // Every one of these is a call into main, which can refuse — "that step has
  // already started", "there is no run by that id". A refusal is SAID, because a
  // button that appears to do nothing is the failure mode this whole redesign
  // exists to remove.

  private report(work: Promise<unknown>): void {
    void work.catch((err: unknown) => {
      this.toasts.problem(err instanceof Error ? err.message : String(err));
    });
  }

  start(stepId: string): void {
    this.eta.forget(stepId);
    this.report(this.tray.startStep(stepId));
  }

  retry(stepId: string): void {
    this.report(this.tray.retryStep(stepId));
  }

  remove(jobId: string): void {
    this.report(this.tray.removeRun(jobId));
  }

  /** Stop the step on a slot, leaving the queue running. See tray.stopStep. */
  stopStep(stepId: string): void {
    this.report(this.tray.stopStep(stepId));
  }

  /**
   * Take one waiting step out. `removeRun` is the same call the failure cards
   * use: for a step inside a multi-step run it cancels just that step, and for a
   * run with nothing else in it it removes the run.
   */
  cancelStep(stepId: string): void {
    this.report(this.tray.removeRun(stepId));
  }

  /**
   * Take every run in a book's plan out of the queue — Pending's Discard,
   * where nothing has been rendered and there is nowhere further back to go,
   * and the live card's *"Remove from queue"* overflow entry.
   */
  cancelPlan(plan: BookPlan): void {
    this.report(this.tray.cancelPlan(plan));
  }

  /**
   * SEND A BOOK BACK TO PENDING — the first entry of the live card's overflow
   * menu, which drops it back rather than deleting it.
   *
   * Owen, 2026-09-18: *"i should be able to stop it from running and move it
   * back to the pending queue if i want … let me change the server again if i
   * want once it re-enters the queue. or delete it if i want. if i hit cancel
   * book while its in queue, it drops back to pending."*
   *
   * A book that TRAVELS goes back to the staging band with its settings intact
   * and its server answerable again. One that does not travel has no staging
   * band to return to — `returnToPending` refuses it by name — so for those this
   * stays what Cancel has always been: out of the queue. Deciding that here
   * rather than letting the engine refuse keeps the button from being one that
   * works on some cards and errors on others.
   *
   * ASKED FIRST when the return would leave banked work behind. A read's pages
   * live in Foundry and this side cannot discard them, so "start over" would
   * quietly mean "resume from page 214" — and that is a thing to learn before
   * pressing, not after.
   */
  async cancelBook(plan: BookPlan): Promise<void> {
    if (!plan.travels) {
      this.report(this.tray.cancelPlan(plan));
      return;
    }
    let warning: string | null = null;
    try {
      warning = await this.tray.returnPlanWarning(plan);
    } catch {
      // The warning is a courtesy and its absence must not block the act: a
      // refusal here would leave the user unable to cancel a book because the
      // page could not look up a caveat about it.
      warning = null;
    }
    if (warning !== null) {
      const go = await this.dialog.confirm({
        title: 'Send this book back to Pending?',
        message: `${plan.title} stops and returns to Pending, where you can change its server or `
          + 'delete it.',
        detail: warning,
        confirmLabel: 'Back to Pending',
        type: 'warning',
      });
      if (!go) return;
    }
    this.report(this.tray.returnPlanToPending(plan));
  }

  clearFinished(): void {
    this.report(this.tray.clearFinished());
  }

  showInFolder(filePath: string): void {
    this.report(this.electronService.showItemInFolder(filePath));
  }
}
