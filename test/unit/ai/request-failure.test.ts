import { expect, it, vi } from 'vite-plus/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeHost } from '../../../bridge/pi/host.ts';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { requestFailure } from '../../../bridge/pi/request-failure.ts';
import { failure, unavailable } from '../../../desktop/page/ai.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';

it.each([
  ['401 invalid_api_key', 'auth', 'Choose account'],
  ['subscription_sharing_usage_limit_exceeded', 'quota', 'Manage usage'],
  ['subscription_sharing_workplace_individual_usage_limit_exceeded', 'quota', 'administrator'],
  ['429 rate_limit_exceeded', 'busy', 'Wait'],
  ['504 Gateway timeout', 'timeout', 'send your request again'],
  ['fetch failed', 'connection', 'internet connection'],
  ['413 request_too_large', 'attachment', 'attachments'],
  ['context_length_exceeded', 'context', 'larger context'],
  ['400 Your input exceeds the context window of this model.', 'context', 'larger context'],
  ['400 prompt is too long: 213462 tokens > 200000 maximum', 'context', 'larger context'],
  ['Unhandled stop reason: model_context_window_exceeded', 'context', 'larger context'],
  ['Compaction failed: Summarization hit the token limit', 'context', 'larger context'],
  ['Compaction failed: Summarization failed: 429 rate_limit_exceeded', 'busy', 'Wait'],
  ['subscription_sharing_unsupported_capability', 'permission', 'permissions'],
])('gives a recovery step for %s without exposing provider detail', (detail, code, fix) => {
  const report = requestFailure(Error(detail + ' private-text'), 'plan');
  expect(report.code).toBe(code);
  expect(failure(report).fix).toContain(fix);
  expect(JSON.stringify(report)).not.toContain('private-text');
});

it('distinguishes local request limits, interrupted connections and stale sign-in', () => {
  const refused = (message: string) => failure({ message, code: 'refused' });
  expect(refused('llm.start images must be up to 4 data:image/ URLs').fix).toContain(
    'smaller images',
  );
  expect(refused('llm.steer context must be up to 40000 characters').fix).toContain('Shorten');
  expect(refused('Could not add this follow-up.').message).toContain('follow-up');
  expect(unavailable({ connection: 'offline', detail: '' })).toContain('reconnect');
  expect(requestFailure(Error('socket closed'), 'ollama').fix).toContain('local model');
  expect(requestFailure(Error('401'), 'openai').fix).toContain('valid key');
  expect(
    requestFailure(
      Object.assign(Error('Sign-in needs to be renewed.'), { code: 'connection' }),
      'plan',
    ).code,
  ).toBe('connection');
});

const choice = { model: 'gpt-6.2-astra', effort: '', speed: '' };
const catalog = [{ id: choice.model, name: 'Fixture model', contextWindow: 32000, images: true }];
const turn = {
  id: 'request',
  text: 'Describe this instrument',
  instructions: 'Use the patch.',
  workspace: false,
};
const privateKey = 'fixture-private-plan-token';

it('passes a real Pi rejection up to Settings, then clears it when signing in again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-plan-errors-'));
  const host = new RuntimeHost({
    initial: { using: 'plan', enabled: { plan: { catalog, settings: choice } } },
    engine: () => new ConversationEngine(dir),
    enable: async () => ({ catalog }),
    secret: async () => privateKey,
    save: () => {},
    usage: async () => {},
  });
  const events: LlmEvent[] = [];
  vi.stubGlobal('fetch', async () =>
    Response.json(
      {
        error: {
          message: 'Bad authorization ' + privateKey,
          type: 'authentication_error',
          code: 'invalid_api_key',
        },
      },
      { status: 401 },
    ),
  );
  try {
    await new Promise<void>(resolve =>
      host.startTurn(turn, {
        event: e => {
          events.push(e);
          if (e.kind === 'done') resolve();
        },
        call: () => {},
      }),
    );
    expect(events.at(-1)).toMatchObject({
      kind: 'done',
      status: 'failed',
      error: { code: 'auth' },
    });
    expect(host.status).toMatchObject({
      state: 'setup',
      fix: expect.stringContaining('Choose account'),
    });
    expect(host.ways().ways.find(w => w.id === 'plan')?.state).toMatchObject({
      is: 'on',
      setupError: expect.stringContaining('Choose account'),
    });
    expect(JSON.stringify([events, host.status, host.ways()])).not.toContain(privateKey);
    const thread = events.find(e => e.kind === 'thread')!.thread;
    const db = await readFile(join(dir, thread, 'conversation-v1.sqlite'));
    expect(db.includes(privateKey)).toBe(false);
    await host.access.turnOn('plan');
    await expect.poll(() => host.status.state).toBe('ok');
    expect(host.ways().ways.find(w => w.id === 'plan')?.state).toEqual({
      is: 'on',
      setupError: undefined,
    });
  } finally {
    vi.unstubAllGlobals();
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

it('reads plan usage on failure and clears the old account’s usage on switch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-plan-limit-'));
  const host = new RuntimeHost({
    initial: {
      using: 'plan',
      enabled: { plan: { catalog, settings: choice, accountLabel: 'Account 1' } },
    },
    engine: () => new ConversationEngine(dir),
    enable: async () => ({ catalog, accountLabel: 'Account 2' }),
    secret: async () => privateKey,
    save: () => {},
    usage: async () => {},
  });
  vi.stubGlobal('fetch', async () =>
    Response.json(
      {
        error: {
          message: 'Usage limit reached',
          code: 'subscription_sharing_usage_limit_exceeded',
        },
      },
      {
        status: 429,
        headers: {
          'x-codex-primary-used-percent': '100',
          'x-codex-primary-reset-at': '1900000000',
        },
      },
    ),
  );
  try {
    const done = await new Promise<LlmEvent>(resolve =>
      host.startTurn(turn, {
        event: e => {
          if (e.kind === 'done') resolve(e);
        },
        call: () => {},
      }),
    );
    expect(done).toMatchObject({ kind: 'done', status: 'failed', error: { code: 'quota' } });
    expect(host.status).toMatchObject({
      state: 'ok',
      plan: { rateLimit: { usedPercent: 100, resetsAt: 1900000000 } },
    });
    await host.access.turnOn('plan');
    await expect.poll(() => host.status.state).toBe('ok');
    expect(host.status).toMatchObject({
      state: 'ok',
      plan: { rateLimit: null, name: expect.stringContaining('Account 2') },
    });
  } finally {
    vi.unstubAllGlobals();
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
