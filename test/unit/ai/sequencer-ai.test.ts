// What the AI reads of a Step Sequencer and how it changes a pattern: the steps
// read as one line per row, the block's description names them once, and
// setValue on a step lands like any knob.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { describePatch } from '../../../src/ai/describe.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

const beat = () =>
  applyIntents(
    emptyDocument('t', 't'),
    [
      {
        op: 'addNode',
        node: {
          id: 'seq1',
          type: 'kit.stepSequencer',
          config: { rows: 2, steps: 8 },
          values: { a1: true, a5: true, b3: true, bpm: 128 },
        },
      },
    ],
    catalog,
  ).doc;

function workspace() {
  const state = { live: beat() };
  const landed: Intent[][] = [];
  const deps = {
    catalog,
    images: false,
    read: () => state.live,
    land: (intents: Intent[]) => {
      state.live = applyIntents(state.live, intents, catalog).doc;
      landed.push(intents);
      return { ok: true };
    },
    compile: async () => ({ ok: true, ms: 1 }),
  } as unknown as WorkspaceDeps;
  return { ws: new LlmWorkspace(deps), state, landed };
}

describe('a step sequencer, as the AI reads it', () => {
  it('describes the pattern as one line per row, apart from the knobs', () => {
    const text = describePatch(beat(), catalog);
    expect(text).toContain('steps (a1 … b8): a=x---x--- b=--x-----');
    expect(text).toContain('knobs: bpm=128bpm');
    expect(text).not.toContain('a1=true');
  });

  it('describes the block with its steps named once, not as an input each', async () => {
    const { ws } = workspace();
    const block = JSON.parse(
      (await ws.call('kit_describe_block', { type: 'kit.stepSequencer' })).text,
    );
    expect(block.inputs.map((p: { id: string }) => p.id)).toEqual(['bpm', 'swing', 'run', 'reset']);
    expect(block.steps).toContain('a1 … d16');
    expect(block.outputs.map((p: { id: string }) => p.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('changes a pattern with setValue, the operation a person makes on the module', async () => {
    const { ws, state } = workspace();
    const r = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'setValue', node: 'seq1', port: 'b7', value: true },
        { op: 'setValue', node: 'seq1', port: 'a5', value: false },
      ],
    });
    expect(r.success).toBe(true);
    expect(describePatch(state.live, catalog)).toContain('a=x------- b=--x---x-');
  });
});
