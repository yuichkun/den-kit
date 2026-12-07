// A codebox's inputs and outputs that cannot be used are refused with what is
// wrong, in the terms of the codebox editor's fields: the name and the rule it
// breaks, two with the same name, or too many.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents, OpError, type Intent } from '../../../src/work/ops.ts';
import type { PortSpec } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const sig = (id: string): PortSpec => ({ id, type: 'signal' });
const withBox = applyIntents(
  starter('bass', catalog),
  [{ op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } }],
  catalog,
).doc;
/** The message a setCode with these ports is refused with (null: taken). */
function refusal(inputs: PortSpec[], outputs: PortSpec[] = [sig('out')]): string | null {
  const intent: Intent = {
    op: 'setCode',
    node: 'box1',
    code: withBox.nodes.box1!.code!,
    ports: { inputs, outputs },
  };
  try {
    applyIntents(withBox, [intent], catalog);
    return null;
  } catch (error) {
    if (!(error instanceof OpError)) throw error;
    expect(error.code).toBe('bad-ports');
    return error.message;
  }
}

describe("a codebox's inputs and outputs", () => {
  it('names one that breaks the rule, and says the rule', () => {
    for (const name of ['音量', 'in 1', 'cut-off', '1in'])
      expect(refusal([sig(name)])).toBe(
        `The input name "${name}" must be letters A–Z and digits, starting with a letter (up to 32).`,
      );
    expect(refusal([sig('in')], [sig('出力')])).toMatch(/^The output name "出力" must be/);
  });

  it('says when two have the same name, or there are too many', () => {
    expect(refusal([sig('in'), sig('in')])).toBe('Two inputs are named "in".');
    expect(
      refusal(
        [sig('in')],
        Array.from({ length: 17 }, (_, i) => sig(`out${i}`)),
      ),
    ).toBe('A codebox has up to 16 outputs.');
  });

  it('takes names of letters and digits', () => {
    expect(refusal([sig('Bunyi'), sig('in2')])).toBeNull();
  });
});
