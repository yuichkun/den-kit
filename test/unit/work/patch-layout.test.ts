// A control shown only on the plugin does not occupy a position on the patch.
import { expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { autoLayout, freeSpotNear, placeNewNodes } from '../../../src/work/layout.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

it('leaves the patch layout and free space alone when controls are added to the plugin', () => {
  const origin = { x: 0, y: 0 };
  const { doc } = applyIntents(
    emptyDocument(),
    [
      { op: 'addNode', node: { type: 'kit.value', id: 'frequency', pos: origin } },
      { op: 'addNode', node: { type: 'ui.keyboard', id: 'keys', pos: origin } },
      {
        op: 'addNode',
        node: {
          type: 'ui.knob',
          id: 'knob',
          binding: { node: 'frequency', port: 'value' },
          pos: origin,
        },
      },
    ],
    catalog,
  );
  expect(autoLayout(doc, catalog)).toEqual({ frequency: origin });
  expect(freeSpotNear(doc, catalog, doc.nodes.frequency!, origin)).toEqual(origin);
  expect(placeNewNodes(doc, catalog, ['keys', 'knob', 'frequency'])).toEqual([
    { op: 'move', node: 'frequency', pos: origin },
  ]);
});
