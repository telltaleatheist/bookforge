/**
 * tts-number-normalizer-runner.ts — the LIVE model behind the number pass.
 *
 * Kept apart from `tts-number-normalizer.ts` on purpose. That file is the pass:
 * selection, validation, the cache, the record — pure enough that every one of
 * its dispositions is reachable from a test with a scripted answer and no GPU.
 * This file is the one place that dials a model, so the test never loads it and
 * never risks a request going out.
 *
 * ── IT ASKS CRUCIBLE, LIKE EVERY OTHER TEXT ACT (2026-12-05) ─────────────────
 *
 * It used to dial this machine's own Ollama (`localhost:11434`) for a tag named
 * in Settings, or `qwen3.5:9b-q8_0` when none was. That was the last text door
 * in the app that went around Crucible, and it named a model: on a machine with
 * no Ollama, or without that tag, narrating a `.txt` failed. Owen, 2026-12-05:
 * *"nothing should use the 27b by name. it should request the largest available
 * model … if something names it explcitiy, thats a bug"* — and *"we can fix it
 * all"*.
 *
 * So the pass is a `clean` act now, placed and sized the way the cleanup is: the
 * server is the routing record's ({@link decideWhereTextActRuns}), the model is
 * the one that server names for this app's ceiling on the act ({@link modelForAct}),
 * and the model is held by a session sized to the longest request this pass will
 * send, released before the pass returns.
 */
import { CrucibleBusy, CrucibleUnreachable } from '@crucible/client';

import { estimateNumCtxForBudget, extractAnswer } from './ai-bridge.js';
import { asSessionWait, takeCrucibleLease, type CrucibleLease } from './crucible/lease.js';
import { CRUCIBLE_CLIENT_NAME, crucibleClientFor } from './crucible/servers.js';
import { samplingFor } from './crucible/sampling.js';
import { isUpstreamModelId } from './crucible/text-acts.js';
import { decideWhereTextActRuns, modelForAct, processTextVenueHost } from './crucible/text-venue.js';
import { CRUCIBLE_BATCH_QUEUE } from '../shared/crucible/server-queue.js';
import type { NumberNormalizerRunner } from './tts-number-normalizer.js';

/** What the server shows this work as: the narration text pass is a cleanup. */
const ACT = 'clean';

/**
 * Tokens for one answer.
 *
 * The answer is a handful of `{find, replace}` pairs and nothing else — no
 * thinking, because the request turns it off — so this is sized for the JSON
 * alone, with room for a paragraph that is one long list of dates.
 */
const NUMBER_MAX_TOKENS = 2048;

/**
 * Temperature ZERO, and not the cleanup pass's 0.1.
 *
 * "June 12, 1933" has exactly one standard American reading. Sampling here would
 * buy nothing and would mean the same heading could come back read two ways in
 * one book — which is the divergence the heading/contents reconciliation exists
 * to prevent, reintroduced at the source.
 */
const NUMBER_TEMPERATURE = 0;

/**
 * WEATHER ON ONE REQUEST IS RETRIED (the glossary's budget): four tries over
 * ~14 s. Past it the error stands, and the pass's own transport rule decides.
 */
const WEATHER_TRIES = 4;
const WEATHER_BACKOFF_MS = [2_000, 4_000, 8_000];

function isWeather(err: unknown): boolean {
  if (err instanceof CrucibleUnreachable || err instanceof CrucibleBusy) return true;
  const status = (err as { status?: unknown })?.status;
  return typeof status === 'number' && (status === 502 || status === 503 || status === 504);
}

/** Where the pass runs and what answers it. `model` is named only by a probe measuring a candidate. */
export interface CrucibleNormalizerOptions {
  /** A registered server's name; absent takes the routing record's first reachable one. */
  server?: string;
  /** A Crucible model id. Absent asks the server for this app's model for the act. */
  model?: string;
  signal?: AbortSignal;
}

/**
 * THE LIVE RUNNER: the venue and the model decided once, before the first
 * request, because the model id is part of the cache path — a run that decided
 * twice could name the copy after one model and make it with another.
 */
export async function createCrucibleNormalizerRunner(
  options: CrucibleNormalizerOptions = {},
): Promise<NumberNormalizerRunner> {
  const host = processTextVenueHost();
  const { server } = await decideWhereTextActRuns(options.server, host);
  const model = options.model ?? await modelForAct(server, ACT, host);
  const signal = options.signal ?? new AbortController().signal;

  // Sized on `pinContextTo`, then the session opens on the first request at that size.
  let contextTokens: number | null = null;
  let lease: CrucibleLease | null = null;
  let opening: Promise<void> | null = null;

  const hold = (): Promise<void> => {
    if (isUpstreamModelId(model)) return Promise.resolve(); // an upstream has no card to hold
    if (opening === null) {
      opening = (async () => {
        try {
          lease = await takeCrucibleLease({
            server, kind: 'model', id: model, act: ACT, signal,
            ...(contextTokens === null ? {} : { contextTokens }),
            onLog: (line) => console.log(`[TTS-NUMBERS] ${line}`),
          });
        } catch (err) {
          throw asSessionWait(err, server, ACT);
        }
      })();
    }
    return opening;
  };

  return {
    model,
    pinContextTo(systemPrompt: string, longestInput: string): void {
      contextTokens = estimateNumCtxForBudget(systemPrompt, longestInput, NUMBER_MAX_TOKENS, model);
    },
    async generate(input: string, systemPrompt: string): Promise<string> {
      if (contextTokens === null) {
        throw new Error(
          'The number-normalization pass asked the model a question before sizing its context '
          + 'window. This is a bug in the pass, not something you did.',
        );
      }
      await hold();
      const client = await crucibleClientFor(server, CRUCIBLE_CLIENT_NAME, CRUCIBLE_BATCH_QUEUE);
      const sampling = await samplingFor(client, server, model, NUMBER_TEMPERATURE);
      for (let attempt = 1; ; attempt += 1) {
        try {
          const reply = await client.chat({
            model,
            act: ACT,
            ...sampling,
            maxTokens: NUMBER_MAX_TOKENS,
            thinking: false,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: input },
            ],
            signal,
          });
          if (reply.content === null) {
            throw new Error(`${model} on "${server}" answered the number pass with tool calls and no text.`);
          }
          return extractAnswer(reply.content, model);
        } catch (err) {
          if (signal.aborted || !isWeather(err) || attempt >= WEATHER_TRIES) throw err;
          await new Promise((resolve) => setTimeout(resolve, WEATHER_BACKOFF_MS[attempt - 1] ?? 8_000));
        }
      }
    },
    async release(): Promise<void> {
      // `CrucibleLease.release` is idempotent and never throws: the machine is
      // handed back whether or not a request failed.
      if (opening !== null) await opening.catch(() => undefined);
      const held = lease as CrucibleLease | null;
      if (held !== null) await held.release();
      lease = null;
    },
  };
}
