/**
 * BookForge's update button in the title bar's top right, beside the queue
 * chip. It is always there (Owen, 2026-12-07: "maybe the update button should
 * be there permanently, and if theres no update, it can say check for
 * updates"): "Check for updates" checks now, and once a newer BookForge is
 * found it becomes "Update <version>" and pulses.
 *
 * It pulses the way the MW3 launcher's UPDATE button does (Owen, 2026-12-07:
 * "it should pulse a color. orange maybe ... the pulsing happens on the mw3
 * launcher as well"). The launcher's `update_pulse` is a 2 s cosine between
 * #b07414 and #ffb84d on the background and border, and it stops on hover.
 * ease-in-out over half a cycle is that cosine closely enough to see no
 * difference.
 *
 * Pressing it asks first (the release notes, and what the update will stop if
 * the queue is running), then downloads with its percentage in the button, then
 * closes BookForge, which the helper reopens on the new version.
 */
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { AppUpdateService } from '../../core/services/app-update.service';
import { NoticeService } from '../../core/services/notice.service';
import { DialogService } from '../../creamsicle-desktop/services/dialog.service';
import { QueueTrayService } from '../../features/queue/services/queue-tray.service';

@Component({
  selector: 'app-update-chip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (updates.available(); as a) {
      <button
        type="button"
        class="update"
        [class.pulse]="updates.phase() === 'idle'"
        [disabled]="updates.phase() !== 'idle'"
        [attr.aria-label]="'Update BookForge to ' + a.release!.version.text"
        (click)="press()"
      >
        @switch (updates.phase()) {
          @case ('downloading') {
            Downloading{{ updates.percent() !== null ? ' ' + updates.percent() + '%' : '…' }}
          }
          @case ('installing') { Restarting… }
          @default { Update {{ a.release!.version.text }} }
        }
      </button>
    } @else if (updates.supported) {
      <button
        type="button"
        class="update quiet"
        [disabled]="updates.phase() !== 'idle'"
        (click)="checkNow()"
      >
        {{ updates.phase() === 'checking' ? 'Checking…' : 'Check for updates' }}
      </button>
    }
  `,
  styles: [`
    :host {
      display: inline-flex;
      -webkit-app-region: no-drag;
    }

    .update {
      height: 28px;
      padding: 0 12px;
      border: 1px solid #b07414;
      border-radius: 14px;
      background: #b07414;
      color: #14100a;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      -webkit-app-region: no-drag;
      font-variant-numeric: tabular-nums;
    }

    .update.quiet {
      background: transparent;
      border-color: var(--border-default);
      color: var(--text-secondary);
      font-weight: 500;
    }

    .update.quiet:hover:not(:disabled) {
      border-color: #b07414;
      color: var(--text-primary);
    }

    .update.quiet:disabled {
      background: transparent;
      border-color: var(--border-default);
      color: var(--text-secondary);
    }

    .update.pulse {
      animation: app-update-pulse 2s ease-in-out infinite;
    }

    .update.pulse:hover {
      animation: none;
      background: #ffb84d;
      border-color: #ffb84d;
    }

    .update:disabled {
      cursor: default;
      background: var(--bg-input);
      border-color: #b07414;
      color: var(--text-primary);
    }

    @keyframes app-update-pulse {
      0%, 100% { background: #b07414; border-color: #b07414; }
      50% { background: #ffb84d; border-color: #ffb84d; }
    }

    @media (prefers-reduced-motion: reduce) {
      .update.pulse { animation: none; background: #ffb84d; border-color: #ffb84d; }
    }
  `],
})
export class AppUpdateChipComponent {
  readonly updates = inject(AppUpdateService);
  private readonly dialog = inject(DialogService);
  private readonly notices = inject(NoticeService);
  private readonly queue = inject(QueueTrayService);

  private readonly busy = computed(() => {
    const c = this.queue.chip();
    return c.state === 'running' ? `${c.verb} ${c.title}`.trim() : null;
  });

  /** "Check for updates": a newer release turns this into the Update button; otherwise a notice says why not. */
  async checkNow(): Promise<void> {
    const said = await this.updates.checkNow();
    if (!this.updates.available()) this.notices.notify(said);
  }

  async press(): Promise<void> {
    const a = this.updates.available();
    if (!a?.release) return;
    const version = a.release.version.text;
    if (!a.canInstall) {
      await this.dialog.alert({
        title: `BookForge ${version} is available`,
        message: a.cannotInstallReason ?? 'This copy cannot update itself.',
        detail: a.release.pageUrl ? `The release page: ${a.release.pageUrl}` : undefined,
        type: 'info',
      });
      return;
    }
    const busy = this.busy();
    const notes = a.release.notes.trim();
    const go = await this.dialog.confirm({
      title: `Update BookForge to ${version}?`,
      message: notes ? (notes.length > 800 ? `${notes.slice(0, 800)}…` : notes) : `You have ${a.current}.`,
      detail: (busy ? `The queue is running (${busy}); updating closes BookForge and stops it. ` : '')
        + 'BookForge downloads the update, closes, installs it and opens again.',
      confirmLabel: 'Update now',
      cancelLabel: 'Not now',
      type: busy ? 'warning' : 'question',
    });
    if (!go) return;
    const error = await this.updates.downloadAndInstall();
    if (error) {
      this.updates.reset();
      await this.dialog.alert({ title: 'The update did not start', message: error, type: 'error' });
    }
  }
}
