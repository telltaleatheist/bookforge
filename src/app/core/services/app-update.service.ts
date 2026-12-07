/**
 * BookForge's own update, from the renderer's side: @owen/app-updater's
 * UpdaterClient (the whole flow, shared by every app of Owen's), its state as
 * signals for the title bar's button and Settings. Main side:
 * electron/update/app-self-update.ts.
 *
 * Every start checks once and nothing checks on a timer (Owen, 2026-12-07: "it
 * should check every time the app starts ... i dont want to hit the server
 * constantly").
 *
 * Main window only: the outcome of the last update is read back once, and a
 * second window starting the same check or download would be a second copy.
 */
import { Injectable, inject, signal } from '@angular/core';
import { UpdaterClient, type UpdatePhase, type UpdaterState } from '@owen/app-updater/client';
import type { UpdaterApi } from '@owen/app-updater/preload';

import { NoticeService } from './notice.service';

export type AppUpdatePhase = UpdatePhase;
export type AppUpdateCheck = NonNullable<UpdaterState['available']>;

@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly notices = inject(NoticeService);
  private readonly client = new UpdaterClient((window as any).electron?.appUpdater as UpdaterApi | undefined, 'BookForge');

  /** False in a browser (start:web): there is no installed app to update. */
  readonly supported = this.client.state.supported;
  /** The last check's answer, when it found a newer release. */
  readonly available = signal<AppUpdateCheck | null>(null);
  readonly phase = signal<AppUpdatePhase>('idle');
  /** Download progress, 0-100, or null when the size is unknown. */
  readonly percent = signal<number | null>(null);
  /** The running version, once main has said it. */
  readonly version = signal<string | null>(null);

  constructor() {
    this.client.subscribe((s) => {
      this.available.set(s.available);
      this.phase.set(s.phase);
      this.percent.set(s.percent);
    });
    const ask = (window as any).electron?.appVersion as (() => Promise<string>) | undefined;
    void ask?.().then((v) => this.version.set(v));
  }

  /** At start-up: how the last update went (as a notice), then a check. */
  async start(): Promise<void> {
    const notice = await this.client.start();
    if (notice) this.notices.notify(notice);
  }

  /** A check a person asked for. Answers in words for the caller to show. */
  checkNow(): Promise<string> {
    return this.client.checkNow();
  }

  /** The confirm dialog's words: the notes, and that BookForge closes for about a minute. */
  confirmText(): ReturnType<UpdaterClient['confirmText']> {
    return this.client.confirmText();
  }

  /** Download, then install (BookForge closes and reopens). Answers an error in words, or null. */
  downloadAndInstall(): Promise<string | null> {
    return this.client.downloadAndInstall();
  }

  /** After a failed install the button goes back to offering the update. */
  reset(): void {
    this.client.reset();
  }
}
