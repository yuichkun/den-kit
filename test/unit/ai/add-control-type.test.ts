// addControl, the AI's shorthand for a control that drives a module's input, refuses a
// type that is not one of den-kit's controls with a reason the AI can act on, and lands
// nothing; a known type still lands.
import { describe, expect, it, vi } from 'vite-plus/test';
import { musicalChanges } from '../../../bridge/pi/music-tools.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyStarter, starter } from '../../../src/work/starters.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';
import { intersects } from '../../../src/screen/edit.ts';
import { moduleBox } from '../../../src/work/layout.ts';

function workspace(verifyEdits = false) {
  const landed: Intent[][] = [];
  const state = { live: verifyEdits ? emptyStarter(catalog) : starter('bass', catalog) };
  const deps: WorkspaceDeps = {
    catalog,
    verifyEdits,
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
  return { ws: new LlmWorkspace(deps), landed, state, deps };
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

it('applies a configured delay and its controls in one editor transaction', async () => {
  const { ws, state, landed } = workspace();
  const batch = {
    ops: [
      {
        op: 'addNode',
        node: {
          id: 'echo',
          type: 'den.delayFx',
          config: { maxDelaySeconds: 3, tone: 'flat', stereoPhaseCycles: 0.25 },
          values: { mix: 0.6, bypass: false },
        },
      },
      { op: 'setValue', node: 'echo', port: 'bypass', value: true },
      { op: 'addControl', id: 'mixknob', for: { node: 'echo', port: 'mix' } },
      { op: 'addControl', id: 'bypass', for: { node: 'echo', port: 'bypass' } },
    ],
  };
  expect(musicalChanges(batch)).toBe(true);
  expect((await ws.call('kit_apply_ops', batch)).success).toBe(true);
  expect(landed).toHaveLength(1);
  expect(state.live.nodes.echo!.config).toEqual({
    maxDelaySeconds: 3,
    tone: 'flat',
    stereoPhaseCycles: 0.25,
  });
  expect(state.live.nodes.mixknob!.values.value).toBe(0.6);
  expect(state.live.nodes.bypass!.values.value).toBe(true);
  expect(Object.values(state.live.edges)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        from: { node: 'mixknob', port: 'out' },
        to: { node: 'echo', port: 'mix' },
      }),
      expect.objectContaining({
        from: { node: 'bypass', port: 'out' },
        to: { node: 'echo', port: 'bypass' },
      }),
    ]),
  );
});

it('reports the original edit index when a control follows an invalid edit', async () => {
  const { ws, state, landed } = workspace();
  const original = state.live;
  const result = await ws.call('kit_apply_ops', {
    ops: [
      { op: 'addControl', for: { node: 'filter1', port: 'resonance' } },
      { op: 'addNode', node: { type: 'den.delayFx', id: 'echo', values: { mix: 2 } } },
      { op: 'addControl', for: { node: 'echo', port: 'mix' } },
    ],
  });
  expect(result.success).toBe(false);
  expect(result.text).toContain('Edit #2');
  expect(landed).toHaveLength(0);
  expect(state.live).toBe(original);
});

it('rejects setBrief without applying the other edits in the batch', async () => {
  const { ws, landed, state } = workspace();
  const before = state.live;
  const batch = {
    ops: [
      { op: 'setTheme', theme: 'paper' },
      { op: 'setBrief', brief: 'Dark panel' },
    ],
  };
  expect(musicalChanges(batch)).toBe(false);
  const result = await ws.call('kit_apply_ops', batch);
  expect(result.success).toBe(false);
  expect(result.text).toContain('Unknown op "setBrief"');
  expect(result.text).not.toMatch(/Valid ops: .*setBrief/);
  expect(landed).toEqual([]);
  expect(state.live).toBe(before);
});

