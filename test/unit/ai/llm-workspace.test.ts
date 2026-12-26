// The LLM's tools run against the live patch: an edit is tried on a copy, and
// only one that validates and compiles lands (as one step); a failing edit
// lands nothing and says why. What the tools report, and what lands.
import { assetsOf } from '../../../src/work/ui.ts';
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { clone, emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { ASSET_CHUNKS_IN_FLIGHT } from '../../../src/sound/assets.ts';
import { PHRASES, phraseEvents } from '../../../src/sound/phrases.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import {
  CLAIM_TOOL,
  KIT_TOOLS,
  KIT_TOOL_NAMES,
  developerInstructions,
} from '../../../src/ai/llm-spec.ts';
import { TOOL_ACTIVITY } from '../../../src/ai/llm.ts';
import type { RenderRequest } from '../../../src/sound/compile/protocol.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';
import { controlWriter } from '../../../src/editor/play.ts';
import { testSession } from '../../helpers/test-session.ts';

function workspace(extra: Partial<WorkspaceDeps> = {}, doc = starter('bass', catalog)) {
  const renders: Array<Omit<RenderRequest, 'id' | 'kind'>> = [];
  const compiles: string[] = [];
  const landed: Array<{ intents: Intent[]; label: string }> = [];
  const state = { live: doc };
  const deps: WorkspaceDeps = {
    catalog,
    images: false,
    read: () => state.live,
    land: (intents, label) => {
      try {
        state.live = applyIntents(state.live, intents, catalog).doc;
        landed.push({ intents, label });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: (error as Error).message };
      }
    },
    compile: async g => {
      compiles.push(g.hash);
      return { ok: true, ms: 420 };
    },
    render: async r => {
      renders.push(r);
      const s = new Float32Array(48000).map((_, i) => Math.sin(i / 20) * 0.3);
      return { report: analyse([s, s], 48000), renderMs: 10 };
    },
    look: async doc => ({
      issues: checkPlugin(doc, catalog),
      png: new Uint8Array([137, 80, 78, 71]),
      width: doc.panel.width,
      height: doc.panel.height,
      ms: 5,
    }),
    ...extra,
  };
  return { ws: new LlmWorkspace(deps), renders, compiles, landed, state };
}

describe('checking edits while the plugin plays', () => {
  async function playing() {
    const session = testSession();
    session.loadStarter('bass');
    const { ws } = workspace({
      verifyEdits: true,
      images: true,
      read: () => session.doc.value,
      land: intents => {
        const r = session.commit(intents, { author: { kind: 'ai-llm', take: 'edit' } });
        return r.ok ? { ok: true } : { ok: false, message: r.error.message };
      },
    });
    const edit = await ws.call('kit_apply_ops', {
      ops: [
        {
          op: 'addControl',
          id: 'tone',
          label: 'Tone',
          for: { node: 'filter1', port: 'resonance' },
        },
        { op: 'setValue', node: 'gain1', port: 'gain', value: 0.3 },
      ],
    });
    expect(edit.success, edit.text).toBe(true);
    expect(ws.needsListen).toBe(true);
    const write = controlWriter(session);
    const move = (value: number, by?: string) => {
      const before = session.doc.value;
      write('tone', { value }, false, by, by);
      expect(session.doc.value).not.toBe(before);
    };
    return { ws, session, move };
  }

  it('returns both checks for a snapshot while parts keep moving a wired knob', async () => {
    const { ws, move } = await playing();
    move(1, 'canvas');
    const look = ws.call('kit_look', {});
    const listen = ws.call('kit_listen', {});
    move(2, 'canvas');
    move(3, 'code');
    expect(await look).toMatchObject({
      success: true,
      imageDataUrl: expect.stringMatching(/^data:image/),
    });
    expect(await listen).toMatchObject({ success: true, text: expect.stringContaining('dBFS') });
    expect((await ws.call('kit_finish', {})).success).toBe(true);
  });

  it('rejects a listen when the person turns the same knob between two part moves', async () => {
    const { ws, move } = await playing();
    const listen = ws.call('kit_listen', {});
    move(1, 'canvas');
    move(2);
    move(3, 'canvas');
    expect((await listen).success).toBe(false);
    expect(ws.needsListen).toBe(true);
    expect((await ws.call('kit_listen', {})).success).toBe(true);
  });

  it('rejects a listen when wiring changes even if the next move comes from a part', async () => {
    const { ws, session, move } = await playing();
    const listen = ws.call('kit_listen', {});
    const to = { node: 'filter1', port: 'resonance' };
    expect(session.commit([{ op: 'disconnectInput', to }]).ok).toBe(true);
    move(1, 'canvas');
    expect((await listen).success).toBe(false);
    expect((await ws.call('kit_finish', {})).text).toContain('kit_listen');
  });

  it('rejects a label change during the final design check but accepts another move', async () => {
    const { ws, session, move } = await playing();
    expect((await ws.call('kit_listen', {})).success).toBe(true);
    const stale = ws.call('kit_finish', {});
    expect(session.commit([{ op: 'setLabel', node: 'tone', label: 'Filter' }]).ok).toBe(true);
    move(4, 'canvas');
    expect((await stale).success).toBe(false);
    const current = ws.call('kit_finish', {});
    move(5, 'canvas');
    expect((await current).success).toBe(true);
  });
});

