// The provider receives the actual Pi message sequence but never contacts a service.
import { expect, it } from 'vite-plus/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost, type RouteState } from '../../../bridge/pi/host.ts';
import { conversationAccess } from '../../../desktop/ai-store.ts';
import { PlanAccounts, newRegistrations } from '../../../desktop/plan-auth.ts';
import { musicProvider } from '../../fakes/music-provider.ts';

const catalog = [{ id: 'studio', name: 'Studio', images: false, contextWindow: 32000 }];
const way = { catalog, settings: { model: 'studio', effort: '', speed: '' } };

function recording(directory: string) {
  const sent: { route: string; credential?: string; messages: string }[] = [];
  const engine = () =>
    new ConversationEngine(directory, connection =>
      musicProvider((_model, context) => {
        sent.push({
          route: connection.route,
          credential: connection.credential,
          messages: JSON.stringify(context.messages),
        });
        return [{ type: 'text', text: 'Done.' }];
      }),
    );
  return { engine, sent };
}

function ask(host: RuntimeHost, text: string, thread?: string) {
  return new Promise<{ thread?: string; status: string }>(resolve => {
    let current: string | undefined;
    host.startTurn(
      {
        id: crypto.randomUUID(),
        text,
        instructions: 'Describe the sound.',
        workspace: false,
        thread,
      },
      {
        call: () => {},
        event: event => {
          if (event.kind === 'thread') current = event.thread;
          if (event.kind === 'done') resolve({ thread: current, status: event.status });
        },
      },
    );
  });
}

it('requires a destination and a separate history decision after removing Ollama or changing accounts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kit-history-'));
  const { engine, sent } = recording(directory);
  let choice: 'continue' | 'new' | 'cancel' = 'cancel';
  const prompts: string[] = [];
  let state: RouteState = {
    using: 'ollama',
    enabled: {
      ollama: way,
      plan: { ...way, owner: 'one', accountLabel: 'Account 1' },
      openai: { ...way, owner: 'api' },
    },
  };
  const open = () =>
    new RuntimeHost({
      initial: state,
      save: next => {
        state = next;
      },
      engine,
      secret: async (_id, way) => way.owner,
      enable: async () => ({ catalog, owner: 'two', accountLabel: 'Account 2' }),
      usage: async () => {},
      ...conversationAccess(directory, async destination => {
        prompts.push(destination);
        return choice;
      }),
    });
  let host = open();
  try {
    const local = await ask(host, 'private local riff');
    expect(local.status).toBe('completed');
    await host.access.remove('ollama');
    await host.stop();
    host = open();
    expect((await host.access.info()).using).toBeNull();
    await expect(ask(host, 'unaddressed', local.thread)).rejects.toThrow();
    await host.access.use('openai');
    expect((await ask(host, 'cancelled', local.thread)).status).toBe('interrupted');
    expect(sent).toHaveLength(1);
    choice = 'new';
    const remote = await ask(host, 'public melody', local.thread);
    expect(remote.thread).not.toBe(local.thread);
    expect(sent.at(-1)?.route).toBe('openai');
    expect(sent.at(-1)?.messages).toContain('public melody');
    expect(sent.at(-1)?.messages).not.toContain('private local riff');
    await host.access.use('plan');
    choice = 'continue';
    const shared = await ask(host, 'selected sharing', local.thread);
    expect(shared.thread).toBe(local.thread);
    expect(sent.at(-1)?.messages).toContain('private local riff');
    expect(sent.at(-1)?.credential).toBe('one');
    await host.stop();
    host = open();
    await ask(host, 'another phrase', shared.thread);
    expect(prompts).toEqual(['OpenAI API key', 'OpenAI API key', 'ChatGPT plan · Account 1']);
    await host.access.turnOn('plan');
    await expect.poll(async () => (await host.access.info()).aiBusy).toBe(false);
    choice = 'new';
    await ask(host, 'second account', shared.thread);
    expect(prompts.at(-1)).toBe('ChatGPT plan · Account 2');
    expect(sent.at(-1)?.credential).toBe('two');
    expect(sent.at(-1)?.messages).not.toContain('another phrase');
    expect(sent.at(-1)?.messages).not.toContain('private local riff');
    // A pre-upgrade conversation has no owner. It can still be shared deliberately.
    await rm(join(directory, shared.thread!, 'connection.json'));
    choice = 'continue';
    await ask(host, 'share earlier history', shared.thread);
    expect(prompts).toHaveLength(5);
    expect(sent.at(-1)?.messages).toContain('another phrase');
  } finally {
    await host.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps the displayed account after an interrupted switch, a failed connection write and a restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kit-account-'));
  const { engine, sent } = recording(directory);
  const vault = newRegistrations();
  const profile = (id: string) => ({
    client: 'client-' + id,
    subject: 'subject-' + id,
    owner: 'owner-' + id,
    label: 'Account ' + id,
    tokens: {
      access: 'fixture-' + id,
      idToken: '',
      refresh: 'fixture-refresh',
      expires: Date.now() + 600000,
    },
  });
  vault.profiles = [profile('1')];
  const accounts = new PlanAccounts({
    read: async () => structuredClone(vault),
    save: async () => {},
    browser: async () => {},
    choose: async () => null,
    welcome: async () => {},
  });
  let state: RouteState = {
    using: 'plan',
    enabled: { plan: { ...way, accountLabel: 'Account 1', owner: 'owner-1' } },
  };
  let stage: 'cancel' | 'write-error' | 'ok' = 'cancel';
  const open = () =>
    new RuntimeHost({
      initial: state,
      engine,
      save: next => {
        if (stage === 'write-error') throw Error('Disk full.');
        state = next;
      },
      enable: async () => {
        // Both accounts are now authorized, but the connection has not been saved.
        vault.profiles = [profile('1'), profile('2')];
        if (stage === 'cancel') await host.access.cancel('plan');
        return { catalog, owner: 'owner-2', accountLabel: 'Account 2' };
      },
      secret: async (_id, way) => accounts.access(way),
      usage: async () => {},
    });
  let host = open();
  try {
    const switchAccount = async () => {
      await host.access.turnOn('plan');
      await expect.poll(async () => (await host.access.info()).aiBusy).toBe(false);
    };
    const stillFirst = async () => {
      expect(host.status).toMatchObject({
        state: 'ok',
        plan: { name: 'Using ChatGPT plan · Account 1' },
      });
      expect((await ask(host, 'Describe the tone.')).status).toBe('completed');
      expect(sent.at(-1)?.credential).toBe('fixture-1');
    };
    await switchAccount();
    await stillFirst();
    stage = 'write-error';
    await switchAccount();
    await stillFirst();
    await host.stop();
    host = open();
    await stillFirst();
    // The older two-file format disagrees about which account was selected.
    await host.stop();
    delete state.enabled.plan!.owner;
    vault.active = 'client-2';
    host = open();
    expect((await ask(host, 'Do not send this.')).status).toBe('failed');
    expect(sent).toHaveLength(3);
    expect(host.status).toMatchObject({ state: 'setup' });
    stage = 'ok';
    await switchAccount();
    expect((await ask(host, 'After recovery.')).status).toBe('completed');
    expect(sent.at(-1)?.credential).toBe('fixture-2');
  } finally {
    await host.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
