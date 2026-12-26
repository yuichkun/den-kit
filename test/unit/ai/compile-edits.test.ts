// Calls from one reply arrive together. Let the first compile finish only after
// the other calls have reached the editor.
import { expect, it, vi } from 'vite-plus/test';
import { LlmController } from '../../../src/ai/llm.ts';
import { AiRequests } from '../../../src/ai/requests.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';
import type { Intent } from '../../../src/work/ops.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';
import { testSession } from '../../helpers/test-session.ts';

const ports = {
  inputs: [{ id: 'in', type: 'signal' }],
  outputs: [{ id: 'out', type: 'signal' }],
} as const;
const code = (method: string) =>
  `import { defineSubgraph, type Node } from '@unworklet/core';
export default defineSubgraph(() => ({ tick(i: { in: Node<'f32'> }) { return { out: i.in.${method}() }; } }));`;
const boxes = ['first', 'middle', 'last'];

function setup() {
  const session = testSession();
  session.loadStarter('bass');
  const ops: Intent[] = boxes.map(id => ({ op: 'addNode', node: { id, type: 'kit.codebox' } }));
  const path = ['gain1', ...boxes, 'out1'];
  for (const [i, node] of path.slice(1).entries())
    ops.push({
      op: 'connect',
      from: { node: path[i]!, port: 'out' },
      to: { node, port: node === 'out1' ? 'left' : 'in' },
      replace: true,
    });
  expect(session.commit(ops).ok).toBe(true);
  const bridge = new FakeLlmTransport();
  const compiled: string[] = [];
  const llm = new LlmController(session, new AiRequests(session), bridge, {
    createCompileWorker: () => ({
      onmessage: null,
      onerror: null,
      terminate() {},
      postMessage({ id, hash, codeboxes }) {
        compiled.push(hash);
        queueMicrotask(() => {
          const bad = codeboxes.find(b => b.code.includes('.missing('));
          if (bad) {
            const message = 'Unknown method';
            const issues = [
              { severity: 'error' as const, code: 'ts2339', message, node: bad.node, line: 2 },
            ];
            this.onmessage?.({ data: { id, error: { message, issues } } });
          } else this.onmessage?.({ data: { id, result: { hash, compileMs: 1 } as Artifact } });
        });
      },
    }),
  });
  session.llm = llm;
  const { id } = llm.run('Shape the sound');
  const write = (node: string, method: string) =>
    bridge.call(id, node, 'kit_write_codebox', { node, code: code(method), ...ports });
  const written = () => boxes.map(node => session.doc.value.nodes[node]!.code);
  return { session, bridge, llm, id, compiled, write, written };
}

it.each(['abs', 'missing'])('checks every edit, including a middle call to %s', async method => {
  const { session, bridge, id, compiled, write, written } = setup();
  const before = written();
  const [first, middle, voices, last] = await Promise.all([
    write('first', 'sin'),
    write('middle', method),
    bridge.call(id, 'voices', 'kit_apply_ops', {
      ops: [{ op: 'setConfig', node: 'voice1', key: 'heldCapacity', value: 16 }],
    }),
    write('last', 'tanh'),
  ]);
  expect(compiled).toHaveLength(4);
  for (const out of [first, voices, last]) expect(out.success, out.text).toBe(true);
  expect(middle.success).toBe(method !== 'missing');
  if (!middle.success) expect(middle.text).toContain('ts2339 @middle:2: Unknown method');
  expect(written()).toEqual([code('sin'), middle.success ? code(method) : before[1], code('tanh')]);
  expect(session.doc.value.nodes.voice1!.config.heldCapacity).toBe(16);
  bridge.done(id);
  session.undo();
  expect(written()).toEqual(before);
});

it('keeps a hand edit even if a later call reads it while the AI write waits', async () => {
  const { session, bridge, id, write } = setup();
  const first = write('first', 'sin');
  const second = write('middle', 'tanh');
  expect(session.commit([{ op: 'setCode', node: 'middle', code: code('abs') }]).ok).toBe(true);
  const read = await bridge.call(id, 'read', 'kit_get_patch', { node: 'middle' });
  expect(read.text).toContain('i.in.abs()');
  expect((await first).success).toBe(true);
  expect(await second).toMatchObject({
    success: false,
    text: expect.stringContaining('Read it again'),
  });
  expect(session.doc.value.nodes.middle!.code).toBe(code('abs'));
  bridge.done(id);
});

it.each(['stop', 'switch', 'dispose'])('drops queued checks on %s', async reason => {
  const { session, bridge, llm, id, compiled, write } = setup();
  const answers = boxes.map(node => write(node, 'sin'));
  if (reason === 'switch') session.loadStarter('pad');
  else if (reason === 'stop') llm.stop();
  else llm.dispose();
  const before = session.doc.value;
  expect((await Promise.all(answers)).every(a => !a.success)).toBe(true);
  expect(compiled).toHaveLength(1);
  expect(session.doc.value).toBe(before);
  bridge.done(id, 'interrupted');
});

it('does not apply a check or start a waiting one past the original deadline', async () => {
  const { bridge, id, compiled, written } = setup();
  const before = written();
  const deadline = Date.now() + 10000;
  for (const node of boxes)
    bridge.emit({
      t: 'tool.call',
      id,
      callId: node,
      tool: 'kit_write_codebox',
      args: { node, code: code('sin'), ...ports },
      deadline,
    });
  const now = vi.spyOn(Date, 'now').mockReturnValue(deadline);
  try {
    await expect.poll(() => bridge.results.length).toBe(boxes.length);
    expect(bridge.results.every(r => !r.output.success)).toBe(true);
    expect(written()).toEqual(before);
    expect(compiled).toHaveLength(1);
  } finally {
    now.mockRestore();
    bridge.done(id);
  }
});
