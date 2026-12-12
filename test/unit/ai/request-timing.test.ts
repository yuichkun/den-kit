import { expect, it } from 'vite-plus/test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiTimingLog } from '../../../bridge/ai-timing.ts';
import { RequestTiming } from '../../../src/ai/request-timing.ts';
import type { ClientMessage } from '../../../bridge/protocol.ts';

it('correlates concurrent tools and records timings without conversation contents', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kit-ai-timing-'));
  try {
    const log = AiTimingLog.open(directory, 'main');
    const id = 'rq-example';
    const content = 'A warm stereo echo';
    log.renderer({
      kind: 'ai-timing',
      id,
      event: 'submit',
      originMs: Date.now(),
      ms: 0,
      view: 'plugin',
    });
    log.received({ t: 'llm.start', id, text: content, instructions: content } as ClientMessage);
    for (const callId of ['left', 'right']) {
      log.sent({
        t: 'tool.call',
        id,
        callId,
        tool: 'kit_get_patch',
        args: { text: content },
        agent: callId,
      });
    }
    for (const callId of ['left', 'right']) {
      log.received({
        t: 'tool.result',
        id,
        callId,
        output: { success: callId === 'left', text: content },
      });
      log.sent({ t: 'llm.event', id, agent: callId, event: { kind: 'delta', text: content } });
    }
    log.renderer({ id, event: 'validation', ms: 8, durationMs: 3 });
    log.renderer({ id, event: 'plugin.check', ms: 15, durationMs: 4, text: content });
    log.renderer({ id, event: 'finish.check', ms: 30, durationMs: 6, text: content });
    log.renderer({ id, event: 'frame.feedback', ms: 4 });
    log.renderer({ id, event: 'frame.control', ms: 10 });
    log.renderer({ id, event: 'complete', ms: 40, status: 'applied' });
    log.renderer({ id, event: 'frame.complete', ms: 41 });
    log.renderer({ id, event: 'summary', ms: 42 });
    await log.close();
    const [name] = await readdir(directory);
    const data = await readFile(join(directory, name!), 'utf8');
    expect(data).not.toContain(content);
    expect(data).not.toContain(id);
    const rows = data
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(rows[0]).toMatchObject({ variant: 'main', unit: 'ms' });
    expect(rows.filter(row => row.event === 'tool.result').map(row => row.call)).toEqual([1, 2]);
    expect(rows.filter(row => row.event === 'runtime.afterTool').map(row => row.afterCall)).toEqual(
      [1, 2],
    );
    expect(rows.at(-1)).toMatchObject({
      event: 'summary',
      request: 1,
      totalMs: 40,
      ms: 42,
      firstFeedbackMs: 4,
      completionFrameMs: 41,
      toolCalls: 2,
      toolFailures: 1,
      unfinishedTools: 0,
      firstControlMs: 10,
      firstNodeMs: null,
      phaseMs: { validation: 3, 'plugin.check': 4, 'finish.check': 6 },
    });
    expect(rows.at(-1).toolOccupiedMs).toBeLessThanOrEqual(rows.at(-1).toolMs.kit_get_patch);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('preserves a delayed model observation on its original submission clock', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kit-model-timing-'));
  try {
    const log = AiTimingLog.open(directory, 'recording');
    const origin = Date.now() - 100;
    log.renderer({ id: 'one', event: 'submit', ms: 0, originMs: origin, view: 'patch' });
    const write = log.modelObserver('one')!;
    log.renderer({ id: 'one', event: 'summary', ms: 80 });
    log.renderer({ id: 'two', event: 'submit', ms: 0, originMs: origin + 90, view: 'plugin' });
    write({
      event: 'model.send',
      boundary: 'fetch',
      round: 1,
      at: origin + 10,
      model: 'studio',
      effort: 'medium',
    });
    write({
      event: 'model.toolReady',
      boundary: 'tool-instruction',
      round: 1,
      at: origin + 49,
      tool: 'mcp__studio__kit_get_patch',
      instruction: 1,
    });
    await log.close();
    const [name] = await readdir(directory);
    const data = await readFile(join(directory, name!), 'utf8');
    const rows = data
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(rows.slice(-2)).toMatchObject([
      {
        request: 1,
        round: 1,
        event: 'model.send',
        ms: 10,
        modelKey: 'da0daaba4b156961',
        effort: 'medium',
      },
      {
        request: 1,
        round: 1,
        event: 'model.toolReady',
        ms: 49,
        tool: 'kit_get_patch',
        instruction: 1,
      },
    ]);
    expect(data).not.toContain('studio');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('pairs editor refusals with the correct call and retains only fixed diagnostic fields', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kit-edit-timing-'));
  const log = AiTimingLog.open(directory, 'recording');
  try {
    const id = 'fixture-request';
    const timing = new RequestTiming(id, performance.now(), mark => log.renderer(mark), 'patch');
    const batches = {
      'fixture-a': [{ op: 'addControl' }, { op: 'addElement', element: { text: 'fixture-title' } }],
      'fixture-b': [{ op: 'connect' }],
      'fixture-c': [{ op: 'fixture-unlisted' }],
      'fixture-d': [{ op: 'setName' }],
      'fixture-e': [{ op: 'setName' }],
    };
    for (const [callId, ops] of Object.entries(batches))
      log.sent({ t: 'tool.call', id, callId, tool: 'kit_apply_ops', args: { ops } });
    timing.editObserver('fixture-b')('validation', 'cycle');
    timing.editObserver('fixture-a')('apply', 'bad-rect', 1);
    timing.editObserver('fixture-c')('expand', 'fixture-unknown', 0);
    timing.editObserver('fixture-d')('apply', 'bad-id', 4);
    for (const callId of ['fixture-b', 'fixture-a', 'fixture-c', 'fixture-d', 'fixture-e'])
      log.received({
        t: 'tool.result',
        id,
        callId,
        output: { success: callId === 'fixture-e', text: 'fixture-message' },
      });
    await log.close();
    const data = await readFile(join(directory, (await readdir(directory))[0]), 'utf8');
    expect(data).not.toContain('fixture-');
    const rows = data
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(rows[0].schema).toBe(5);
    expect(rows.filter(row => row.event === 'tool.call').map(row => row.opCount)).toEqual([
      2, 1, 1, 1, 1,
    ]);
    expect(
      rows.filter(row => row.event === 'tool.result').map(row => [row.call, row.refusal]),
    ).toEqual([
      [2, { count: 1, stage: 'validation', code: 'cycle' }],
      [1, { count: 2, stage: 'apply', code: 'bad-rect', index: 2, op: 'addElement' }],
      [3, { count: 1, stage: 'expand', code: 'other', index: 1, op: 'other' }],
      [4, { count: 1, stage: 'apply', code: 'bad-id' }],
      [5, undefined],
    ]);
  } finally {
    await log.close();
    await rm(directory, { recursive: true, force: true });
  }
});
