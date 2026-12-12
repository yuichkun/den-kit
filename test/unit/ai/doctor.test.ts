// Exercise the same host, engine and model stream as --deep without any network transport.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vite-plus/test';
import { checkAI } from '../../../scripts/doctor-ai.ts';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost } from '../../../bridge/pi/host.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';

async function diagnose(answer: Parameters<typeof musicProvider>[0], images = true) {
  const dir = await mkdtemp(join(tmpdir(), 'den-kit-diagnostics-'));
  const runtime = new RuntimeHost({
    initial: {
      using: 'ollama',
      enabled: {
        ollama: {
          catalog: [{ ...fixtureModel, images }],
          settings: { model: fixtureModel.id, effort: '', speed: '' },
        },
      },
    },
    engine: () => new ConversationEngine(dir, () => musicProvider(answer)),
    enable: async () => null,
    secret: async () => undefined,
    save: () => {},
    usage: async () => {},
  });
  const report = vi.fn<Parameters<typeof checkAI>[1]>();
  try {
    await checkAI(runtime, report, 4000);
    return report.mock.calls;
  } finally {
    await runtime.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

it('verifies a tool answer from each lane, both images, usage and stored history', async () => {
  const contexts: string[] = [];
  const results = await diagnose((_model, context) => {
    const messages = JSON.stringify(context.messages);
    contexts.push(messages);
    const code = messages.match(/Code=([a-f0-9]+)/)?.[1];
    switch (contexts.length) {
      case 1:
      case 3:
        return [{ type: 'toolCall', id: 'read', name: 'kit_get_patch', arguments: {} }];
      case 2:
        return [
          {
            type: 'toolCall',
            id: 'delegate',
            name: 'den_kit_section',
            arguments: { name: 'Bass', task: 'Read the bass and return its code.' },
          },
        ];
      case 4:
        return [{ type: 'text', text: 'Bass=' + code }];
      default:
        return [
          {
            type: 'text',
            text: code + ' ' + messages.match(/Bass=([a-f0-9]+)/)?.[1] + ' red blue',
          },
        ];
    }
  });
  expect(contexts[0].match(/"mimeType":"image\/png"/g)).toHaveLength(1);
  expect(contexts.at(-1)!.match(/"mimeType":"image\/png"/g)).toHaveLength(2);
  expect(results.map(([status, name]) => [name, status])).toEqual([
    ['AI connection', 'PASS'],
    ['AI tools', 'PASS'],
    ['AI delegation', 'PASS'],
    ['AI images', 'PASS'],
    ['AI usage', 'PASS'],
    ['AI history', 'PASS'],
  ]);
});

it('does not mistake a claim for a tool result or record raw model output', async () => {
  const results = await diagnose(
    () => [{ type: 'text', text: 'I delegated and read it. Private reply.' }],
    false,
  );
  const outcomes = Object.fromEntries(results.map(([status, name]) => [name, status]));
  expect(outcomes).toMatchObject({
    'AI connection': 'PASS',
    'AI tools': 'FAIL',
    'AI delegation': 'FAIL',
    'AI images': 'SKIP',
  });
  expect(JSON.stringify(results)).not.toContain('Private reply');
});
