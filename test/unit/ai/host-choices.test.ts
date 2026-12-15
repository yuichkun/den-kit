// What the host lets Settings change while a request runs, and what a connected way reports.
import { expect, it } from 'vite-plus/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost } from '../../../bridge/pi/host.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';

const studio = { id: fixtureModel.id, name: 'Studio', images: false, contextWindow: 32000 };
const small = { id: 'studio-small', name: 'Studio Small', images: false, contextWindow: 16000 };
const wide = { id: 'studio-wide', name: 'Studio Wide', images: false, contextWindow: 64000 };

it('takes a model or a way chosen during a request for the next one, and makes a newly connected way the one in use', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-choices-'));
  const seen: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  const host = new RuntimeHost({
    initial: {
      using: 'plan',
      enabled: {
        plan: {
          catalog: [studio, small],
          accountLabel: 'studio@example.com',
          settings: { model: studio.id, effort: '', speed: '' },
        },
        ollama: { catalog: [studio], settings: { model: studio.id, effort: '', speed: '' } },
      },
    },
    engine: () =>
      new ConversationEngine(dir, () =>
        musicProvider(async model => {
          seen.push(model.id);
          await held;
          return [{ type: 'text', text: 'Done.' }];
        }),
      ),
    enable: async () => ({ catalog: [studio], sealed: 'opaque fixture' }),
    secret: async () => undefined,
    usage: async () => {},
    save: () => {},
  });
  try {
    const plan = (await host.access.info()).ways.find(w => w.id === 'plan')!;
    expect(plan).toMatchObject({
      account: 'studio@example.com',
      choice: { model: 'Studio', effort: '', speed: '' },
    });
    const done = new Promise<LlmEvent>(resolve =>
      host.startTurn(
        { id: 'first', text: 'Describe the sound', instructions: 'Describe it.', workspace: false },
        { event: e => e.kind === 'done' && resolve(e), call: () => {} },
      ),
    );
    await expect.poll(() => seen.length).toBe(1);
    await host.settings.save({ model: small.id, effort: '', speed: '' });
    await expect(host.access.turnOn('openai')).rejects.toThrow('Wait for the current request.');
    await expect(host.access.remove('ollama')).rejects.toThrow('Wait for the current request.');
    await host.access.use('ollama');
    await host.access.use('plan');
    release();
    expect(await done).toMatchObject({ status: 'completed' });
    expect(seen).toEqual([studio.id]);
    expect((await host.settings.info())?.settings.model).toBe(small.id);

    await host.access.turnOn('anthropic');
    await expect.poll(async () => (await host.access.info()).using).toBe('anthropic');
  } finally {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it('lists the models each connected way offers today, keeping the chosen model and a list it could not fetch', async () => {
  const saved: unknown[] = [];
  const host = new RuntimeHost({
    initial: {
      using: 'plan',
      enabled: {
        plan: { catalog: [studio], settings: { model: studio.id, effort: '', speed: '' } },
        ollama: { catalog: [studio], settings: { model: studio.id, effort: '', speed: '' } },
      },
    },
    engine: () => {
      throw Error('No request runs in this test.');
    },
    enable: async () => null,
    secret: async id => (id === 'plan' ? 'fixture token' : undefined),
    models: async (id, credential) => {
      if (id === 'ollama') throw Error('Ollama is not running.');
      expect(credential).toBe('fixture token');
      return [studio, small];
    },
    usage: async () => {},
    save: state => saved.push(state),
  });
  await host.refreshModels();
  expect((await host.settings.info())?.models.map(m => m.id)).toEqual([studio.id, small.id]);
  expect((await host.settings.info())?.settings.model).toBe(studio.id);
  await host.access.use('ollama');
  expect((await host.settings.info())?.models.map(m => m.id)).toEqual([studio.id]);
  expect(saved).toHaveLength(2);
  await host.stop();
});

it('keeps a fetched model list when choices are saved meanwhile, and leaves a way removed meanwhile removed', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  let asked = 0;
  const host = new RuntimeHost({
    initial: {
      using: 'plan',
      enabled: {
        plan: { catalog: [studio, small], settings: { model: studio.id, effort: '', speed: '' } },
        ollama: { catalog: [studio], settings: { model: studio.id, effort: '', speed: '' } },
      },
    },
    engine: () => {
      throw Error('No request runs in this test.');
    },
    enable: async () => null,
    secret: async () => undefined,
    models: async id => {
      asked++;
      await held;
      return id === 'plan' ? [studio, small, wide] : [studio, small];
    },
    usage: async () => {},
    save: () => {},
  });
  const refreshed = host.refreshModels();
  await expect.poll(() => asked).toBe(2);
  await host.settings.save({ model: small.id, effort: '', speed: '' });
  await host.access.remove('ollama');
  release();
  await refreshed;
  const info = await host.settings.info();
  expect(info?.models).toHaveLength(3);
  expect(info?.settings.model).toBe(small.id);
  expect((await host.access.info()).ways.find(w => w.id === 'ollama')?.state).toEqual({
    is: 'off',
  });
  await host.stop();
});
