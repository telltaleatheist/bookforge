/**
 * Which voices a narration run can be rendered in — asked of the Crucible servers.
 *
 * Since BF-16 BookForge keeps no voice catalog (Owen, 2026-12-11: *"crucible … just report the
 * voices that are available and bookforge … just list those voices"*). The one list is the servers'
 * grouped answer (`electron/crucible/voice-picker.ts`), asked every time the narration dialog opens.
 * `provideIn: 'root'` because it describes the machines, not a book.
 */
import { Injectable, computed, inject, signal } from '@angular/core';
import { ComponentService } from '../../../core/services/component.service';
import type { VoicePickerDto } from '@shared/tts/voice-picker-dto';

/** One choosable option: what travels in a run's config, and what a person reads. */
export interface NarrationVoice {
  readonly value: string;
  readonly label: string;
}

@Injectable({ providedIn: 'root' })
export class NarrationVoicesService {
  private readonly components = inject(ComponentService);

  /**
   * WHICH MACHINES CAN SPEAK WHICH VOICE — the servers' own answer, grouped.
   *
   * `null` until asked, and `null` is a real state rather than "empty": it means nobody has asked
   * the servers yet, which is different from asking and being told nothing.
   */
  private readonly picker = signal<VoicePickerDto | null>(null);
  readonly voicePicker = computed(() => this.picker());

  /** Why the servers could not be asked at all, or null. Drawn by the modal, never hidden. */
  private readonly pickerError = signal<string | null>(null);
  readonly voicePickerError = computed(() => this.pickerError());

  /**
   * Re-asked on every open, never cached: the answer changes when a server is switched on, when a
   * voice is pulled and when a machine wakes up.
   */
  async loadVoicePicker(): Promise<void> {
    const api = (window as any).electron?.higgsModels;
    if (!api?.picker) {
      this.pickerError.set('This build has no voice-picker door, so no Crucible server can be asked for its voices.');
      return;
    }
    const res = await api.picker();
    if (!res?.success) {
      /*
       * LOUD, AND THE LIST STAYS NULL. There is no catalog to substitute: the modal says the machines
       * could not be asked, in the error's own words.
       */
      console.error('[NARRATION-VOICES] Could not ask the servers which voices they serve:', res?.error);
      this.pickerError.set(`Could not ask the Crucible servers for their voices: ${res?.error ?? 'no answer'}`);
      this.picker.set(null);
      return;
    }
    this.pickerError.set(null);
    this.picker.set(res.data as VoicePickerDto);
  }

  /** The installed RVC enhancement models, as the enhancement picker lists them. */
  readonly rvcVoices = computed<readonly NarrationVoice[]>(() =>
    this.components.components()
      .filter((c) => c.component.kind === 'rvc-model' && c.state === 'installed')
      .map((c) => ({ value: c.component.id, label: c.component.name })),
  );

  /** What an RVC voice id is called, or the id when the model is not installed. */
  rvcVoiceLabel(voiceId: string): string {
    return this.rvcVoices().find((v) => v.value === voiceId)?.label || voiceId;
  }
}
