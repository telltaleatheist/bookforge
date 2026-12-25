/**
 * Whether a model may be sent a `temperature` at all.
 *
 * A model Crucible forwards to a vendor may take no sampling settings: the
 * Claude 5 models refuse a chat that carries one, with a 400, and the job ends
 * on its first request (2026-12-24, Sonnet 5.6). Crucible says which in its
 * upstream listing (`facts.sampling`), so it is asked once per model.
 *
 * Anything else than a plain `false` sends the setting as before: a model on
 * the card, one Crucible has no rule for, or a listing that could not be read.
 */
import type { CrucibleClient } from '@crucible/client';
import { isUpstreamModelId } from './text-acts.js';

const refuses = new Map<string, boolean>();

export async function samplingFor(
  client: Pick<CrucibleClient, 'upstreamModels'>,
  server: string,
  model: string,
  temperature: number,
): Promise<{ temperature?: number }> {
  if (!isUpstreamModelId(model)) return { temperature };
  const key = `${server}\n${model}`;
  let refused = refuses.get(key);
  if (refused === undefined) {
    try {
      const { models } = await client.upstreamModels();
      refused = models.find((one) => one.id === model)?.facts?.sampling === false;
      refuses.set(key, refused);
    } catch (err) {
      console.warn(`[CRUCIBLE] could not read what "${model}" on "${server}" takes: ${err instanceof Error ? err.message : String(err)}`);
      refused = false;
    }
  }
  return refused ? {} : { temperature };
}
