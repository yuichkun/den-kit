// Both ways to add a patch module show the same values and signal monitors.
// Float and Int are two starting settings of the same module.
import type { Catalog, NodeDef } from '../work/catalog.ts';

export function patchBlocks(catalog: Catalog, inside: boolean, searching: boolean): NodeDef[] {
  const blocks: NodeDef[] = [];
  for (const d of catalog.list()) {
    if (d.palette === 'never' || (d.palette === 'inside' && !inside)) continue;
    if (inside && (d.kind === 'widget' || d.singleton)) continue;
    if (d.type === 'ui.keyboard') continue;
    if (!searching && (d.type === 'ui.knob' || d.type === 'ui.slider')) continue;
    if (d.type === 'kit.value') {
      blocks.push(
        { ...d, title: 'Float', summary: 'A number you can drag or type, including fractions.' },
        {
          ...d,
          type: 'kit.int',
          title: 'Int',
          summary: 'A whole number you can drag or type.',
          keywords: ['integer', 'number', 'constant', 'value'],
        },
      );
    } else blocks.push(d);
  }
  return blocks;
}

export function patchCategory(d: Pick<NodeDef, 'type' | 'category'>) {
  if (d.type === 'ui.scope' || d.type === 'ui.meter') return 'monitors';
  if (d.type === 'kit.value' || d.type === 'kit.int' || d.category === 'ui') return 'values';
  return d.category;
}
