// Both file drops and sounds already in the work use this layout on the patch.
import type { XY } from '../work/schema.ts';
import type { AssetMeta } from '../work/ui.ts';

/** One Sampler clear of the one above it, on the patch's grid. */
export function samplerNode(
  asset: AssetMeta,
  at: XY,
  index: number,
  inside?: string,
  label = asset.name.replace(/\.[^.]+$/, '') || asset.name,
) {
  return {
    type: 'den.samplePlayer',
    config: { sound: asset.id, loop: false },
    label,
    pos: { x: at.x, y: at.y + index * 144 },
    inside,
  };
}
