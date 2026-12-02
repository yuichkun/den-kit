import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { emptyStarter } from '../../../src/work/starters.ts';
import { validate } from '../../../src/work/validate.ts';

describe('Empty', () => {
  it('is Audio In wired straight to Out, left to left and right to right, and nothing else', () => {
    const doc = emptyStarter(catalog, 'Mine');
    expect(doc.name).toBe('Mine');
    expect(Object.values(doc.nodes).map(n => n.type)).toEqual(['kit.audioIn', 'kit.out']);
    expect(
      Object.values(doc.edges).map(
        e => `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}`,
      ),
    ).toEqual(['in1.left → out1.left', 'in1.right → out1.right']);
    expect(validate(doc, catalog).issues).toEqual([]);
    // Nothing in between: no knob, so no level to set.
    const generated = generate(doc, catalog);
    expect(generated.issues).toEqual([]);
    expect(generated.audioIn).toBe(true);
    expect(generated.params).toEqual([]);
  });
});
