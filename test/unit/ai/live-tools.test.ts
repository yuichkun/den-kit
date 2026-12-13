import { it, expect } from 'vite-plus/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost } from '../../../bridge/pi/host.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';
import {
  APPLY_OPS,
  developerInstructions,
  EDITOR_TOOL_MS,
  toolsFor,
  toolDeadlineMs,
} from '../../../src/ai/llm-spec.ts';
import { availableBlocks } from '../../../src/ai/llm-workspace.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { editRefusal } from '../../../bridge/pi/music-tools.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';

it('advertises every public module and allows each type to reach the editor for validation', () => {
  const blocks = availableBlocks(catalog);
  expect(blocks).toHaveLength(59);
  for (const block of blocks) {
    const ops = [{ op: 'addNode', node: { type: block.type } }];
    expect(editRefusal({ ops }), block.type).toBeUndefined();
  }
  expect(EDITOR_TOOL_MS).toBe(90_000);
  expect(toolDeadlineMs('kit_bash', { timeout_s: 600 }, EDITOR_TOOL_MS)).toBe(1_200_000);
});

for (const route of ['plan', 'openai', 'anthropic', 'ollama'] as const)
  it('offers the actual editor tools with and without a project on ' + route, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'den-kit-tools-'));
    const requests: string[] = [];
    const calls: string[] = [];
    const catalog = [
      {
        id: fixtureModel.id,
        name: fixtureModel.name,
        contextWindow: fixtureModel.contextWindow,
        images: true,
      },
    ];
    const host = new RuntimeHost({
      initial: {
        using: route,
        enabled: {
          [route]: { catalog, settings: { model: fixtureModel.id, effort: '', speed: '' } },
        },
      },
      engine: () =>
        new ConversationEngine(dir, () =>
          musicProvider((_model, context) => {
            requests.push(JSON.stringify(context.messages[0]));
            return requests.length % 2 === 1
              ? [
                  {
                    type: 'toolCall',
                    name: 'kit_apply_ops',
                    id: 'screen',
                    arguments: {
                      ops: [
                        { op: 'addNode', node: { type: 'den.algorithmicReverb', id: 'room' } },
                        {
                          op: 'addElement',
                          element: {
                            kind: 'code',
                            part: 'reels',
                            rect: { x: 0, y: 0, w: 120, h: 100 },
                          },
                        },
                      ] as const,
                    },
                  },
                ]
              : [{ type: 'text', text: 'Checked.' }];
          }),
        ),
      enable: async () => null,
      save: () => {},
      secret: async () => undefined,
      usage: async () => {},
    });
    try {
      for (const workspace of [true, false]) {
        const id = route + '-' + String(workspace);
        const status = host.status;
        if (status.state !== 'ok') throw Error('No model');
        const ctx = { ...status.capabilities, workspace };
        const instructions = developerInstructions('den.algorithmicReverb', ctx);
        const event = await new Promise<LlmEvent>(resolve =>
          host.startTurn(
            { id, workspace, instructions, text: 'Make the screen' },
            {
              event: e => {
                if (e.kind === 'done') resolve(e);
              },
              call: (key, tool) => {
                calls.push(tool);
                host.toolResult(id, key, { success: true, text: 'Checked.' });
              },
            },
          ),
        );
        expect(event).toMatchObject({ status: 'completed' });
        const offered = JSON.parse(requests.at(-2)!);
        const kit = offered.toolsAdded.filter((t: { name: string }) => t.name.startsWith('kit_'));
        if (!workspace) expect(JSON.stringify(kit)).not.toMatch(/kit_(read_file|write_file|bash)/);
        expect(kit).toHaveLength(workspace ? 16 : 13);
        expect(kit.map((t: { name: string }) => t.name).sort()).toEqual(
          toolsFor(ctx)
            .map(t => t.name)
            .sort(),
        );
        const ops = kit.find((t: { name: string }) => t.name === 'kit_apply_ops').parameters
          .properties.ops.items.properties;
        expect(ops.op.enum).toHaveLength(42);
        expect(ops.op.enum).toEqual(
          expect.arrayContaining(['setControlType', 'setXYBindings', 'setPatchOnly']),
        );
        expect(ops.op.enum).toEqual(APPLY_OPS);
        expect(ops.op.enum).not.toContain('setBrief');
        expect(ops).not.toHaveProperty('brief');
        expect(
          kit.find((t: { name: string }) => t.name === 'kit_ui_reference').parameters.properties
            .topic.enum,
        ).toHaveLength(9);
        expect(JSON.stringify(offered.sections).includes('three.js')).toBe(workspace);
        expect(JSON.stringify(offered.sections)).not.toContain(
          'Project files and custom code are managed in the editor.',
        );
        expect(calls.splice(0)).toEqual(['kit_apply_ops']);
      }
    } finally {
      await host.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
