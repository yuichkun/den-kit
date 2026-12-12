import { expect, it, vi } from 'vite-plus/test';
import {
  toolsFor,
  developerInstructions,
  KIT_TOOLS,
  MUSIC_UI_TOPICS,
} from '../../../src/ai/llm-spec.ts';
import { editFeedback, editRefusal, musicTools } from '../../../bridge/pi/music-tools.ts';
import { expandOps, uiReference } from '../../../src/ai/plugin-tools.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { EditorTurns } from '../../../bridge/turns.ts';
import { RuntimeHost, emptyRoutes } from '../../../bridge/pi/host.ts';
import type { ServerMessage } from '../../../bridge/protocol.ts';
it('preserves all sixteen declarations and selects their schemas and instructions by host capability', () => {
  const all = toolsFor({ workspace: true, subAgents: 4 });
  expect(all).toHaveLength(16);
  for (const spec of KIT_TOOLS)
    expect(all.find(tool => tool.name === spec.name)?.inputSchema).toBe(spec.inputSchema);
  const local = toolsFor({ workspace: false, subAgents: 0 }).map(tool => tool.name);
  expect(local).toHaveLength(12);
  expect(local).toContain('kit_get_patch');
  const groups = ['kit_bash', 'kit_read_file', 'kit_write_file', 'kit_claim_scope'];
  for (const name of groups) expect(local).not.toContain(name);
  const instructions = developerInstructions('Oscillator', { workspace: false, subAgents: 0 });
  expect(instructions).not.toContain('Sub-agents\n');
  expect(instructions).not.toMatch(/kit_bash|kit_read_file|kit_write_file/);
});

it('round-trips all sixteen tool envelopes between a mock runtime and an inert editor', async () => {
  const names = toolsFor({ workspace: true, subAgents: 4 }).map(spec => spec.name);
  const host = new RuntimeHost({
    initial: emptyRoutes(),
    engine: () => {
      throw Error('This fixture uses only envelopes.');
    },
    enable: async () => null,
    save: () => {},
    secret: async () => undefined,
    usage: async () => {},
  });
  const output = { success: true, text: 'A recorded note.' };
  const results = vi.spyOn(host, 'toolResult').mockImplementation(() => {});
  const starts = vi.spyOn(host, 'startTurn').mockImplementation((_request, sink) => {
    for (const name of names) sink.call(name, name, {});
  });
  const messages: ServerMessage[] = [];
  const editor = new EditorTurns(host, null, message => messages.push(message));
  try {
    await editor.handle({
      t: 'llm.start',
      id: 'score',
      text: 'Check the score.',
      instructions: 'Record the names.',
      workspace: true,
    });
    expect(messages.map(m => m.t === 'tool.call' && m.tool)).toEqual(names);
    for (const message of messages) {
      if (message.t !== 'tool.call') throw Error('Expected a tool envelope');
      await editor.handle({ t: 'tool.result', id: message.id, callId: message.callId, output });
    }
    const internal = starts.mock.calls[0]![0].id;
    expect(internal).not.toBe('score');
    expect(results.mock.calls).toEqual(names.map(name => [internal, name, output]));
    starts.mock.calls[0]![1].event({ kind: 'done', status: 'completed', ms: 0 });
    await editor.handle({ t: 'llm.steer', id: 'note', target: 'score', text: 'Keep the bass.' });
    expect(messages.at(-1)).toMatchObject({
      t: 'llm.event',
      id: 'note',
      event: { kind: 'done', status: 'failed', error: { code: 'not-steerable' } },
    });
  } finally {
    editor.close();
    await host.stop();
  }
});

it('keeps model guidance and tool declarations aligned with music edits', () => {
  const ctx = { workspace: true, subAgents: 4 };
  const full = JSON.stringify(toolsFor(ctx));
  const tools = musicTools(ctx.subAgents);
  const prompt = developerInstructions('den.delayFx', { ...ctx, musicEditsOnly: true });
  const guide = [
    prompt,
    JSON.stringify(tools),
    ...MUSIC_UI_TOPICS.map(topic => uiReference(topic, undefined, undefined, true)),
  ].join('\\n');
  expect(prompt).toContain('independent reads in one response');
  expect(prompt).toContain('kit_look and kit_listen together');
  expect(guide).not.toMatch(
    /wearLook|setStyle|putFace|placeMyPart|kit_bash|kit_write_codebox|kit_import_asset/,
  );
  for (const text of [guide, full, developerInstructions('All', ctx)])
    expect(text).not.toMatch(
      /setBrief|(?:design|plugin) brief|"brief":|underlay|laid under the editor/i,
    );
  expect(full).toContain('kit_view_picture');
  expect(tools.find(tool => tool.name === 'kit_apply_ops')?.inputSchema).toMatchObject({
    properties: {
      ops: {
        items: {
          properties: {
            op: { enum: expect.arrayContaining(['addNode', 'connect', 'addControl', 'setLook']) },
          },
        },
      },
    },
  });
  expect(tools.find(tool => tool.name === 'kit_ui_reference')?.inputSchema).toMatchObject({
    properties: { topic: { enum: MUSIC_UI_TOPICS } },
  });
  expect(JSON.stringify(toolsFor(ctx))).toBe(full);
  expect(developerInstructions('All', ctx)).toContain('wearLook');
});

