// What usage records say about a work, the sound and the AI in use (src/editor/usage/facts.ts):
// counts and den-kit's own words, never the work's names, values or connections.
import { describe, expect, it } from 'vite-plus/test';
import {
  aiChoice,
  audioFacts,
  compileFacts,
  importFacts,
  workFacts,
} from '../../../../src/editor/usage/facts.ts';
import { fit, modelWord } from '../../../../src/editor/usage/catalog.ts';
import { absent } from '../../../../src/host/part.ts';
import { catalog } from '../../../../src/sound/blocks/index.ts';
import { commit, History } from '../../../../src/work/history.ts';
import type { Issue } from '../../../../src/work/issues.ts';
import { starter } from '../../../../src/work/starters.ts';

const issue = (severity: Issue['severity'], code: string): Issue =>
  ({ severity, code, message: `What a person would read about ${code}.` }) as Issue;

describe('the counts of a work', () => {
  const made = commit(
    new History(),
    starter('bass', catalog),
    [
      { op: 'addNode', node: { id: 'k1', type: 'ui.knob', label: 'My secret knob' } },
      { op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } },
      { op: 'addNode', node: { id: 'm2', type: 'kit.mtof' } },
      { op: 'connect', from: { node: 'k1', port: 'out' }, to: { node: 'm1', port: 'note' } },
    ],
    catalog,
  );
  if (!made.ok) throw made.error;
  const doc = made.doc;
  const facts = workFacts(doc);

  it('say how many modules, cables and controls it has, and how many of each type', () => {
    expect(facts.state.modules).toBe(Object.keys(doc.nodes).length);
    expect(facts.state.cables).toBe(Object.keys(doc.edges).length);
    expect(facts.state.controls).toBeGreaterThanOrEqual(1);
    expect(facts.modules).toContainEqual({ type: 'kit.mtof', n: 2 });
    expect(facts.modules.reduce((sum, each) => sum + each.n!, 0)).toBe(facts.state.modules);
    expect(facts.elements.reduce((sum, each) => sum + each.n!, 0)).toBe(facts.state.elements);
  });

  it('fit their records, and hold nothing the person named', () => {
    expect(fit('work.state', facts.state)).not.toBeNull();
    for (const each of facts.modules) expect(fit('work.module', each)).not.toBeNull();
    for (const each of facts.elements) expect(fit('work.element', each)).not.toBeNull();
    const said = JSON.stringify(facts);
    expect(said).not.toContain('My secret knob');
    expect(said).not.toContain(doc.name);
    expect(said).not.toContain('k1');
  });
});

describe('what a compile says', () => {
  it('is its result, the size of the sound and the first error as its code', () => {
    const doc = starter('bass', catalog);
    const facts = compileFacts(
      doc,
      { audioIn: false },
      'error',
      [issue('warning', 'unused-node'), issue('error', 'cycle'), issue('error', 'bad-value')],
      48_213,
    );
    expect(facts).toEqual({
      result: 'error',
      modules: Object.keys(doc.nodes).length,
      bytes: 48_213,
      effect: false,
      issue: 'cycle',
      errors: 2,
      warnings: 1,
    });
    expect(fit('sound.compile', facts)).toMatchObject({ bytes: 48_000, issue: 'cycle' });
  });
});

describe('what an import says', () => {
  it('is the size of the file and the code of the repair made most often', () => {
    const doc = starter('bass', catalog);
    const facts = importFacts(doc, 9_876, [
      issue('warning', 'dropped-edge'),
      issue('warning', 'renamed-node'),
      issue('warning', 'dropped-edge'),
    ]);
    expect(facts).toEqual({
      ok: true,
      bytes: 9_876,
      modules: Object.keys(doc.nodes).length,
      repairs: 3,
      repair: 'dropped-edge',
    });
  });
});

