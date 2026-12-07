/**
 * BookForge's own update, from the renderer's side (main: electron/update/
 * app-self-update.ts, @owen/app-updater). One instance for the app: the title
 * bar's Update button reads it, and Settings can ask for a check.
 *
 * Main window only: the outcome of the last update is read back once, and a
 * second window starting the same check or download would be a second copy.
 */
import { Injectable, inject, signal } from '@angular/core';

import { NoticeService } from './notice.service';

/** The parts of the library's CheckResult the UI reads. */
export interface AppUpdateCheck {
  current: string;
  release: { tag: string; version: { text: string }; title: string; notes: string; pageUrl: string } | null;
  skipped: { tag: string; reason: string } | null;
  canInstall: boolean;
  cannotInstallReason: string | null;
}

interface UpdateOutcome {
  ok: boolean;
  version: string;
  from: string;
  reason: string;
}

type Answer<T> = { ok: true; value: T } | { ok: false; error: string };

export type AppUpdatePhase = 'idle' | 'checking' | 'downloading' | 'installing';

@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly notices = inject(NoticeService);
  private readonly api = (window as any).electron?.appUpdater as {
    check(): Promise<Answer<AppUpdateCheck>>;
    download(): Promise<Answer<{ tag: string }>>;
    install(): Promise<Answer<true>>;
    outcome(): Promise<Answer<UpdateOutcome | null>>;
    onProgress(cb: (p: { got: number; total: number }) => void): () => void;
  } | undefined;

  /** False in a browser (start:web): there is no installed app to update. */
  readonly supported = !!this.api;
  /** The last check's answer, when it found a newer release. */
  readonly available = signal<AppUpdateCheck | null>(null);
  readonly phase = signal<AppUpdatePhase>('idle');
  /** Download progress, 0-100, or null when the size is unknown. */
  readonly percent = signal<number | null>(null);
  /** The running version, once main has said it. */
  readonly version = signal<string | null>(null);

  constructor() {
    const ask = (window as any).electron?.appVersion as (() => Promise<string>) | undefined;
    void ask?.().then((v) => this.version.set(v));
  }

  private started = false;

  /**
   * At start-up: say how the last update went, then check. Every start checks
   * and nothing checks on a timer (Owen, 2026-12-07: "it should check every
   * time the app starts ... i dont want to hit the server constantly"): one
   * small request to the release list per start.
   */
  async start(): Promise<void> {
    if (!this.api || this.started) return;
    this.started = true;
    const outcome = await this.api.outcome();
    if (outcome.ok && outcome.value) {
      const o = outcome.value;
      this.notices.notify(o.ok
        ? `BookForge was updated to ${o.version}.`
        : `The update to ${o.version} did not finish. ${o.reason} BookForge ${o.from} is still installed.`);
    }
    this.phase.set('checking');
    try {
      const r = await this.api.check();
      if (r.ok) this.take(r.value);
      // A start-up check that could not reach the catalog says nothing: the title bar's
      // button still offers "Check for updates", and the next start tries again.
    } finally {
      this.phase.set('idle');
    }
  }

  /** A check a person asked for. Answers in words for the caller to show. */
  async checkNow(): Promise<string> {
    if (!this.api) return 'Updates are only available in the installed app.';
    this.phase.set('checking');
    try {
      const r = await this.api.check();
      if (!r.ok) return `Could not check for updates: ${r.error}`;
      this.take(r.value);
      if (r.value.release) return `BookForge ${r.value.release.version.text} is available.`;
      const skipped = r.value.skipped ? ` (${r.value.skipped.tag} is out, but ${r.value.skipped.reason}.)` : '';
      return `BookForge ${r.value.current} is the newest version.${skipped}`;
    } finally {
      this.phase.set('idle');
    }
  }

  private take(check: AppUpdateCheck): void {
    this.available.set(check.release ? check : null);
  }

  /**
   * Download, then install: the app closes, updates and opens again. Answers
   * an error in words when it stops before closing; on success the app quits.
   */
  async downloadAndInstall(): Promise<string | null> {
    if (!this.api) return 'Updates are only available in the installed app.';
    this.phase.set('downloading');
    this.percent.set(0);
    const off = this.api.onProgress((p) => this.percent.set(p.total > 0 ? Math.floor((p.got / p.total) * 100) : null));
    try {
      const d = await this.api.download();
      if (!d.ok) return `The update could not be downloaded: ${d.error}`;
      this.phase.set('installing');
      const i = await this.api.install();
      if (!i.ok) return `The update could not be started: ${i.error}`;
      return null;
    } finally {
      off();
      if (this.phase() !== 'installing') this.phase.set('idle');
    }
  }

  /** After a failed install the button goes back to offering the update. */
  reset(): void {
    this.phase.set('idle');
    this.percent.set(null);
  }
}
