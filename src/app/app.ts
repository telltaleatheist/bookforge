import { Component, DestroyRef, OnInit, inject, computed, signal, effect } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterOutlet } from '@angular/router';
import {
  WindowChromeComponent,
  StatusBarComponent,
  DesktopThemeService
} from './creamsicle-desktop';
import { NavRailComponent, NavRailItem } from './components/nav-rail/nav-rail.component';
import { SetupDownloadDockComponent } from './components/setup-download-dock/setup-download-dock.component';
import { UpdateBannerComponent } from './components/update-banner/update-banner.component';
import { ToastHostComponent } from './components/toast-host/toast-host.component';
import { QueueChipComponent } from './features/queue/components/queue-chip/queue-chip.component';
import { AppUpdateChipComponent } from './components/app-update-chip/app-update-chip.component';
import { AppUpdateService } from './core/services/app-update.service';
import { QueueToastsService } from './features/queue/services/queue-toasts.service';
import { isNarrateOverlay, isStandaloneWindow } from './core/window-role';
import { ElectronService } from './core/services/electron.service';
import { LibraryService } from './core/services/library.service';
import { RuntimeService } from './core/services/runtime.service';
import { SetupDownloadService } from './core/services/setup-download.service';
import { BookConversionService } from './features/studio/services/book-conversion.service';
import {
  NarrationDialogService, type NarrationTarget,
} from './features/studio/services/narration-dialog.service';
import {
  NarrationModalComponent,
} from './features/studio/components/narration-modal/narration-modal.component';
import { DialogService } from './creamsicle-desktop/services/dialog.service';
import { NoticeService } from './core/services/notice.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    RouterOutlet,
    WindowChromeComponent,
    StatusBarComponent,
    NavRailComponent,
    SetupDownloadDockComponent,
    UpdateBannerComponent,
    ToastHostComponent,
    QueueChipComponent,
    AppUpdateChipComponent,
    NarrationModalComponent
  ],
  template: `
    <!-- THE NARRATE OVERLAY DRAWS NOTHING BUT THE DIALOG. This page is laid over
         the book window (electron/narrate-overlay.ts), on a transparent page, and
         everything down to the toast stack is this app's chrome, which it has no
         use for. The narration dialog below is the same block for both. -->
    @if (!isNarrateOverlay) {
    <!-- First-run setup overlay: blocks ONLY on a setup ERROR (needs attention).
         The normal unpack no longer blocks — the user stays on the guided Setup
         page with a bottom progress bar (see setup-progress below); the queue
         defers job start until ready and env-dependent downloads gate on
         runtime.ready(). -->
    @if (showSetupOverlay()) {
      <div class="setup-overlay">
        <div class="setup-card">
          @if (runtime.errorStatus(); as err) {
            <h2>Setup didn't finish</h2>
            <p class="setup-message">{{ err.message }}</p>
            @if (err.error) {
              <p class="setup-error">{{ err.error }}</p>
            }
            <button class="setup-dismiss" (click)="dismissSetup()">Continue anyway</button>
          }
        </div>
      </div>
    }

    <!-- First launch has no separate onboarding modal anymore: the guided Setup
         page (/setup) owns the whole first run, with the library-location picker
         as its first step. The first-run gate below routes there. -->

    <div class="app-container" [attr.data-theme]="themeService.resolvedTheme()">
      <desktop-window
        [showTitlebar]="true"
        [showToolbar]="false"
        [showStatusBar]="true"
        [frameless]="true"
      >
        <!-- Titlebar Left (for macOS-style placement) -->
        <ng-container titlebar-left>
          <div class="titlebar-spacer"></div>
        </ng-container>

        <!-- The queue's face — in the MAIN window only.

             It used to be in every window, and the reasoning was that the queue
             is main's, every window mirrors it, and a readout is something any
             window has a use for. Owen ruled otherwise on 2026-08-19, looking at
             the player: *"it has a queue button on the bookforge player window.
             queue doesnt need to be in that window"* — and he is right about
             what these windows ARE. A popup opened on one book is a place you
             went to do one thing; the queue is the main window's subject, and a
             chip that navigates nowhere from here is chrome asking to be
             explained.

             Suppressed on the SAME test as the nav rail, which turns out to be
             the honest grouping after all: isStandaloneWindow() is already the
             answer to "is this a single-purpose popup", and both the rail and
             this are things such a window has no use for. -->
        @if (!isStandaloneWindow()) {
          <ng-container titlebar-right>
            <!-- BookForge's own update, when one is released: pulses until pressed. -->
            <app-update-chip />
            <app-queue-chip />
          </ng-container>
        }

        <!-- Main content area with nav rail -->
        <div class="app-layout">
          <!-- Navigation Rail (hidden on standalone alignment window) -->
          @if (libraryService.isConfigured() && !isStandaloneWindow()) {
            <app-nav-rail [items]="navItems" />
          }

          <!-- Router Outlet - features manage their own headers -->
          <div class="app-content">
            <router-outlet />
          </div>
        </div>

        <!-- Status Bar -->
        <ng-container statusbar>
          <desktop-status-bar
            [leftItems]="[]"
            [rightItems]="[]"
          />
        </ng-container>
      </desktop-window>
    </div>

    <!-- Persistent download-progress widget: survives navigation away from
         first-run setup so the batch keeps running, visible in a corner. -->
    <app-setup-download-dock />

    <!-- App self-update toast: "update ready — restart to apply" (and download progress). -->
    <app-update-banner />

    <!-- The app's ONE notification stack: completion cards (a run's last step
         landing, or any step failing — shown in whichever window has focus,
         see QueueToastsService) and plain notice lines (NoticeService — the
         non-blocking half of the dialog vocabulary). The bottom-left notice
         banner it replaced is gone (unified 2026-08-17). -->
    <app-toast-host />
    }

    <!-- THE NARRATION DIALOG, hosted once for the whole app.
         Its doors are the versions page's Narrate button, the sentence-cache
         row's Process button, the Browse grid's Process button, and Foundry's
         Narrate — which arrives here as an IPC message with no book on screen
         and no versions component mounted. Hosting it at each door would be
         four copies of its inputs and its close handling.
         The context says WHICH door, and travels with the target as one
         request so it cannot go missing. See NarrationDialogService. -->
    @if (narrationDialog.request(); as r) {
      <app-narration-modal
        [context]="r.context"
        [epubPath]="r.target.epubPath"
        [variantId]="r.target.variantId"
        [projectDir]="r.target.projectDir"
        [title]="r.target.title"
        [author]="r.target.author"
        [year]="r.target.year"
        [coverPath]="r.target.coverPath"
        [outputFilename]="r.target.outputFilename"
        [isArticle]="r.target.isArticle"
        [pending]="r.target.pending"
        [treeParent]="r.target.treeParent"
        (cancelled)="onNarrationCancelled()"
        (queued)="onNarrationQueued()"
      />
    }

    <!-- First-run engine setup: slim progress bar pinned to the bottom while the
         bundled runtime unpacks. The user is kept on the Setup page (redirect in
         the constructor) so they have something to do; this shows live progress. -->
    @if (setupPreparing()) {
      <div class="setup-progress" role="status" aria-live="polite">
        <div class="setup-progress-track">
          <div class="setup-progress-fill" [style.width.%]="runtime.setupProgress()"></div>
        </div>
        <div class="setup-progress-label">
          <span class="setup-progress-spinner"></span>
          <span class="setup-progress-text">Setting up the audiobook engine — {{ runtime.status().message }}</span>
          <span class="setup-progress-pct">{{ runtime.setupProgress() }}%</span>
        </div>
      </div>
    }
  `,
  styles: [`
    .setup-overlay {
      position: fixed;
      inset: 0;
      z-index: 10000;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg-base, #1a1a1a);
      -webkit-app-region: drag; // let the user move the frameless window
    }

    .setup-card {
      max-width: 460px;
      padding: 40px 48px;
      text-align: center;
      color: var(--text-primary, #f0f0f0);
      -webkit-app-region: no-drag;
    }

    .setup-card h2 {
      margin: 16px 0 8px;
      font-size: 18px;
      font-weight: 600;
    }

    .setup-message {
      margin: 4px 0;
      color: var(--text-secondary, #c0c0c0);
      font-size: 14px;
    }

    .setup-hint {
      margin-top: 16px;
      color: var(--text-tertiary, #888);
      font-size: 12px;
    }

    .setup-error {
      margin: 8px 0;
      color: var(--color-danger, #e06c75);
      font-size: 12px;
      font-family: var(--font-mono, monospace);
      word-break: break-word;
    }

    .setup-spinner {
      width: 36px;
      height: 36px;
      margin: 0 auto;
      border: 3px solid var(--border-subtle, rgba(255, 255, 255, 0.15));
      border-top-color: var(--color-accent, #ff7a45);
      border-radius: 50%;
      animation: setup-spin 0.8s linear infinite;
    }

    @keyframes setup-spin {
      to { transform: rotate(360deg); }
    }

    .setup-dismiss {
      margin-top: 16px;
      padding: 8px 20px;
      border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.2));
      border-radius: 6px;
      background: transparent;
      color: var(--text-primary, #f0f0f0);
      font-size: 13px;
      cursor: pointer;
    }

    .setup-dismiss:hover {
      background: var(--bg-hover, rgba(255, 255, 255, 0.08));
    }

    /* First-run engine-setup progress bar (pinned to the bottom of the window). */
    .setup-progress {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 9000;
      background: var(--bg-elevated, #1e1e1e);
      border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.12));
      box-shadow: 0 -2px 12px rgba(0, 0, 0, 0.25);
    }

    .setup-progress-track {
      height: 3px;
      width: 100%;
      background: var(--border-subtle, rgba(255, 255, 255, 0.12));
      overflow: hidden;
    }

    .setup-progress-fill {
      height: 100%;
      background: var(--accent, #29b6f6);
      transition: width 0.6s ease;
    }

    .setup-progress-label {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 16px;
      font-size: 12px;
      color: var(--text-secondary, #c0c0c0);
    }

    .setup-progress-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .setup-progress-pct {
      margin-left: auto;
      flex: none;
      font-variant-numeric: tabular-nums;
      color: var(--text-tertiary, #888);
    }

    .setup-progress-spinner {
      flex: none;
      width: 12px;
      height: 12px;
      border: 2px solid var(--border-subtle, rgba(255, 255, 255, 0.2));
      border-top-color: var(--accent, #29b6f6);
      border-radius: 50%;
      animation: setup-spin 0.8s linear infinite;
    }

    .app-container {
      height: 100vh;
      width: 100vw;
      display: flex;
      background: var(--bg-base);
      overflow: hidden;
    }

    desktop-window {
      width: 100%;
      height: 100%;
    }

    .titlebar-spacer {
      width: 70px; // Space for traffic lights on macOS
    }

    .app-layout {
      display: flex;
      flex: 1;
      width: 100%;
      height: 100%;
      overflow: hidden;
    }

    .app-content {
      flex: 1;
      min-width: 0; // Allow flex shrinking
      height: 100%;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    // Make routed components fill the content area
    :host ::ng-deep router-outlet + * {
      flex: 1;
      width: 100%;
      height: 100%;
    }
  `]
})
export class App implements OnInit {
  readonly themeService = inject(DesktopThemeService);
  readonly libraryService = inject(LibraryService);
  readonly runtime = inject(RuntimeService);
  private readonly router = inject(Router);
  private readonly electron = inject(ElectronService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly setupDownloads = inject(SetupDownloadService);
  // The two halves of "queue this book's conversion": the service that knows how
  // to describe the run, and the one that schedules it. Injected here rather
  // than reached through Studio because the request arrives from another window
  // and Studio may not be mounted.
  private readonly bookConversion = inject(BookConversionService);
  /** Public: the template hosts the one narration dialog off this. */
  readonly narrationDialog = inject(NarrationDialogService);
  private readonly dialog = inject(DialogService);
  private readonly notices = inject(NoticeService);
  // Started in ngOnInit, in EVERY window: which one actually speaks is decided
  // per event by the focus rule, not by the window's kind.
  private readonly queueToasts = inject(QueueToastsService);
  private readonly appUpdates = inject(AppUpdateService);

  // Lets the user dismiss the setup overlay (only reachable in the error state).
  private readonly setupDismissed = signal(false);

  // First-run routing. The guided Setup page (/setup) is now the entire first-run
  // experience — its first step is the library-location picker (no separate
  // onboarding modal). Route there when:
  //   • no library is configured yet (true first run), or
  //   • the library looks configured but the bundled engine was created from
  //     scratch this launch (fresh install whose localStorage onboarding flag
  //     survived an uninstall) — setup was never really done for THIS install.
  private firstRunRouted = false;
  private readonly firstRunGate = effect(() => {
    if (this.firstRunRouted) return;
    if (this.isStandaloneWindow() || this.libraryService.loading()) return;
    if (!this.libraryService.isConfigured()) {
      this.firstRunRouted = true;
      void this.router.navigate(['/setup']);
      return;
    }
    if (this.runtime.freshInstall()) {
      this.firstRunRouted = true;
      void this.router.navigate(['/setup']);
    }
  });

  // The full-screen overlay now blocks ONLY on a setup ERROR (needs attention).
  // During the normal first-run unpack we no longer black out the app — instead
  // we keep the user on the guided Setup page (something to do) and show a slim
  // progress bar pinned to the bottom (setupPreparing / setupProgress below).
  readonly showSetupOverlay = computed(() => {
    if (this.isStandaloneWindow()) return false;
    return !!this.runtime.errorStatus() && !this.setupDismissed();
  });

  // True while the bundled runtime is still unpacking, the library is configured
  // (past onboarding), and this isn't a standalone popup. Drives the slim bottom
  // progress bar — an ambient indicator while the user moves around the app. The
  // guided Setup page shows its own prominent progress + auto-advances home when
  // the user finishes before the engine is ready (FirstRunSetupComponent).
  readonly setupPreparing = computed(() =>
    this.runtime.preparing()
    && this.libraryService.isConfigured()
    && !this.isStandaloneWindow()
  );

  dismissSetup(): void {
    this.setupDismissed.set(true);
  }

  // Hide nav rail for standalone popup windows (alignment, editor, etc.).
  // The test itself lives in core/window-role.ts now: it is a fact about the
  // WINDOW, and the queue mirror needs the same answer to keep once-per-event
  // effects from running once per window.
  readonly isStandaloneWindow = computed(() => isStandaloneWindow());
  /** Read once: this page is opened AT its route and never leaves it. */
  readonly isNarrateOverlay = isNarrateOverlay();

  // Navigation items for the nav rail
  readonly navItems: NavRailItem[] = [
    {
      // Unified Library + Studio: Browse grid + production Workspace in one view.
      id: 'library',
      icon: '\u{1F4DA}', // Books emoji
      label: 'Library',
      route: '/studio'
    },
    {
      // Directly under Library, above Live TTS — Owen's placement: the chip in
      // the title bar shows the queue, but the tab is how he actually opens it,
      // and a reach he makes constantly belongs at the top of the rail. (It was
      // demoted below the since-deleted Enhance tab for a day when the chip
      // arrived; overruled.)
      id: 'queue',
      icon: '\u{23F3}', // Hourglass emoji
      label: 'Queue',
      route: '/queue'
    },
    {
      id: 'live-tts',
      icon: '\u{1F3A4}', // Microphone emoji
      label: 'Live TTS',
      route: '/live-tts'
    },
    {
      id: 'settings',
      icon: '\u{2699}', // Gear emoji
      label: 'Settings',
      route: '/settings'
    }
    // Settings is the single post-setup hub for downloads and configuration.
    // The guided setup (/setup) runs on first run and can be reopened from
    // Settings → General; it is intentionally not a top-level nav item, so
    // there is one obvious place to manage components.
    // AI Setup is reached from Settings → AI and from first-run onboarding /
    // the cleanup-page overlay — intentionally not a top-level nav item.
  ];

  ngOnInit() {
    this.themeService.initializeTheme();

    /*
     * THE NARRATE OVERLAY STARTS NONE OF THE SHELL'S WORK. Everything below this
     * branch is the main window's: the Crucible presence notices, the completion
     * toasts, the conversion and open-queue listeners, the component-upgrade
     * check. The first-run redirect and the setup overlay and bar are already off
     * here, as in every standalone window (`isStandaloneWindow()`). All this page
     * does is ask main for the book Narrate was pressed on and open the dialog on
     * it, with the same context the press always used: 'document', because the
     * press was made on an exported EPUB or on a step that just made one.
     */
    if (this.isNarrateOverlay) {
      void this.electron.narrateOverlayTarget().then((target: NarrationTarget) => {
        this.narrationDialog.open(target, 'document');
      });
      return;
    }

    // The local Crucible's presence at startup, drawn by THIS APP.
    this.watchEnginePresence();

    // Completion toasts. Every window listens; the focus rule decides which one
    // says it, so a Listen window in front gets the news and the main window
    // behind it stays quiet.
    this.queueToasts.start();

    // The picker was showing a project's archive PDF, which under the artifact
    // model is read-only, and the user pressed "Generate EPUB" on its banner.
    // The working copy of a PDF is what `foundry vlm-convert` writes — always,
    // even for a born-digital one, so there is one path and no converter choice —
    // and that is an hour of GPU, so it belongs in the queue.
    //
    // The hand-off used to be here because the queue was THIS WINDOW'S: a
    // renderer-side scheduler persisting through main, so a second window adding
    // a job would write its own queue file over the one being watched. That
    // hazard is gone — the queue is main's and every window enqueues into the
    // same one — and this listener is now only about SHOWING the user where the
    // run went, which is still worth doing.
    const unsubscribeConversion = this.electron.onShowBookConversion((projectDir: string) => {
      void this.queueBookConversion(projectDir);
    });
    this.destroyRef.onDestroy(unsubscribeConversion);

    // The status chip in the hosted Foundry window describes THIS app's queue,
    // and clicking it means "show me the thing that line is about". Main has
    // already raised this window by the time the event arrives; the route is the
    // rest of the gesture, and it lives here because the shell owns the router
    // and the queue page may not be mounted.
    const unsubscribeOpenQueue = this.electron.onFoundryOpenQueue(() => {
      void this.router.navigate(['/queue']);
    });
    this.destroyRef.onDestroy(unsubscribeOpenQueue);

    // The main process checks at startup whether any INSTALLED component is
    // behind what the catalog names (and whether foundry has published a release
    // newer than the pin). Listening here — in the shell, beside the dock —
    // because the upgrades run through SetupDownloadService and show in the
    // bottom-right download shelf, which outlives every route.
    //
    // Only the main window: a standalone editor/listen/alignment popup has the
    // same shell but must not start a second copy of the same downloads.
    if (!this.isStandaloneWindow()) {
      this.destroyRef.onDestroy(this.setupDownloads.watchForUpgrades());
      // BookForge's own update: how the last one went, then a check (every start).
      // Main window only, for the same reason: one check, one download.
      void this.appUpdates.start();
    }
  }

  /**
   * The narration is in the queue: close the dialog and show the user where it
   * went.
   *
   * The same gesture `queueBookConversion` ends on, for the same reason — rows
   * were added to a list the user is not looking at, and a dialog that simply
   * vanished would be indistinguishable from one that failed silently.
   */
  onNarrationQueued(): void {
    this.narrationDialog.close();
    // Over the book window, main removes this page and the window says it is
    // queued, pointing at its queue shelf; nothing navigates the main window.
    if (this.isNarrateOverlay) {
      void this.electron.narrateOverlayDone({ queued: true });
      return;
    }
    void this.router.navigate(['/queue']);
  }

  /** The dialog was cancelled. Over the book window, main removes this page too. */
  onNarrationCancelled(): void {
    this.narrationDialog.close();
    if (this.isNarrateOverlay) void this.electron.narrateOverlayDone({ queued: false });
  }

  /**
   * Put this project's PDF→EPUB conversion in the queue, then show the queue.
   *
   * `prepare` is asked FIRST and its refusal is shown as a sentence, because the
   * refusals it produces are about settings — no reader configured, no GPU this
   * app can reach — and a user sent to a queue holding a job that will fail in
   * four seconds has been told nothing. That is `BookConversionService`'s own
   * rule ("asked BEFORE the modal opens"), followed here for the same reason.
   *
   * `from: 'archive'` because that is what the banner was over: the file the
   * user handed us. There is deliberately no `skipDeletedPages` — that is the
   * working-PDF path's option, and a PDF has no editable copy any more, so there
   * are no page deletions of its own to skip.
   */
  /**
   * What the main process found about the Crucible on this machine.
   *
   * NO NATIVE DIALOGS (Owen, 2026-09-17: *"no js alerts. ever. we use custom
   * modals for that"*). Main used to call `dialog.showMessageBox` here, which
   * is an OS box with OS buttons; it now reports the finding and this decides
   * how it is said, using the two things the app already has.
   *
   * WHICH ONE, and why they are not the same: `NoticeService` is a line on the
   * toast stack and its doctrine is explicit — a modal is for confirming a
   * destructive act, refusing one the user just asked for, or reporting an
   * error that stopped them. A startup observation is NONE of those, so a state
   * nobody can act on is a LINE. A state where pressing Start is the actual
   * repair is a QUESTION, and a question needs an answer, so that one is the
   * modal.
   */
  private watchEnginePresence(): void {
    const api = (window as any).electron?.enginePresence;
    if (!api?.onNotice) return;
    api.onNotice(async (n: {
      state: string; detail: string; message: string; offerStart: boolean;
    }) => {
      if (!n.offerStart) {
        this.notices.notify(n.message);
        return;
      }
      const start = await this.dialog.confirm({
        title: 'Start Crucible?',
        message: n.message,
        detail: 'Start it to use models on this computer. '
          + 'Other configured servers keep working either way.',
        confirmLabel: 'Start Crucible',
        cancelLabel: 'Not now',
        type: 'question',
      });
      if (!start) return;
      const result = await api.start();
      this.notices.notify(result?.success
        ? 'Crucible is running on this computer.'
        : `Crucible could not start: ${result?.error ?? 'no reason was given.'}`);
    });
  }

  private async queueBookConversion(projectDir: string): Promise<void> {
    const refusal = await this.bookConversion.prepare({
      projectDir,
      from: 'archive',
      sourceLabel: projectDir.split(/[\\/]/).filter(Boolean).pop() ?? projectDir,
    });
    if (refusal !== null) {
      await this.dialog.alert({
        title: 'The pages cannot be read yet',
        message: refusal,
        type: 'warning',
      });
      return;
    }
    await this.bookConversion.sendToQueue(projectDir);
    await this.router.navigate(['/queue']);
  }
}
