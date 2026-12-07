// addControl, the AI's shorthand for a control that drives a module's input, refuses a
// type that is not one of den-kit's controls with a reason the AI can act on, and lands
// nothing; a known type still lands.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { starter } from '../../../src/work/starters.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';

function workspace() {
  const landed: Intent[][] = [];
  const state = { live: starter('bass', catalog) };
  const deps: WorkspaceDeps = {
    catalog,
    images: false,
    read: () => state.live,
    land: intents => {
      state.live = applyIntents(state.live, intents, catalog).doc;
      landed.push(intents);
      return { ok: true };
    },
    compile: async () => ({ ok: true, ms: 1 }),
    render: async () => {
      const s = new Float32Array(4800);
      return { report: analyse([s, s], 48000), renderMs: 1 };
    },
    look: async doc => ({
      issues: checkPlugin(doc, catalog),
      png: new Uint8Array([137, 80, 78, 71]),
      width: doc.panel.width,
      height: doc.panel.height,
      ms: 1,
    }),
  };
  return { ws: new LlmWorkspace(deps), landed, state };
}

describe('addControl with a type that is not a control', () => {
  for (const [what, type] of [
    ['an unknown control', 'ui.dial'],
    ['a widget that is not a control', 'ui.scope'],
    ['a number', 1],
    ['an object', {}],
  ] as const)
    it(`${what}: rejected with the controls to use, nothing lands`, async () => {
      const { ws, landed, state } = workspace();
      const before = JSON.stringify(state.live);
      const r = await ws.call('kit_apply_ops', {
        ops: [{ op: 'addControl', for: { node: 'filter1', port: 'resonance' }, type }],
      });
      expect(r.success).toBe(false);
      expect(r.text).toContain('Edit #1');
      expect(r.text).toContain('was rejected');
      expect(r.text).toContain('use ui.knob or ui.slider');
      expect(r.text).not.toContain('Tool failed');
      expect(landed).toEqual([]);
      expect(JSON.stringify(state.live)).toBe(before);
    });

  it('a known type still lands', async () => {
    const { ws, landed } = workspace();
    const r = await ws.call('kit_apply_ops', {
      ops: [{ op: 'addControl', for: { node: 'filter1', port: 'resonance' }, type: 'ui.slider' }],
    });
    expect(r.success).toBe(true);
    expect(landed).toHaveLength(1);
  });
});