it('wires a stereo effect, controls and a plugin look on the first edit', async () => {
  const { ws, state, landed } = workspace(true);
  const [patch, plugin, delay, blocks] = await Promise.all([
    ws.call('kit_get_patch', {}),
    ws.call('kit_get_plugin', {}),
    ws.call('kit_describe_block', { type: 'den.delayFx' }),
    ws.call('kit_list_blocks', {}),
  ]);
  expect(patch.text).toContain('in1');
  expect(plugin.text).not.toContain('kit_bash');
  expect(delay.text).toContain('feedback');
  expect(blocks.text).toContain('den.delayFx');
  expect(blocks.text).toContain('den.pingPongDelay');
  expect(blocks.text).toContain('den.algorithmicReverb');
  const batch = {
    ops: [
      {
        op: 'addNode',
        node: { id: 'echo', type: 'den.delayFx', values: { feedback: 0.4, mix: 0.35 } },
      },
      ...['left', 'right'].flatMap(port => [
        { op: 'connect', from: { node: 'in1', port }, to: { node: 'echo', port } },
        { op: 'connect', from: { node: 'echo', port }, to: { node: 'out1', port }, replace: true },
      ]),
      { op: 'addControl', for: { node: 'echo', port: 'mix' }, id: 'mixknob', label: 'Mix' },
      {
        op: 'addControl',
        for: { node: 'echo', port: 'feedback' },
        id: 'amount',
        label: 'Feedback',
      },
      { op: 'setPanelSize', width: 720, height: 440 },
      { op: 'setLook', look: { background: [{ kind: 'color', color: '#1b1d22' }] } },
    ],
  };
  expect(musicalChanges(batch)).toBe(true);
  const result = await ws.call('kit_apply_ops', batch);
  expect(result.success, result.text).toBe(true);
  expect(landed).toHaveLength(1);
  expect(state.live.nodes.mixknob!.panel).toBeDefined();
  expect(state.live.nodes.amount!.panel).toBeDefined();
  const mix = state.live.nodes.mixknob!,
    amount = state.live.nodes.amount!;
  const box = (node: typeof mix) => {
    const { width, height } = moduleBox(catalog, node);
    return { ...node.pos, w: width, h: height };
  };
  expect(intersects(box(mix), box(amount))).toBe(false);
  expect(intersects(mix.panel!, amount.panel!)).toBe(false);
  expect(state.live.panel).toMatchObject({ width: 720, height: 440 });
  expect(state.live.ui.look.background?.[0]).toMatchObject({ kind: 'color', color: '#1b1d22' });
  expect(
    Object.values(state.live.edges)
      .filter(e => e.to.node === 'out1')
      .map(e => e.from.node),
  ).toEqual(['echo', 'echo']);
});

it('keeps the requested delay time when a control needs a wider dial', async () => {
  const { ws, state } = workspace(true);
  const result = await ws.call('kit_apply_ops', {
    ops: [
      {
        op: 'addNode',
        node: {
          id: 'echo',
          type: 'den.delayFx',
          config: { maxDelaySeconds: 4 },
          values: { timeLeftSeconds: 3 },
        },
      },
      { op: 'addControl', for: { node: 'echo', port: 'timeLeftSeconds' }, id: 'time' },
    ],
  });
  expect(result.success, result.text).toBe(true);
  expect(state.live.nodes.time!.values.value).toBe(3);
  expect(state.live.nodes.time!.config.max).toBeGreaterThanOrEqual(3);
});

it('lists only background pictures the music runtime accepts', async () => {
  const { ws } = workspace(true);
  const pictures = await ws.call('kit_ui_reference', { topic: 'pictures' });
  const ids = pictures.text.match(/assets\/den-kit\/[^:\s]+/g) ?? [];
  expect(ids).toContain('assets/den-kit/sunset-sky.jpg');
  for (const asset of ids) {
    const look = { background: [{ kind: 'image', asset }] };
    expect(musicalChanges({ ops: [{ op: 'setLook', look }] }), asset).toBe(true);
  }
});

