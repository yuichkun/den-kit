import { expect, it } from 'vite-plus/test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiTimingLog } from '../../../bridge/ai-timing.ts';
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
      phaseMs: { validation: 3 },
    });
    expect(rows.at(-1).toolOccupiedMs).toBeLessThanOrEqual(rows.at(-1).toolMs.kit_get_patch);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
