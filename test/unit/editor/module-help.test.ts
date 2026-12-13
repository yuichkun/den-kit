// Follow the same palette and port definitions as the Sound inspector.
import { expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { inputHelp, moduleHelp, settingHelp } from '../../../src/editor/module-help.ts';
import { patchBlocks } from '../../../src/editor/patch-palette.ts';

it('gives every selectable module a summary and a tip, with hints for real controls', () => {
  const types = new Set(
    [false, true].flatMap(inside => patchBlocks(catalog, inside, true).map(d => d.type)),
  );
  for (const type of types) {
    const def = catalog.get(type === 'kit.int' ? 'kit.value' : type);
    const guide = moduleHelp(def);
    expect(guide.summary, type).toBeTruthy();
    expect(guide.tip, type).toBeTruthy();
    const node = {
      id: 'node1',
      type: def.type,
      config: {},
      pos: { x: 0, y: 0 },
      values: {},
    };
    const inputs = catalog.inputs({ ...node, config: catalog.config(node) });
    for (const id of Object.keys(guide.inputs ?? {}))
      expect(
        inputs.map(p => p.id),
        type,
      ).toContain(id);
    for (const id of Object.keys(guide.settings ?? {}))
      expect(
        def.config.map(c => c.id),
        type,
      ).toContain(id);
    for (const port of inputs) expect(inputHelp(def.type, port), type + '.' + port.id).toBeTruthy();
    for (const setting of def.config)
      expect(settingHelp(def.type, setting), type + '.' + setting.id).toBeTruthy();
  }
});