describe("what the sound's state says", () => {
  it('is the rate and the latency of the audio that runs', () => {
    expect(
      audioFacts('running', { sampleRate: 48_000, baseLatency: 0.005, outputLatency: 0.012 }, null),
    ).toEqual({ state: 'running', rate: 48_000, latency_ms: 17 });
  });

  it('is why none runs', () => {
    expect(audioFacts('error', null, { why: 'rate', rate: 22_050 } as never)).toEqual({
      state: 'error',
      reason: 'rate',
      rate: 22_050,
    });
    expect(audioFacts('suspended', null, { why: 'interrupted' } as never)).toEqual({
      state: 'suspended',
      reason: 'interrupted',
    });
    expect(audioFacts('off', null, null)).toEqual({ state: 'off' });
  });
});

describe('what is chosen for the AI', () => {
  const ai = (way: Record<string, unknown>, settings: Record<string, unknown>) =>
    ({
      access: { info: async () => ({ ways: [way], using: way.id }) },
      settings: { info: async () => ({ settings }) },
    }) as never;

  it('names a model by the ID its service gives it', async () => {
    expect(
      await aiChoice(
        ai({ id: 'openai', kind: 'key' }, { model: 'gpt-5.5', effort: 'high', speed: '' }),
      ),
    ).toEqual({
      kind: 'key',
      route: 'openai',
      model: 'gpt-5.5',
      effort: 'high',
      speed: 'standard',
    });
  });

  it("says only that a local model is local: its name is the person's own", async () => {
    expect(
      await aiChoice(
        ai({ id: 'ollama', kind: 'local' }, { model: 'my-finetune:latest', effort: '', speed: '' }),
      ),
    ).toEqual({ kind: 'local', route: 'ollama', model: 'local', speed: 'standard' });
  });

  it('says nothing where there is no AI, and what it can when the AI does not answer', async () => {
    expect(await aiChoice(null)).toEqual({});
    const silent = {
      access: { info: async () => Promise.reject(new Error('offline')) },
      settings: { info: async () => Promise.reject(new Error('offline')) },
    } as never;
    expect(await aiChoice(silent)).toEqual({ kind: undefined, route: undefined });
  });

  // Without the way, a model's name cannot be told from a local model's, which is the person's own.
  const mine = { settings: { model: 'my-finetune:latest', effort: 'high', speed: '' } };
  const unnamed = { kind: undefined, route: undefined, effort: 'high', speed: 'standard' };

  it('names no model in a host that does not say how the AI is reached', async () => {
    const choice = await aiChoice({
      access: absent(),
      settings: { info: async () => mine },
    } as never);
    expect(choice).toEqual(unnamed);
    expect(choice.model).toBeUndefined();
  });

  it('names no model when how the AI is reached could not be read', async () => {
    const choice = await aiChoice({
      access: { info: async () => Promise.reject(new Error('offline')) },
      settings: { info: async () => mine },
    } as never);
    expect(choice).toEqual(unnamed);
    expect(choice.model).toBeUndefined();
  });

  it('names no model when another way came into use while the settings were read', async () => {
    const ways = [
      { id: 'openai', kind: 'key' },
      { id: 'ollama', kind: 'local' },
    ];
    let using = 'openai';
    const choice = await aiChoice({
      access: { info: async () => ({ ways, using }) },
      settings: {
        info: async () => {
          using = 'ollama';
          return mine;
        },
      },
    } as never);
    expect(choice.model).toBeUndefined();
    expect(choice).toEqual({ kind: 'key', route: 'openai', effort: 'high', speed: 'standard' });
  });
});

describe('a model as records name it', () => {
  it('is its ID while the way it is reached is known, and only local for a local model', () => {
    expect(modelWord({ kind: 'key' }, 'gpt-5.5')).toBe('gpt-5.5');
    expect(modelWord({ kind: 'sign-in' }, 'gpt-5.5')).toBe('gpt-5.5');
    expect(modelWord({ kind: 'local' }, 'my-finetune:latest')).toBe('local');
    expect(modelWord({ kind: 'key' }, '')).toBeUndefined();
  });

  it('is nothing while the way is not known', () => {
    expect(modelWord(null, 'my-finetune:latest')).toBeUndefined();
    expect(modelWord(undefined, 'gpt-5.5')).toBeUndefined();
  });
});
