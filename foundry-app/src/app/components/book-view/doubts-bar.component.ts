import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';

import type { BookRow } from '@owen/foundry-core/shared/book';
import { doubtKey, withSuggestion, type Doubt } from '@owen/foundry-core/shared/doubts';

/**
 * The passages the check after a translation was unsure of, one at a time, above
 * the page: it stays put while the page jumps to each. It decides nothing — every
 * button is the person's.
 */
@Component({
  selector: 'app-doubts-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './doubts-bar.component.html',
  styleUrl: './doubts-bar.component.scss',
})
export class DoubtsBarComponent {
  readonly doubts = input.required<readonly Doubt[]>();
  readonly unchecked = input(0);
  readonly rows = input.required<readonly BookRow[]>();
  /** A correction or an answer is on its way: one at a time. */
  readonly busy = input(false);
  readonly show = output<Doubt>();
  readonly use = output<{ doubt: Doubt; text: string }>();
  readonly pass = output<Doubt>();

  protected readonly open = signal(false);
  private readonly wanted = signal(0);
  /** An answered passage leaves the list, so the one after it takes its place. */
  protected readonly at = computed(() => Math.max(0, Math.min(this.wanted(), this.doubts().length - 1)));
  protected readonly current = computed<Doubt | null>(() => this.doubts()[this.at()] ?? null);
  /** The passage with the suggestion in it, or null where a person has to write it. */
  protected readonly suggested = computed<string | null>(() => {
    const doubt = this.current();
    const row = doubt === null ? undefined : this.rows().find((one) => one.id === doubt.id);
    return doubt === null || row === undefined ? null : withSuggestion(doubt, row.text);
  });

  /** Which passage, as words: a reload of the same list is not a reason to move the page. */
  private readonly which = computed(() => {
    const doubt = this.current();
    return this.open() && doubt !== null ? doubtKey(doubt) : null;
  });

  constructor() {
    effect(() => {
      if (this.which() !== null) untracked(() => this.reveal());
    });
  }

  protected step(by: number): void {
    this.wanted.set(this.at() + by);
  }

  protected reveal(): void {
    const doubt = this.current();
    if (doubt !== null) this.show.emit(doubt);
  }

  protected take(): void {
    const doubt = this.current();
    const text = this.suggested();
    if (doubt !== null && text !== null) this.use.emit({ doubt, text });
  }
}