it('applies every music decoration example in the editor as one transaction', async () => {
  const { ws, state, landed } = workspace(true);
  const reference = await ws.call('kit_ui_reference', { topic: 'elements' });
  expect(reference.success).toBe(true);
  const ops = reference.text
    .split('\n')
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line));
  expect(musicalChanges({ ops })).toBe(true);
  const result = await ws.call('kit_apply_ops', { ops });
  expect(result.success, result.text).toBe(true);
  expect(landed).toHaveLength(1);
  expect(state.live.ui.order.at(-1)).toBe('title');
  expect(Object.values(state.live.ui.elements)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'text',
        text: 'ECHO',
        textStyle: { size: 36, color: 'accent' },
      }),
      expect.objectContaining({ kind: 'shape', shape: 'line' }),
      expect.objectContaining({ kind: 'led', bind: '@level' }),
    ]),
  );
});

it('guides a music edit back to the live patch when a cable or module assumption is wrong', async () => {
  const { ws, landed, state } = workspace(true);
  const before = state.live;
  const duplicate = await ws.call('kit_apply_ops', {
    ops: [{ op: 'addNode', node: { id: 'secondout', type: 'kit.out' } }],
  });
  expect(duplicate.success).toBe(false);
  expect(duplicate.text).toContain('reuse the existing module');
  const missing = await ws.call('kit_apply_ops', {
    ops: [{ op: 'disconnect', id: 'oldCable' }],
  });
  expect(missing.success).toBe(false);
  expect(missing.text).toContain('disconnectInput');
  const occupied = await ws.call('kit_apply_ops', {
    ops: [
      { op: 'connect', from: { node: 'in1', port: 'right' }, to: { node: 'out1', port: 'left' } },
    ],
  });
  expect(occupied.success).toBe(false);
  expect(occupied.text).toContain('replace:true');
  expect(landed).toEqual([]);
  expect(state.live).toBe(before);
});

it('suggests supported controls and text styles without applying a rejected batch', async () => {
  const { ws, landed } = workspace(true);
  const delay = { op: 'addNode', node: { id: 'echo', type: 'den.delayFx' } };
  const control = { op: 'addControl', for: { node: 'echo', port: 'mix' } };
  const element = {
    kind: 'text',
    text: 'Echo',
    rect: { x: 20, y: 20, w: 150, h: 30 },
    textStyle: { fontSize: 24 },
  };
  const audio = await ws.call('kit_apply_ops', {
    ops: [delay, { op: 'addControl', for: { node: 'echo', port: 'left' } }],
  });
  expect(audio.success).toBe(false);
  expect(audio.text).toContain('kit_describe_block');
  const occupied = await ws.call('kit_apply_ops', { ops: [delay, control, control] });
  expect(occupied.success).toBe(false);
  expect(occupied.text).toContain('Reuse an existing control');
  expect(occupied.text).not.toContain('replace:true');
  const style = await ws.call('kit_apply_ops', { ops: [{ op: 'addElement', element }] });
  expect(style.success).toBe(false);
  expect(style.text).toContain('"size":24');
  expect(landed).toEqual([]);
});

it('keeps the lead responsible for the latest sound across sections and overlapping renders', async () => {
  const { ws, deps, state } = workspace(true);
  state.live = starter('rhythmic', catalog);
  const section = new LlmWorkspace(deps, ws);
  const setMix = (value: number) =>
    section.call('kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'delay1', port: 'mix', value }],
    });
  expect((await setMix(0.19)).success).toBe(true);
  const render = deps.render;
  let release!: () => void;
  const pause = new Promise<void>(resolve => {
    release = resolve;
  });
  deps.render = async request => {
    await pause;
    return render(request);
  };
  const stale = ws.call('kit_listen', {});
  expect((await setMix(0.42)).success).toBe(true);
  release();
  expect((await stale).success).toBe(true);
  expect((await section.call('kit_finish', {})).success).toBe(true);
  expect((await ws.call('kit_finish', {})).success).toBe(false);
  deps.render = async () => {
    throw Error('Render unavailable.');
  };
  expect((await ws.call('kit_listen', {})).success).toBe(false);
  expect((await ws.call('kit_finish', {})).success).toBe(false);
  deps.render = render;
  expect((await ws.call('kit_listen', {})).success).toBe(true);
  expect((await ws.call('kit_finish', { summary: 'Updated the mix.' })).success).toBe(true);
});

