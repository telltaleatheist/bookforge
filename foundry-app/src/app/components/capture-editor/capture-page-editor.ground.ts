/**
 * capture-page-editor.ground — drawing a photograph moved and sized so that its book lies under the guides.
 */
import type { FractionPoint } from '@owen/foundry-core/browser/geometry';
import type { CaptureLie } from '@owen/foundry-core/shared/types';

/** Where the book lies in this photograph, and where the guides expect it. */
export interface Ground { lie: CaptureLie; from: CaptureLie }

/** The photograph about its own middle: a move as a share of its size, and a scale. */
export interface View { x: number; y: number; scale: number }

export function viewOf(ground: Ground | null): View | null {
  if (ground === null) return null;
  const { lie, from } = ground, scale = from.size / lie.size;
  return { x: from.x - scale * lie.x - 0.5 + 0.5 * scale, y: from.y - scale * lie.y - 0.5 + 0.5 * scale, scale };
}

/** A point on the stage as a point on the photograph drawn there. */
export function unview(at: FractionPoint, view: View | null): FractionPoint {
  if (view === null) return at;
  return [(at[0] - 0.5 - view.x) / view.scale + 0.5, (at[1] - 0.5 - view.y) / view.scale + 0.5];
}
