import { expect, it, vi } from 'vite-plus/test';
import { toolsFor, developerInstructions, KIT_TOOLS } from '../../../src/ai/llm-spec.ts';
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
  expect(developerInstructions('Oscillator', { workspace: false, subAgents: 0 })).not.toContain(
    'Sub-agents\n',
  );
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