const BOX = [
  { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } },
  { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
  {
    op: 'connect',
    from: { node: 'box1', port: 'out' },
    to: { node: 'out1', port: 'left' },
    replace: true,
  },
] satisfies Intent[];

describe('tool specs', () => {
  it('every tool has a JSON schema object and the instructions mention them', () => {
    for (const t of KIT_TOOLS) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.description.length).toBeGreaterThan(20);
    }
    const text = developerInstructions('den.lfo — LFO (modulation): …', {
      workspace: true,
      subAgents: 4,
    });
    for (const name of ['kit_get_patch', 'kit_apply_ops', 'kit_listen', 'kit_finish'])
      expect(text).toContain(name);
    expect(text).toMatch(/lands on the live patch at once/);
    // Every tool den-kit runs, the same for every agent: sub-agents claim their scope with one more.
    expect(KIT_TOOL_NAMES.size).toBe(KIT_TOOLS.length + 1);
    expect(CLAIM_TOOL.inputSchema.type).toBe('object');
    expect(KIT_TOOL_NAMES.has('kit_claim_scope')).toBe(true);
    for (const gone of ['kit_delegate', 'kit_wait', 'kit_tell', 'kit_stop_member'])
      expect(KIT_TOOL_NAMES.has(gone)).toBe(false);
    expect(text).toMatch(/kit_claim_scope/);
  });

  it('an unknown tool is answered with every tool den-kit runs', async () => {
    const r = await workspace().ws.call('kit_nope', {});
    expect(r.success).toBe(false);
    for (const name of KIT_TOOL_NAMES) expect(r.text).toContain(name);
  });

  it('the panel has a working label for every tool', () => {
    for (const name of KIT_TOOL_NAMES) expect(TOOL_ACTIVITY[name], name).toBeTruthy();
  });
});