it('gives the model the same decoration rules before edits and in the plugin reference', () => {
  const apply = musicTools(0).find(tool => tool.name === 'kit_apply_ops')!;
  const reference = uiReference('elements', undefined, undefined, true);
  expect(apply.description).toContain(reference.split('\n')[0]);
  expect(apply.description).toContain('textStyle.color');
  expect(apply.description).toContain('shape "line"');
  expect(apply.description).toContain('Omit fill, color, stroke and style directly on element');
  for (const guide of [apply.description, reference]) {
    expect(guide).toContain('1-32 ASCII letters and digits starting with a lowercase letter');
    expect(guide).toContain('Omit element.id');
    expect(guide).toContain('nonempty ids array');
    expect(guide).toContain('"front", "back", "forward" or "backward"');
    expect(guide).toContain('{"op":"arrange","ids":["title"],"to":"front"}');
  }
  expect(uiReference(undefined, undefined, undefined, true)).not.toContain('a shape behind');
  expect(uiReference('elements')).toContain('style.stroke');
});

it('shows a control that wires its own input and a text style the editor accepts', () => {
  const guide = musicTools(0).find(t => t.name === 'kit_apply_ops')!.description;
  const control = { op: 'addControl', for: { node: 'echo', port: 'mix' }, label: 'Mix' };
  const textStyle = { size: 24, weight: 600, color: 'fg', align: 'center' };
  expect(guide).toContain(JSON.stringify(control));
  expect(guide).toContain('free non-audio input');
  expect(guide).toContain('Omit type');
  expect(guide).toContain('Reuse an existing control');
  expect(guide).toContain('Never put replace on addControl');
  expect(guide).toContain(JSON.stringify(textStyle));
  const rect = { x: 24, y: 12, w: 180, h: 36 };
  const ops = [
    { op: 'addNode', node: { id: 'echo', type: 'den.delayFx' } },
    control,
    { op: 'addElement', element: { id: 'title', kind: 'text', text: 'Echo', rect, textStyle } },
  ];
  expect(editRefusal({ ops })).toBeUndefined();
  const doc = emptyDocument('Example', 'example');
  const { intents } = expandOps(doc, catalog, ops);
  const after = applyIntents(doc, intents, catalog).doc;
  expect(Object.values(after.edges)).toMatchObject([{ to: control.for }]);
  expect(after.ui.elements.title).toMatchObject({ textStyle });
});

it('identifies the first rejected edit and gives the model a correction without quoting values', () => {
  const valid = { op: 'setName', name: 'Example title' };
  for (const [element, problem] of [
    [{ kind: 'shape', fill: 'orange' }, 'element.fill'],
    [{ kind: 'text', color: 'orange' }, 'element.color'],
    [{ kind: 'shape', style: { fill: 'orange' } }, 'element.style'],
    [{ kind: 'divider' }, 'element.kind'],
    [{ kind: 'shape', tint: 'orange' }, 'unsupported field'],
  ] as const) {
    const ops = [valid, { op: 'addElement', element }, valid];
    const message = editFeedback(editRefusal({ ops })!);
    expect(message).toContain('No changes applied');
    expect(message).toContain('Edit #2 of 3');
    expect(message).toContain(problem);
    expect(message).toContain('textStyle.color');
    expect(message).toContain('resend the complete batch');
    expect(message).not.toMatch(/orange|Example title|tint/);
  }
  const edit = { op: 'updateElement', id: 'title', set: { color: 'orange' } };
  expect(editFeedback(editRefusal({ ops: [edit] })!)).toContain('updateElement.set.color');
  const empty = editFeedback(editRefusal({ ops: [] })!);
  expect(empty).toContain('at least one operation');
  expect(empty).not.toContain('Edit #');
});

it('distinguishes an input control from a part parameter and explains how to wire existing outputs', () => {
  const apply = musicTools(4).find(t => t.name === 'kit_apply_ops')!;
  const prompt = developerInstructions('den.delayFx', {
    workspace: false,
    subAgents: 4,
    musicEditsOnly: true,
  });
  expect(prompt).not.toContain('addControl, with labels and ranges');
  expect(prompt).toContain('reuse the existing Audio In and Out');
  expect(apply.description).toContain('disconnectInput');
  expect(apply.description).toContain('replace:true');
  expect(apply.description).toContain('"to":{"node":"out1","port":"left"},"replace":true');
  expect(apply.description).toContain('Omit range');
  expect(apply.inputSchema).toMatchObject({
    properties: {
      ops: {
        items: { properties: { range: { description: expect.stringContaining('addParam') } } },
      },
    },
  });
  const target = { node: 'echo', port: 'mix' };
  const range = { min: 0, max: 1 };
  const control = { op: 'addControl', for: target, label: 'Blend' };
  expect(editRefusal({ ops: [control] })).toBeUndefined();
  expect(
    editRefusal({ ops: [{ op: 'addParam', part: 'echoUnit', ...target, range }] }),
  ).toBeUndefined();
  const message = editFeedback(editRefusal({ ops: [{ ...control, range }] })!);
  expect(message).toContain('addControl.range is unsupported');
  expect(message).toContain('Omit range');
  expect(message).not.toContain('Blend');
});
