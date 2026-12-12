// Hold the editor's replies so the order is observable without a provider or a clock.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCall } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vite-plus/test';
import { setTimeout as wait } from 'node:timers/promises';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';

const edit: ToolCall = {
  type: 'toolCall',
  name: 'kit_apply_ops',
  id: 'edit',
  arguments: { ops: [{ op: 'setName', name: 'Echo' }] },
};
const look: ToolCall = { type: 'toolCall', name: 'kit_look', id: 'screen', arguments: {} };
const listen: ToolCall = { type: 'toolCall', name: 'kit_listen', id: 'sound', arguments: {} };
const finish: ToolCall = {
  type: 'toolCall',
  name: 'kit_finish',
  id: 'finish',
  arguments: { summary: 'Created Echo.' },
};

async function runRound(
  tools: ToolCall[],
  check: (
    calls: string[],
    reply: (tool: string, success?: boolean) => void,
    stop: () => Promise<void>,
  ) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'kit-music-order-'));
  let first = true;
  const engine = new ConversationEngine(directory, () =>
    musicProvider(() => {
      if (!first) return [{ type: 'text', text: 'Done.' }];
      first = false;
      return tools;
    }),
  );
  const keys = new Map<string, string>();
  const calls: string[] = [];
  let finishTurn!: (status: string) => void;
  const done = new Promise<string>(resolve => {
    finishTurn = resolve;
  });
  try {
    engine.start(
      { id: 'echo', text: 'Create Echo', instructions: 'Check the result.', workspace: false },
      { route: 'ollama', catalog: [{ ...fixtureModel, images: true }] },
      { model: fixtureModel.id, effort: '', speed: '' },
      {
        event: e => {
          if (e.kind === 'done') finishTurn(e.status);
        },
        call: (key, tool) => {
          keys.set(tool, key);
          calls.push(tool);
        },
      },
    );
    const reply = (tool: string, success = true) =>
      engine.result('echo', keys.get(tool)!, { success, text: success ? 'OK' : 'Edit declined.' });
    await check(calls, reply, () => engine.stop('echo'));
    return { status: await done, calls };
  } finally {
    await engine.close();
    await rm(directory, { recursive: true, force: true });
  }
}

it('waits for the edit, lets both checks run together and finishes after both', async () => {
  const { status } = await runRound([look, edit, finish, listen], async (calls, reply) => {
    await expect.poll(() => calls).toContain('kit_apply_ops');
    expect(calls).toEqual(['kit_apply_ops']);
    reply('kit_apply_ops');
    await expect.poll(() => calls.length).toBe(3);
    expect(calls.slice(1).sort()).toEqual(['kit_listen', 'kit_look']);
    reply('kit_look');
    reply('kit_listen');
    await expect.poll(() => calls.at(-1)).toBe('kit_finish');
    reply('kit_finish');
  });
  expect(status).toBe('completed');
});

it.each([true, false])(
  'waits for the imported picture and its inspection before finishing (readable: %s)',
  async readable => {
    const asset: ToolCall = {
      type: 'toolCall',
      name: 'kit_import_asset',
      id: 'import',
      arguments: { url: 'https://example.org/cover.png', name: 'cover.png' },
    };
    const picture: ToolCall = {
      type: 'toolCall',
      name: 'kit_view_picture',
      id: 'picture',
      arguments: { id: 'assets/cover.png' },
    };
    const result = await runRound([picture, finish, asset], async (calls, reply) => {
      await expect.poll(() => calls).toContain('kit_import_asset');
      expect(calls).toEqual(['kit_import_asset']);
      reply('kit_import_asset');
      await expect.poll(() => calls).toContain('kit_view_picture');
      expect(calls).toEqual(['kit_import_asset', 'kit_view_picture']);
      reply('kit_view_picture', readable);
      if (readable) {
        await expect.poll(() => calls.at(-1)).toBe('kit_finish');
        reply('kit_finish');
      }
    });
    expect(result.status).toBe('completed');
    expect(result.calls.includes('kit_finish')).toBe(readable);
  },
);

it('skips dependent checks and completion when the edit was declined', async () => {
  const result = await runRound([edit, listen, look, finish], async (calls, reply) => {
    await expect.poll(() => calls).toContain('kit_apply_ops');
    expect(calls).toEqual(['kit_apply_ops']);
    reply('kit_apply_ops', false);
  });
  expect(result).toEqual({ status: 'completed', calls: ['kit_apply_ops'] });
});

it('leaves finish to the next response if a check fails', async () => {
  const result = await runRound([listen, finish, look], async (calls, reply) => {
    await expect.poll(() => calls.length).toBe(2);
    expect(calls.slice().sort()).toEqual(['kit_listen', 'kit_look']);
    reply('kit_look', false);
    reply('kit_listen');
  });
  expect(result.status).toBe('completed');
  expect(result.calls).not.toContain('kit_finish');
});

it('drops waiting checks when a turn is stopped during an edit', async () => {
  const { status } = await runRound([edit, listen, look], async (calls, _reply, stop) => {
    await expect.poll(() => calls).toContain('kit_apply_ops');
    await stop();
    expect(calls).toEqual(['kit_apply_ops']);
  });
  expect(status).toBe('interrupted');
});

it.each([30_100, 89_999, 90_001])(
  'checks an editor reply at %i ms against the live deadline',
  async elapsed => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      // Poll with a real timer only for the asynchronous provider and SQLite startup.
      const result = await runRound([edit, look], async (calls, reply) => {
        for (let i = 0; i < 200 && !calls.length; i++) await wait(5);
        expect(calls).toEqual(['kit_apply_ops']);
        await vi.advanceTimersByTimeAsync(elapsed);
        reply('kit_apply_ops');
        if (elapsed < 90_000) {
          for (let i = 0; i < 200 && calls.length < 2; i++) await wait(5);
          expect(calls).toContain('kit_look');
          reply('kit_look');
        }
      });
      expect(result.calls).toEqual(
        elapsed < 90_000 ? ['kit_apply_ops', 'kit_look'] : ['kit_apply_ops'],
      );
    } finally {
      vi.useRealTimers();
    }
  },
);