it('keeps a listen pending when the person changes the sound during the render', async () => {
  const { ws, deps, state } = workspace(true);
  state.live = starter('rhythmic', catalog);
  const mix = { op: 'setValue', node: 'delay1', port: 'mix', value: 0.4 } as const;
  expect((await ws.call('kit_apply_ops', { ops: [mix] })).success).toBe(true);
  const render = deps.render;
  let manual: Intent = { ...mix, value: 0.7 };
  deps.render = async request => {
    state.live = applyIntents(state.live, [manual], catalog).doc;
    return render(request);
  };
  await ws.call('kit_listen', {});
  expect(ws.needsListen).toBe(true);
  expect((await ws.call('kit_finish', {})).success).toBe(false);
  manual = { op: 'setName', name: 'My delay' };
  expect((await ws.call('kit_listen', {})).success).toBe(true);
  expect(ws.needsListen).toBe(false);
  expect(state.live.nodes.delay1!.values.mix).toBe(0.7);
});

it('does not accept inspections after the editor reply deadline', async () => {
  const { ws, deps, state } = workspace(true);
  state.live = starter('rhythmic', catalog);
  const result = await ws.call('kit_apply_ops', {
    ops: [
      { op: 'setValue', node: 'delay1', port: 'mix', value: 0.4 },
      { op: 'setLook', look: { tokens: { bg: '#181820' } } },
    ],
  });
  expect(result.success, result.text).toBe(true);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    const pending = ws.call('kit_listen', {});
    clock.mockReturnValue(92_000);
    await pending;
    expect(ws.needsListen).toBe(true);
    expect((await ws.call('kit_listen', {})).success).toBe(true);
    deps.look = async () => {
      clock.mockReturnValue(184_000);
      return { issues: [], png: null, width: 0, height: 0, ms: 92_000 };
    };
    expect((await ws.call('kit_finish', { summary: 'Echo' })).success).toBe(false);
    expect(ws.summary).toBeNull();
    expect((await ws.call('kit_finish', { summary: 'Echo' })).success).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

it('rechecks a visible control after its last wire is removed', async () => {
  const { ws } = workspace(true);
  const to = { node: 'echo', port: 'mix' };
  const result = await ws.call('kit_apply_ops', {
    ops: [
      { op: 'addNode', node: { id: 'echo', type: 'den.delayFx' } },
      { op: 'addControl', for: to, id: 'mixknob', label: 'Mix' },
    ],
  });
  expect(result.success, result.text).toBe(true);
  expect((await ws.call('kit_look', {})).success).toBe(true);
  expect((await ws.call('kit_apply_ops', { ops: [{ op: 'disconnectInput', to }] })).success).toBe(
    true,
  );
  if (ws.needsListen) await ws.call('kit_listen', {});
  const finish = await ws.call('kit_finish', {});
  expect(finish.success).toBe(false);
  expect(finish.text).toContain('drives nothing');
});

it('leaves a sound check valid after panel, title, rejected and unchanged edits', async () => {
  const { ws, state } = workspace(true);
  state.live = starter('rhythmic', catalog);
  const mix = (value: number) =>
    ws.call('kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'delay1', port: 'mix', value }],
    });
  expect((await mix(0.45)).success).toBe(true);
  expect(ws.needsListen).toBe(true);
  expect((await ws.call('kit_listen', {})).success).toBe(true);
  expect((await mix(2)).success).toBe(false);
  expect((await mix(0.45)).success).toBe(true);
  const edits = await ws.call('kit_apply_ops', {
    ops: [
      { op: 'setName', name: 'Delay' },
      { op: 'setLook', look: { tokens: { bg: '#181820' } } },
    ],
  });
  expect(edits.success).toBe(true);
  expect((await ws.call('kit_look', {})).success).toBe(true);
  expect((await ws.call('kit_finish', {})).success).toBe(true);
});

describe('finishing a plugin', () => {
  const finish = { summary: 'Updated the plugin.' };
  const edit = (ws: LlmWorkspace, accent = '#ff8844') =>
    ws.call('kit_apply_ops', { ops: [{ op: 'setLook', look: { tokens: { accent } } }] });
  const clean: WorkspaceDeps['look'] = async () => ({
    issues: [],
    png: null,
    width: 0,
    height: 0,
    ms: 1,
  });

  it('checks the design once even if the model only asked what the person sees', async () => {
    const { ws, deps } = workspace(true);
    const pictures: boolean[] = [];
    deps.images = true;
    deps.look = async (doc, picture) => {
      pictures.push(picture);
      return clean(doc, picture);
    };
    deps.seen = async () => ({ looking: 'patch', text: 'Patch view' });
    expect((await edit(ws)).success).toBe(true);
    expect((await ws.call('kit_look', { as: 'seen', view: 'patch' })).success).toBe(true);
    expect(pictures).toEqual([]);
    const result = await ws.call('kit_finish', finish);
    expect(result.success, result.text).toBe(true);
    expect(ws.summary).toBe(finish.summary);
    expect(pictures).toEqual([false]);
    expect((await edit(ws, '#55ddee')).success).toBe(true);
    expect((await ws.call('kit_look', {})).success).toBe(true);
    expect((await ws.call('kit_finish', finish)).success).toBe(true);
    expect(pictures).toEqual([false, true]);
  });

  it('reports measured issues and failed renders without accepting a summary', async () => {
    const { ws, deps } = workspace(true);
    await edit(ws);
    deps.look = async (doc, picture) => ({
      ...(await clean(doc, picture)),
      issues: [
        { code: 'contrast', severity: 'warn', ids: ['title'], message: 'Title is too faint.' },
      ],
    });
    const result = await ws.call('kit_finish', finish);
    expect(result.success).toBe(false);
    expect(result.text).toContain('Title is too faint.');
    expect(result.text).toContain('kit_look');
    expect(ws.summary).toBeNull();
    deps.look = async () => {
      throw Error('Render unavailable.');
    };
    const failed = await ws.call('kit_finish', finish);
    expect(failed.success).toBe(false);
    expect(failed.text).toContain('without repeating kit_finish');
    expect(ws.summary).toBeNull();
    deps.look = clean;
    await edit(ws, '#ffe066');
    expect((await ws.call('kit_finish', finish)).success).toBe(true);
  });

  it('rejects a stale result when a section edits the design during inspection', async () => {
    const { ws, deps } = workspace(true);
    const section = new LlmWorkspace(deps, ws);
    await edit(section);
    let runs = 0;
    deps.look = async (doc, picture) => {
      runs++;
      if (runs === 1) await edit(section, '#ffaa55');
      return clean(doc, picture);
    };
    expect((await ws.call('kit_finish', finish)).success).toBe(false);
    expect(ws.summary).toBeNull();
    expect((await ws.call('kit_finish', finish)).success).toBe(true);
    expect(runs).toBe(2);
  });

  it('shares a draw between concurrent finishes and checks for new work before accepting', async () => {
    const { ws, deps } = workspace(true);
    await edit(ws);
    let busy = false,
      runs = 0;
    deps.working = () => (busy ? ['Layout'] : []);
    deps.look = async (doc, picture) => {
      runs++;
      await Promise.resolve();
      busy = true;
      return clean(doc, picture);
    };
    const results = await Promise.all([
      ws.call('kit_finish', finish),
      ws.call('kit_finish', finish),
    ]);
    expect(results.map(result => result.success)).toEqual([false, false]);
    expect(ws.summary).toBeNull();
    expect(runs).toBe(1);
    busy = false;
    expect((await ws.call('kit_finish', finish)).success).toBe(true);
  });

  it('keeps the existing reminder outside music-only requests', async () => {
    const { ws, deps } = workspace();
    deps.look = async () => {
      throw Error('Unexpected check');
    };
    await edit(ws);
    expect((await ws.call('kit_finish', finish)).text).toContain('Call kit_look');
    expect((await ws.call('kit_finish', finish)).success).toBe(true);
  });
});
