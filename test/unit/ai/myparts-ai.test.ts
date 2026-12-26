// My parts and the LLM: kit_list_blocks lists the person's saved parts with
// their inputs, parameters and outputs; placeMyPart brings one in (named, and
// wired in the same call), landing with the ids it tried; placed again, it is
// one more use of the same part, as when the person places it; an unknown one
// is refused with the list; kit_get_patch says where a part came from.
import { describe, expect, it } from 'vite-plus/test';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { KIT_TOOLS, developerInstructions } from '../../../src/ai/llm-spec.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { emptyLibrary, saveToLibrary, type Library } from '../../../src/work/library.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { starter } from '../../../src/work/starters.ts';
import { validate } from '../../../src/work/validate.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';

/** My parts holding "Tone" under the id "tone" (the bass's oscillator and filter, with a description). */
function shelf(): Library {
  const doc = applyIntents(
    starter('bass', catalog),
    [
      { op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' },
      { op: 'updatePart', part: 'tone', doc: 'A saw through a lowpass.' },
    ],
    catalog,
  ).doc;
  return { parts: { tone: { ...saveToLibrary(emptyLibrary(), doc, 'tone').entry, id: 'tone' } } };
}
function workspace(library: Library) {
  const state = { live: starter('pad', catalog), landed: [] as Intent[][] };
  const deps: WorkspaceDeps = {
    catalog,
    images: false,
    read: () => state.live,
    myParts: () => library,
    land: intents => {
      state.live = applyIntents(state.live, intents, catalog).doc;
      state.landed.push(intents);
      return { ok: true };
    },
    compile: async () => ({ ok: true, ms: 1 }),
    render: async () => {
      const s = new Float32Array(4800).map((_, i) => Math.sin(i / 20) * 0.3);
      return { report: analyse([s, s], 48000), renderMs: 1 };
    },
    look: async doc => ({
      issues: checkPlugin(doc, catalog),
      png: null,
      width: doc.panel.width,
      height: doc.panel.height,
      ms: 1,
    }),
  };
  return { ws: new LlmWorkspace(deps), state };
}

describe('My parts and the LLM', () => {
  it('the rules and the tools mention My parts; the block list shows them with their ports', async () => {
    expect(developerInstructions('', { workspace: true, subAgents: 4 })).toMatch(
      /My parts are the person's own saved parts/,
    );
    const apply = KIT_TOOLS.find(t => t.name === 'kit_apply_ops')!;
    expect(apply.description).toContain('"op":"placeMyPart"');
    expect(JSON.stringify(apply.inputSchema)).toContain('placeMyPart');
    const { ws } = workspace(shelf());
    const list = await ws.call('kit_list_blocks', {});
    expect(list.text).toMatch(/My parts \(the person's saved parts/);
    expect(list.text).toMatch(
      /tone — Tone \(v1\): A saw through a lowpass\. Inputs: .*cutoff.*\. Parameters: resonance\. Outputs: out\./,
    );
    // A category list stays about module types.
    expect((await ws.call('kit_list_blocks', { category: 'filter' })).text).not.toMatch(/My parts/);
    // Nothing saved: no section.
    expect((await workspace(emptyLibrary()).ws.call('kit_list_blocks', {})).text).not.toMatch(
      /My parts/,
    );
  });
  it('placeMyPart brings a part in (named and wired in the same call); it lands with the ids it tried and says where it came from', async () => {
    const { ws, state } = workspace(shelf());
    const r = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'placeMyPart', id: 'tone', node: 'lead1' },
        { op: 'addNode', node: { id: 'pitch9', type: 'kit.value', values: { value: 220 } } },
        {
          op: 'connect',
          from: { node: 'pitch9', port: 'out' },
          to: { node: 'lead1', port: 'frequency' },
        },
        {
          op: 'connect',
          from: { node: 'lead1', port: 'out' },
          to: { node: 'out1', port: 'right' },
          replace: true,
        },
      ],
    });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/new ids: lead1, pitch9/);
    const use = state.live.nodes.lead1!;
    expect(use.type).toBe('kit.part');
    expect(state.live.parts[use.part!]!.from).toMatchObject({ id: 'tone', version: 1 });
    expect(validate(state.live, catalog).issues.filter(i => i.severity === 'error')).toEqual([]);
    // What landed is what was tried: the import carried its ids.
    const landed = state.landed[0]!.find(i => i.op === 'importPart') as Extract<
      Intent,
      { op: 'importPart' }
    >;
    expect(landed.ids?.parts).toBeDefined();
    expect(landed.node).toBe('lead1');
    const patch = await ws.call('kit_get_patch', {});
    expect(patch.text).toMatch(/\(from My parts: tone v1\)/);
  });
  it('starts the project when a My part brings code in the same call as putFace', async () => {
    const library = shelf();
    const bundle = library.parts.tone.versions[0].bundle;
    const path = 'src/parts/display.ts';
    bundle.code = { files: { [path]: 'export default 1;' }, dependencies: {} };
    bundle.part.face = {
      width: 100,
      height: 80,
      controls: [],
      elements: [
        {
          id: 'screen',
          kind: 'code',
          part: 'display',
          props: {},
          rect: { x: 0, y: 0, w: 100, h: 80 },
        },
      ],
    };
    const { ws, state } = workspace(library);
    const r = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'placeMyPart', id: 'tone', node: 'lead1' },
        { op: 'putFace', node: 'lead1' },
      ],
    });
    expect(r.success, r.text).toBe(true);
    expect(state.live.files[path]).toEqual({ text: 'export default 1;' });
    expect(state.live.files['package.json']).toBeDefined();
    expect(Object.values(state.live.ui.elements)).toContainEqual(
      expect.objectContaining({ kind: 'code', part: 'display' }),
    );
  });
  it('placed again, a My part is one more use of the part already here (in the same call too); changed here, it comes in anew', async () => {
    const { ws, state } = workspace(shelf());
    const first = await ws.call('kit_apply_ops', { ops: [{ op: 'placeMyPart', id: 'tone' }] });
    expect(first.success).toBe(true);
    // Its own id names the My part only: the part takes it, as when the person places it.
    expect(Object.keys(state.live.parts)).toEqual(['tone']);
    const again = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'placeMyPart', id: 'tone', node: 'lead1' },
        { op: 'placeMyPart', id: 'tone', node: 'lead2' },
      ],
    });
    expect(again.success).toBe(true);
    expect(Object.keys(state.live.parts)).toEqual(['tone']);
    const uses = Object.values(state.live.nodes).filter(n => n.type === 'kit.part');
    expect(uses.map(n => n.part)).toEqual(['tone', 'tone', 'tone']);
    expect(state.live.nodes.lead1!.part).toBe('tone');
    expect(state.live.nodes.lead2!.part).toBe('tone');
    expect(validate(state.live, catalog).issues.filter(i => i.severity === 'error')).toEqual([]);
    // Changed here since, it is no longer that version: placing brings the saved one in beside it.
    const inner = Object.values(state.live.nodes).find(
      n => n.inside === 'tone' && n.type === 'den.oscillator',
    )!;
    const changed = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'setConfig', node: inner.id, key: 'waveform', value: 'sine' },
        { op: 'placeMyPart', id: 'tone', node: 'lead3' },
      ],
    });
    expect(changed.success).toBe(true);
    expect(Object.keys(state.live.parts).sort()).toEqual(['tone', 'tone2']);
    expect(state.live.nodes.lead3!.part).toBe('tone2');
    expect(state.live.parts.tone2!.from).toMatchObject({ id: 'tone', version: 1 });
  });
  it('an unknown My part is refused with the ones there are; nothing lands', async () => {
    const { ws, state } = workspace(shelf());
    const before = state.live;
    const r = await ws.call('kit_apply_ops', { ops: [{ op: 'placeMyPart', id: 'rain' }] });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/There is no "rain" in My parts\. My parts: tone/);
    expect(state.live).toBe(before);
    const none = await workspace(emptyLibrary()).ws.call('kit_apply_ops', {
      ops: [{ op: 'placeMyPart', id: 'tone' }],
    });
    expect(none.text).toMatch(/none yet/);
  });
});
