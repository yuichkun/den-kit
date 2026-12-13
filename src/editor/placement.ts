// Where a module added to the patch lands, so that it never sits exactly on another
// module (it would hide it). Every add and paste in the patch asks here; the spot is
// part of the addNode operation, so undo takes it back like any other add.
import { isPluginOnly, type PatchDocument } from '../work/schema.ts';

export type Point = { x: number; y: number };

/** How far a paste lands from what was copied, and how far each further try steps. */
export const PASTE_STEP: Point = { x: 40, y: 40 };
/** How far a module added from the palette or the search steps while its spot is taken. */
export const ADD_STEP: Point = { x: 24, y: 24 };

const key = (p: Point) => `${p.x},${p.y}`;

/**
 * The offset (`step` × k, k counted from `first`) that moves all `points` together to
 * where no module of the same part (`inside`) is, so the layout of what is added stays
 * as it was.
 */
export function clearOffset(
  doc: PatchDocument,
  inside: string | undefined,
  points: Point[],
  step: Point,
  first = 0,
): Point {
  const taken = new Set(
    Object.values(doc.nodes)
      .filter(n => !isPluginOnly(n) && n.inside === inside)
      .map(n => key(n.pos)),
  );
  // There are finitely many modules, so some offset is free.
  for (let k = first; ; k++) {
    const offset = { x: step.x * k, y: step.y * k };
    if (!points.some(p => taken.has(key({ x: p.x + offset.x, y: p.y + offset.y })))) return offset;
  }
}

/** The first spot from `at`, stepping by `step`, where no module of the same part is. */
export function clearSpot(
  doc: PatchDocument,
  inside: string | undefined,
  at: Point,
  step: Point = ADD_STEP,
): Point {
  const d = clearOffset(doc, inside, [at], step);
  return { x: at.x + d.x, y: at.y + d.y };
}