describe('LlmWorkspace', () => {
  it('kit_get_patch describes the live patch: modules, cables and problems', async () => {
    const { ws, state } = workspace();
    const r = await ws.call('kit_get_patch', {});
    expect(r.success).toBe(true);
    expect(r.text).toContain('"id": "filter1"');
    expect(r.text).toContain('osc1.out -> filter1.input');
    // What the user changed is what the model reads next.
    state.live = applyIntents(
      state.live,
      [{ op: 'setLabel', node: 'filter1', label: 'Tone' }],
      catalog,
    ).doc;
    expect((await ws.call('kit_get_patch', {})).text).toContain('"label": "Tone"');
  });

  it('kit_get_patch reports the immediate stop of a Sampler saved before Release was added', async () => {
    const { doc } = applyIntents(
      emptyDocument('t', 't'),
      [{ op: 'addNode', node: { id: 'smp1', type: 'den.samplePlayer' } }],
      catalog,
    );
    delete doc.nodes.smp1!.config.releaseMs;
    const { ws } = workspace({}, doc);
    for (const args of [{}, { node: 'smp1' }]) {
      const result = await ws.call('kit_get_patch', args);
      expect(result.success).toBe(true);
      expect(result.text).toContain('"releaseMs": 0');
    }
    expect(doc.nodes.smp1!.config).not.toHaveProperty('releaseMs');
  });

  it.each([
    ['kit_get_patch', {}],
    ['kit_get_patch', { from: 1 }],
    ['kit_get_plugin', {}],
    ['kit_get_plugin', { from: 1 }],
    ['kit_get_plugin', { canvas: 'canvas1' }],
  ] as const)('%s %j keeps quoted and multiline titles within their fields', async (tool, args) => {
    const read = async (title: string) => {
      const { doc } = applyIntents(
        starter('bass', catalog),
        [
          { op: 'setName', name: title },
          { op: 'makePart', ids: ['osc1', 'filter1'], id: 'tone', name: title },
          { op: 'updatePart', part: 'tone', doc: title, labels: { resonance: title } },
          { op: 'addNode', node: { id: 'note1', type: 'kit.comment', text: title } },
          {
            op: 'addNode',
            node: {
              id: 'knob1',
              type: 'ui.knob',
              label: title,
              panel: { x: 0, y: 0, w: 80, h: 80 },
            },
          },
          {
            op: 'addElement',
            element: {
              id: 'canvas1',
              kind: 'canvas',
              name: title,
              rect: { x: 720, y: 0, w: 80, h: 80 },
              code: 'export default function draw() {\n}',
            },
          },
        ],
        catalog,
      );
      const result = await workspace({}, doc).ws.call(tool, args);
      expect(result.success, result.text).toBe(true);
      return result.text;
    };
    const plain = await read('Moonrise');
    expect(plain).toContain('"Moonrise"');
    const title = 'Mira "Moon"\nEllis';
    expect(await read(title)).toBe(plain.replaceAll('"Moonrise"', JSON.stringify(title)));
  });

  it('lists and describes module types; unknown types get suggestions', async () => {
    const { ws } = workspace();
    expect((await ws.call('kit_list_blocks', { category: 'modulation' })).text).toContain(
      'den.lfo',
    );
    const lfo = await ws.call('kit_describe_block', { type: 'den.lfo' });
    expect(lfo.text).toContain('"rate"');
    const bad = await ws.call('kit_describe_block', { type: 'den.lfoo' });
    expect(bad.success).toBe(false);
    expect((await ws.call('kit_list_blocks', { category: 'nope' })).success).toBe(false);
  });

  it('kit_apply_ops is checked on a copy, compiled, then lands on the live patch at once as one step', async () => {
    const { ws, compiles, landed, state } = workspace();
    const r = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'addNode', node: { type: 'den.lfo', values: { rate: 4 } } },
        {
          op: 'connect',
          from: { node: 'lfo1', port: 'out' },
          to: { node: 'cut1', port: 'octaves' },
          replace: true,
        },
        { op: 'setValue', node: 'filter1', port: 'resonance', value: 3 },
      ],
    });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/Applied 3 edits \(new ids: lfo1\); it is live now\. Compiled OK/);
    expect(compiles).toHaveLength(1);
    expect(landed).toHaveLength(1);
    expect(ws.landed).toBe(1);
    // The new module lands with the id it was checked with, placed next to what it feeds (not at 0,0).
    const added = landed[0]!.intents.find(
      (i): i is Extract<Intent, { op: 'addNode' }> => i.op === 'addNode',
    )!;
    expect(added.node.id).toBe('lfo1');
    expect(state.live.nodes.lfo1).toBeDefined();
    expect(state.live.nodes.lfo1!.pos).not.toEqual({ x: 0, y: 0 });
    expect(state.live.nodes.filter1!.values.resonance).toBe(3);
    expect(ws.steps.join(' ')).toMatch(/\+ lfo1.*✓/);
  });

  it('a rejected edit lands nothing and says which one and why', async () => {
    const { ws, landed, state } = workspace();
    const before = JSON.stringify(state.live);
    const r = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'setValue', node: 'filter1', port: 'resonance', value: 3 },
        {
          op: 'connect',
          from: { node: 'nope', port: 'out' },
          to: { node: 'filter1', port: 'input' },
        },
      ],
    });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/Edit #2/);
    expect((await ws.call('kit_apply_ops', { ops: 'x' })).success).toBe(false);
    expect(JSON.stringify(state.live)).toBe(before);
    expect(landed).toEqual([]);
    expect(ws.landed).toBe(0);
  });

  it('an op that does not exist is refused with the ops kit_apply_ops takes, shorthands included', async () => {
    const { ws, landed } = workspace();
    const r = await ws.call('kit_apply_ops', { ops: [{ op: 'noSuchOp' }] });
    expect(r.success).toBe(false);
    const schema = KIT_TOOLS.find(t => t.name === 'kit_apply_ops')!.inputSchema as {
      properties: { ops: { items: { properties: { op: { enum: string[] } } } } };
    };
    const ops = schema.properties.ops.items.properties.op.enum;
    expect(r.text).toContain(`Unknown op "noSuchOp". Valid ops: ${ops.join(', ')}.\n`);
    for (const op of ['addControl', 'putFace', 'makeScreenPart', 'placeMyPart', 'wearLook'])
      expect(ops).toContain(op);
    // Only the tool's public operations are offered.
    expect(r.text).not.toMatch(/setCode|setUnderlay|removeAsset|setProjectFiles|importPart/);
    expect(landed).toEqual([]);
  });

  it('an edit that does not compile lands nothing; the problems (with codebox lines) go back', async () => {
    let fail = false;
    const { ws, state } = workspace({
      compile: async () =>
        fail
          ? {
              ok: false,
              message: 'Fix the codebox errors.',
              issues: [
                {
                  severity: 'error',
                  code: 'ts',
                  message: "Property 'tanhh' does not exist",
                  node: 'box1',
                  line: 2,
                },
              ],
            }
          : { ok: true, ms: 1 },
    });
    expect((await ws.call('kit_apply_ops', { ops: BOX })).success).toBe(true);
    fail = true;
    const code =
      "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i: { in: Node<'f32'> }) { return { out: i.in.tanhh() }; } }));";
    const r = await ws.call('kit_write_codebox', {
      node: 'box1',
      code,
      inputs: [{ id: 'in', type: 'signal' }],
      outputs: [{ id: 'out', type: 'signal' }],
    });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/would not compile.*@box1:2.*Nothing was applied/s);
    expect(state.live.nodes.box1!.code ?? '').not.toContain('tanhh');
    expect(ws.steps.at(-1)).toMatch(/not applied$/);
  });

  it('a codebox reading an asset the work lacks lands, and the warning goes back and stays in the patch', async () => {
    const { ws, state } = workspace();
    expect((await ws.call('kit_apply_ops', { ops: BOX })).success).toBe(true);
    const code = [
      "import { defineSubgraph, type Node } from '@unworklet/core';",
      "import { audio } from '@den-kit/assets';",
      'export default defineSubgraph(() => {',
      "  const kick = audio('assets/kick.wav');",
      "  return { tick: (i: { in: Node<'f32'> }) => ({ out: kick.read(0, 0) }) };",
      '});',
    ].join('\n');
    const r = await ws.call('kit_write_codebox', {
      node: 'box1',
      code,
      inputs: [{ id: 'in', type: 'signal' }],
      outputs: [{ id: 'out', type: 'signal' }],
    });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(
      /it is live now\..*Warnings it adds:\nwarning missing-asset @box1:4: box1 reads "assets\/kick\.wav", which is not in the work/s,
    );
    expect(state.live.nodes.box1!.code).toBe(code);
    expect((await ws.call('kit_get_patch', {})).text).toMatch(/missing-asset @box1:4/);
    // An edit that adds no warning says none, even while the patch still has one.
    const next = await ws.call('kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }],
    });
    expect(next.success).toBe(true);
    expect(next.text).not.toMatch(/Warnings/);
  });

  it('a new validation error blocks the edit; problems the patch already had do not', async () => {
    const { ws, state } = workspace();
    // An edit that creates an error (a voice signal straight into the global output) is refused.
    const bad = await ws.call('kit_apply_ops', {
      ops: [
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'out1', port: 'right' } },
      ],
    });
    expect(bad.success).toBe(false);
    expect(bad.text).toMatch(/would not validate/);
    // A patch that is already broken (an unknown module) still takes unrelated edits.
    const broken: PatchDocument = clone(state.live);
    broken.nodes.ghost1 = {
      id: 'ghost1',
      type: 'den.gone',
      pos: { x: 0, y: 0 },
      config: {},
      values: {},
    };
    state.live = broken;
    const ok = await ws.call('kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }],
    });
    expect(ok.success).toBe(true);
    expect(ok.text).toMatch(/still has problems from before/);
    expect(state.live.nodes.filter1!.values.resonance).toBe(2);
  });

  it('when the live patch changed so the edit no longer fits, nothing lands and it is told to read again', async () => {
    const { ws } = workspace({
      land: () => ({ ok: false, message: 'Node "cut1" does not exist.' }),
    });
    const r = await ws.call('kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'cut1', port: 'hz', value: 500 }],
    });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/Not applied: Node "cut1" does not exist\..*kit_get_patch/);
    expect(ws.landed).toBe(0);
  });

  it('kit_write_codebox renames a port given was, as the editor does, and names the cables a removed port drops', async () => {
    const { ws, state, landed } = workspace();
    expect((await ws.call('kit_apply_ops', { ops: BOX })).success).toBe(true);
    const code = (input: string) =>
      `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i: { ${input}: Node<'f32'> }) { return { out: i.${input} }; } }));`;
    const renamed = await ws.call('kit_write_codebox', {
      node: 'box1',
      code: code('src'),
      inputs: [{ id: 'src', type: 'signal', was: 'in' }],
      outputs: [{ id: 'out', type: 'signal' }],
    });
    expect(renamed.success).toBe(true);
    expect(renamed.text).not.toMatch(/Disconnected/);
    expect(landed.at(-1)!.intents).toHaveLength(1); // one step: one ⌘Z
    const into = () =>
      Object.values(state.live.edges)
        .filter(e => e.to.node === 'box1')
        .map(e => `${e.from.node}.${e.from.port}->${e.to.port}`);
    expect(into()).toEqual(['gain1.out->src']);

    const replaced = await ws.call('kit_write_codebox', {
      node: 'box1',
      code: code('x'),
      inputs: [{ id: 'x', type: 'signal' }],
      outputs: [{ id: 'out', type: 'signal' }],
    });
    expect(replaced.success).toBe(true);
    expect(replaced.text).toMatch(
      /Disconnected \(their box1 port is gone\): gain1\.out → box1\.src\..*was/,
    );
    expect(into()).toEqual([]);
  });

  it.each([
    ['inputs', 'x', /inputs.*(array|list)/i],
    ['outputs', 'x', /outputs.*(array|list)/i],
    ['code', {}, /code.*(string|text)/i],
    ['inputs', undefined, /inputs.*(array|list)/i],
    ['outputs', undefined, /outputs.*(array|list)/i],
    ['code', undefined, /code.*(string|text)/i],
  ] as const)(
    'refuses a codebox write with %s = %j before compiling',
    async (field, value, reason) => {
      const doc = applyIntents(starter('bass', catalog), BOX, catalog).doc;
      const { ws, state, compiles, landed } = workspace({}, doc);
      const before = clone(doc);
      const box = doc.nodes.box1!;
      const args: Record<string, unknown> = { node: box.id, code: box.code, ...box.ports };
      if (value === undefined) delete args[field];
      else args[field] = value;

      const result = await ws.call('kit_write_codebox', args);
      expect(result.success).toBe(false);
      expect(result.text).toMatch(reason);
      expect(compiles).toEqual([]);
      expect(landed).toEqual([]);
      expect(state.live).toEqual(before);
    },
  );

  it('kit_write_codebox needs an existing codebox', async () => {
    const { ws } = workspace();
    expect(
      (await ws.call('kit_write_codebox', { node: 'box9', code: '', inputs: [], outputs: [] }))
        .text,
    ).toMatch(/Add one first/);
    expect(
      (await ws.call('kit_write_codebox', { node: 'filter1', code: '', inputs: [], outputs: [] }))
        .text,
    ).toMatch(/not a codebox/);
  });

  it('kit_listen renders the live patch with the right phrase (or test input for effects)', async () => {
    const { ws, renders } = workspace();
    const r = await ws.call('kit_listen', { phrase: 'chord', seconds: 3 });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/peak/);
    expect(renders[0]!.seconds).toBe(3);
    expect(renders[0]!.events.length).toBeGreaterThan(0);
    expect(renders[0]!.input).toBeUndefined();
    const fx = workspace({}, starter('chorus', catalog));
    await fx.ws.call('kit_listen', { phrase: 'drums' });
    expect(fx.renders[0]!.input).toBe('drums');
    expect(fx.renders[0]!.events).toEqual([]);
  });

  it.each([
    [{}, 8, 6],
    [{ phrase: 'chord', seconds: 3 }, 3, 1.5],
  ] as const)('kit_listen releases all four chord notes for %j', async (args, seconds, release) => {
    const { ws, renders } = workspace({}, starter('pad', catalog));
    expect((await ws.call('kit_listen', args)).success).toBe(true);
    const render = renders[0]!;
    const offs = [48, 55, 60, 64].map(note => ({
      name: 'midi',
      atSample: release * 48000,
      payload: { type: 'noteOff', note, velocity: 0, channel: 0 },
    }));
    expect(render.seconds).toBe(seconds);
    expect(render.events).toEqual([...phraseEvents(PHRASES.pad, 1), ...offs]);
    expect(render.notes.offSamples).toEqual(offs.map(e => e.atSample));
  });

  it('kit_listen preserves the full bass phrase and releases a late note after its attack', async () => {
    const { ws, renders } = workspace();
    const bass = PHRASES.bass;
    await ws.call('kit_listen', { phrase: 'bass', seconds: (bass.quanta * 128) / 48000 });
    expect(renders[0]!.events).toEqual(phraseEvents(bass));

    await ws.call('kit_listen', { phrase: 'bass', seconds: 1.5 });
    expect(renders[1]!.events).toEqual([
      ...phraseEvents(bass, 513),
      {
        name: 'midi',
        atSample: 512 * 128,
        payload: { type: 'noteOff', note: 36, velocity: 0, channel: 0 },
      },
    ]);
  });

  it('kit_listen loads a long sound as the editor does: its channels chunk for chunk, each pair in one quantum', async () => {
    const rate = 48000;
    const doc = applyIntents(
      emptyDocument('t', 't'),
      [
        {
          op: 'addAsset',
          asset: {
            id: 'assets/long.wav',
            name: 'long.wav',
            mime: 'audio/wav',
            bytes: 4,
            hash: `sha256-${'a'.repeat(64)}`,
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'sampler1',
            type: 'den.samplePlayer',
            config: { sound: 'assets/long.wav' },
            values: { gate: true },
          },
        },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        {
          op: 'connect',
          from: { node: 'sampler1', port: 'out' },
          to: { node: 'out1', port: 'left' },
        },
      ],
      catalog,
    ).doc;
    const { ws, renders } = workspace(
      {
        readAsset: async () => new Uint8Array([1, 2, 3, 4]),
        decodeAudio: async () => ({
          numberOfChannels: 2,
          length: 3 * rate,
          getChannelData: (c: number) => new Float32Array(3 * rate).fill(c ? -0.5 : 0.5),
        }),
      },
      doc,
    );
    expect((await ws.call('kit_listen', { seconds: 1 })).success).toBe(true);
    const messages = renders[0]!.messages as Array<{
      name: string;
      atQuantum: number;
      payload: { offset: number };
    }>;
    expect(messages.slice(0, 2).map(m => [m.name, m.payload.offset, m.atQuantum])).toEqual([
      ['kitAsset0', 0, 0],
      ['kitAsset1', 0, 0],
    ]);
    const quantumOf = (name: string) =>
      new Map(messages.filter(m => m.name === name).map(m => [m.payload.offset, m.atQuantum]));
    expect(quantumOf('kitAsset1')).toEqual(quantumOf('kitAsset0'));
    const perQuantum = new Map<number, number>();
    for (const m of messages) perQuantum.set(m.atQuantum, (perQuantum.get(m.atQuantum) ?? 0) + 1);
    expect(Math.max(...perQuantum.values())).toBeLessThanOrEqual(ASSET_CHUNKS_IN_FLIGHT);
  });

  it('an image is attached only when the model accepts images', async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    const { ws } = workspace({
      images: true,
      render: async () => ({ report: analyse([new Float32Array(100)], 48000), png, renderMs: 1 }),
    });
    expect((await ws.call('kit_listen', {})).imageDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('kit_feedback_draft reads and writes the draft the person sends themselves', async () => {
    let draft = '';
    const opened: string[] = [];
    const { ws, landed } = workspace({
      feedback: {
        read: () => draft,
        write: text => {
          draft = text;
          opened.push(text);
        },
      },
    });
    expect((await ws.call('kit_feedback_draft', {})).text).toBe('The draft is empty.');
    const wrote = await ws.call('kit_feedback_draft', { text: 'The delay clicks.' });
    expect(wrote).toMatchObject({ success: true, text: expect.stringMatching(/sends it/) });
    expect((await ws.call('kit_feedback_draft', {})).text).toBe('The draft:\nThe delay clicks.');
    await ws.call('kit_feedback_draft', { text: 'The delay clicks when I turn Time.' });
    expect(opened).toEqual(['The delay clicks.', 'The delay clicks when I turn Time.']);
    expect(ws.steps).toEqual([
      'read the feedback draft',
      'wrote the feedback draft',
      'read the feedback draft',
      'rewrote the feedback draft',
    ]);
    for (const text of ['', '  ', 3])
      expect((await ws.call('kit_feedback_draft', { text })).success).toBe(false);
    expect(draft).toBe('The delay clicks when I turn Time.');
    // The draft is not the work: nothing lands on the patch.
    expect(landed).toEqual([]);
    const without = workspace();
    const none = await without.ws.call('kit_feedback_draft', { text: 'A wish.' });
    expect(none).toMatchObject({ success: false, text: expect.stringMatching(/no feedback form/) });
    expect(without.ws.steps).toEqual([]);
  });

  it('kit_finish keeps the summary; unknown tools and thrown errors become failures', async () => {
    const { ws } = workspace({
      render: async () => {
        throw new Error('worker died');
      },
    });
    expect(
      (await ws.call('kit_finish', { summary: 'Added an LFO to wobble the filter' })).success,
    ).toBe(true);
    expect(ws.summary).toBe('Added an LFO to wobble the filter');
    expect((await ws.call('kit_rm_rf', {})).success).toBe(false);
    const failed = await ws.call('kit_listen', {});
    expect(failed.success).toBe(false);
    expect(failed.text).toMatch(/worker died/);
  });

  it('screen edits: read the plugin, look things up, build it; only the sound recompiles (the screen never does)', async () => {
    const { ws, compiles, landed, state } = workspace();
    expect((await ws.call('kit_get_plugin', {})).text).toMatch(
      /Problems found by the checks:\n - Check: The plugin is empty/,
    );
    expect((await ws.call('kit_get_patch', {})).text).toMatch(
      /The plugin screen \(640×360\): 0 controls and 0 decorations — kit_get_plugin shows it\./,
    );
    expect((await ws.call('kit_get_plugin', {})).text).toContain('(nothing yet)');
    expect((await ws.call('kit_ui_reference', { topic: 'skins', control: 'knob' })).text).toContain(
      'chicken',
    );
    // A control for an input compiles (it drives the sound); a look and a title do not.
    const control = await ws.call('kit_apply_ops', {
      ops: [{ op: 'addControl', for: { node: 'filter1', port: 'resonance' }, label: 'Res' }],
    });
    expect(control.success).toBe(true);
    expect(control.text).toMatch(/new ids: knob1.*Compiled OK/);
    expect(compiles).toHaveLength(1);
    const look = await ws.call('kit_apply_ops', {
      ops: [
        {
          op: 'setLook',
          look: {
            tokens: { accent: '#39ff14' },
            background: [
              { kind: 'image', asset: 'assets/den-kit/brushed-metal.jpg', fit: 'tile', size: 256 },
            ],
          },
        },
        {
          op: 'addElement',
          element: {
            kind: 'text',
            text: 'ACID',
            rect: { x: 24, y: 16, w: 300, h: 48 },
            textStyle: { font: 'oswald', size: 40, color: 'fg' },
          },
        },
        {
          op: 'setStyle',
          node: 'knob1',
          style: { skin: { name: 'cap', params: { shape: 'chicken' } } },
        },
      ],
    });
    expect(look.success).toBe(true);
    expect(look.text).toMatch(/The sound is unchanged/);
    expect(compiles).toHaveLength(1);
    expect(assetsOf(state.live.files)['assets/den-kit/brushed-metal.jpg']).toBeDefined();
    expect(state.live.ui.elements.text1).toMatchObject({ kind: 'text', text: 'ACID' });
    expect(landed.at(-1)!.label).toMatch(/look: tokens, background, \+ text “ACID”, style knob1/);
    expect((await ws.call('kit_get_plugin', {})).text).toMatch(
      /"id":"knob1","control":"knob","label":"Res".*"skin":"cap \(own: shape \\"chicken\\"\)"/,
    );
  });

  it("a refused screen edit names the model's own edit, even when pictures were added before it", async () => {
    const { ws, landed } = workspace();
    const r = await ws.call('kit_apply_ops', {
      ops: [
        {
          op: 'setLook',
          look: { background: [{ kind: 'image', asset: 'assets/den-kit/wood.jpg', fit: 'cover' }] },
        },
        {
          op: 'addElement',
          element: { kind: 'text', text: 'x', rect: { x: 0, y: 0, w: 0, h: 10 } },
        },
      ],
    });
    expect(r.success).toBe(false);
    expect(r.text).toMatch(/^Edit #2 \(\{"op":"addElement"/);
    expect(r.text).toMatch(/positive width and height/);
    expect(landed).toHaveLength(0);
  });

  it('kit_look reports what to fix (with the picture for image models); after screen edits kit_finish asks once to look first', async () => {
    const { ws } = workspace({ images: true });
    await ws.call('kit_apply_ops', {
      ops: [
        {
          op: 'addControl',
          for: { node: 'filter1', port: 'resonance' },
          label: 'Res',
          panel: { x: 20, y: 20, w: 84, h: 96 },
        },
        {
          op: 'addControl',
          for: { node: 'aenv1', port: 'release' },
          label: 'Release',
          panel: { x: 60, y: 30, w: 84, h: 96 },
        },
      ],
    });
    const nudge = await ws.call('kit_finish', { summary: 'done' });
    expect(nudge.success).toBe(false);
    expect(nudge.text).toMatch(/Call kit_look/);
    const seen = await ws.call('kit_look', {});
    expect(seen.text).toMatch(
      /1 thing to fix \(1 serious\):\n- Problem: knob1 \("Res"\) and knob2 \("Release"\) overlap/,
    );
    expect(seen.imageDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(ws.steps.at(-1)).toBe('looked at the screen (1 to fix)');
    expect((await ws.call('kit_finish', { summary: 'done' })).success).toBe(true);
    // Without image support no picture goes back; the reminder comes only once per request.
    const plain = workspace({ images: false });
    await plain.ws.call('kit_apply_ops', {
      ops: [{ op: 'setLook', look: { tokens: { accent: '#ff0000' } } }],
    });
    expect((await plain.ws.call('kit_finish', { summary: 'x' })).success).toBe(false);
    expect((await plain.ws.call('kit_finish', { summary: 'x' })).success).toBe(true);
    expect((await plain.ws.call('kit_look', {})).imageDataUrl).toBeUndefined();
  });

  it('kit_view_picture: a picture of the patch (or a bundled one) with its main colours; the picture itself only for image models', async () => {
    const seen = {
      png: new Uint8Array([137, 80, 78, 71]),
      width: 1024,
      height: 1024,
      palette: [
        { color: '#5a3a22', share: 0.6 },
        { color: '#8a5a32', share: 0.4 },
      ],
    };
    const { ws, state } = workspace({
      images: true,
      viewPicture: async id =>
        id === 'assets/den-kit/wood.jpg' || id === 'assets/photo.png' ? seen : null,
    });
    const r = await ws.call('kit_view_picture', { id: 'assets/den-kit/wood.jpg' });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(
      /^Picture assets\/den-kit\/wood\.jpg Warm mid-brown wood grain.*: 1024×1024\. Main colours: #5a3a22 \(60%\), #8a5a32 \(40%\)\. The picture is attached\./,
    );
    expect(r.imageDataUrl).toMatch(/^data:image\/png;base64,/);
    const missing = await ws.call('kit_view_picture', { id: 'my-photo' });
    expect(missing.success).toBe(false);
    expect(missing.text).toMatch(/No picture "my-photo"\. This patch has no pictures\./);
    state.live = applyIntents(
      state.live,
      [
        {
          op: 'addAsset',
          asset: {
            id: 'assets/photo.png',
            name: 'photo.png',
            mime: 'image/png',
            bytes: 10,
            hash: `sha256-${'a'.repeat(64)}`,
          },
        },
      ],
      catalog,
    ).doc;
    const photo = await ws.call('kit_view_picture', { id: 'assets/photo.png' });
    expect(photo.success).toBe(true);
    expect(photo.text).toContain('Picture assets/photo.png: 1024×1024. Main colours: #5a3a22');
    expect(photo.imageDataUrl).toMatch(/^data:image\/png;base64,/);
    const plain = workspace({ images: false, viewPicture: async () => seen });
    expect(
      (await plain.ws.call('kit_view_picture', { id: 'assets/den-kit/wood.jpg' })).imageDataUrl,
    ).toBeUndefined();
  });

  it('a file from a URL becomes an asset of the work as one edit of the request, with where it came from', async () => {
    const hash = `sha256-${'a'.repeat(64)}`;
    const { ws, state, landed } = workspace({
      importFile: async (url, name) => {
        if (url.includes('private')) throw new Error('only public addresses can be fetched');
        return {
          asset: {
            id: `assets/${name ?? 'rain.wav'}`,
            name: name ?? 'rain.wav',
            mime: 'audio/wav',
            bytes: 1200,
            hash,
          },
          url: `${url}?final`,
        };
      },
    });
    const r = await ws.call('kit_import_asset', {
      url: 'https://sounds.example/rain.wav',
      license: 'CC0',
      author: 'A. Person',
    });
    expect(r.success).toBe(true);
    expect(landed.at(-1)!.intents).toEqual([
      {
        op: 'addAsset',
        asset: expect.objectContaining({
          id: 'assets/rain.wav',
          source: {
            url: 'https://sounds.example/rain.wav?final',
            author: 'A. Person',
            license: 'CC0',
          },
        }),
      },
    ]);
    expect(assetsOf(state.live.files)['assets/rain.wav']).toMatchObject({
      mime: 'audio/wav',
      hash,
    });
    const refused = await ws.call('kit_import_asset', { url: 'http://private.example/x.wav' });
    expect(refused).toMatchObject({
      success: false,
      text: 'Not imported: only public addresses can be fetched',
    });
    // A host that cannot fetch: the AI is told to ask the person.
    expect(
      (await workspace().ws.call('kit_import_asset', { url: 'https://sounds.example/rain.wav' }))
        .text,
    ).toMatch(/cannot fetch files here/);
    // A file that was not imported still shows on the panel.
    expect(ws.steps.at(-1)).toBe('could not import http://private.example/x.wav');
  });

  it('one edit that adds decorations, controls and a group lands with the same ids it was tried with', async () => {
    const { ws, state } = workspace();
    const r = await ws.call('kit_apply_ops', {
      ops: [
        {
          op: 'addElement',
          element: { kind: 'text', text: 'TITLE', rect: { x: 20, y: 10, w: 200, h: 30 } },
        },
        {
          op: 'addControl',
          for: { node: 'filter1', port: 'resonance' },
          label: 'Res',
          panel: { x: 20, y: 60, w: 84, h: 96 },
        },
        {
          op: 'addElement',
          element: { kind: 'shape', shape: 'rect', rect: { x: 10, y: 50, w: 120, h: 120 } },
        },
        { op: 'group', ids: ['text1', 'shape1'] },
      ],
    });
    expect(r.success).toBe(true);
    expect(r.text).toMatch(/new ids: text1, knob1, shape1, group1/);
    expect(Object.keys(state.live.ui.elements).sort()).toEqual(['shape1', 'text1']);
    expect(state.live.nodes.knob1!.type).toBe('ui.knob');
    expect(state.live.ui.groups.group1).toEqual(['text1', 'shape1']);
  });
});
