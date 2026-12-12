// The native window, OS vault and child process are inert stand-ins. Drive the
// desktop host's real enrollment, provider validation, disk storage and switch.
import { expect, it, vi } from 'vite-plus/test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const native = vi.hoisted(() => ({
  values: new Map<string, string>(),
  requestKey: vi.fn(),
  engineStart: vi.fn(),
}));
vi.mock('electron', () => ({
  dialog: {},
  shell: {},
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => {
      const label = 'sealed-' + native.values.size;
      native.values.set(label, value);
      return Buffer.from(label);
    },
    decryptStringAsync: async (bytes: Buffer) => ({
      result: native.values.get(bytes.toString()),
      shouldReEncrypt: false,
    }),
  },
}));
vi.mock('../../../desktop/key-window.ts', () => ({ requestKey: native.requestKey }));
vi.mock('../../../desktop/ai-process.ts', () => ({
  workerEngine: () => ({ start: native.engineStart, close: async () => {} }),
}));
import { desktopAI } from '../../../desktop/ai.ts';

it('keeps both API keys outside editor state and a saved file, selects just one for a request, then removes its sealed record', async () => {
  const data = await mkdtemp(join(tmpdir(), 'kit-private-'));
  const keys = { openai: 'fixture-openai-key', anthropic: 'fixture-anthropic-key' };
  native.requestKey.mockImplementation(async (_root, _parent, name) =>
    name === 'OpenAI' ? keys.openai : keys.anthropic,
  );
  const checked: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    checked.push(url.origin);
    if (url.origin === 'https://api.anthropic.com') {
      expect(req.headers.get('x-api-key')).toBe(keys.anthropic);
      return Response.json({ data: [{ id: 'claude-haiku-4-5' }] });
    }
    expect(url.origin).toBe('https://api.openai.com');
    expect(req.headers.get('authorization')).toBe('Bearer ' + keys.openai);
    return Response.json({ data: [{ id: 'gpt-4.1-mini' }] });
  });
  const host = desktopAI('/fixture', data, () => null);
  try {
    for (const id of ['openai', 'anthropic']) {
      await host.access.turnOn(id);
      await expect
        .poll(async () => (await host.access.info()).ways.find(w => w.id === id)?.state.is)
        .toBe('on');
    }
    const file = join(data, 'ai', 'connections.json');
    const persisted = await readFile(file, 'utf8');
    const publicState = JSON.stringify([
      host.status,
      await host.access.info(),
      await host.settings.info(),
    ]);
    for (const value of Object.values(keys)) {
      expect(persisted).not.toContain(value);
      expect(publicState).not.toContain(value);
    }
    await host.access.use('anthropic');
    const reported: unknown[] = [];
    native.engineStart.mockImplementation((_request, connection, _settings, sink) => {
      expect(connection.credential).toBe(keys.anthropic);
      sink.event({ kind: 'done', status: 'completed', ms: 0 });
    });
    host.startTurn(
      {
        id: 'music',
        text: 'Listen to the bass',
        instructions: 'Describe the tone',
        workspace: false,
      },
      { event: e => reported.push(e), call: () => {} },
    );
    await expect.poll(() => reported).toEqual([{ kind: 'done', status: 'completed', ms: 0 }]);
    const old = JSON.parse(persisted).enabled.anthropic.sealed;
    await host.access.remove('anthropic');
    expect(await readFile(file, 'utf8')).not.toContain(old);
    const reopened = desktopAI('/fixture', data, () => null);
    expect((await reopened.access.info()).using).toBeNull();
    expect(reopened.status.state).toBe('setup');
    await reopened.access.use('openai');
    expect((await reopened.access.info()).using).toBe('openai');
    expect(checked).toEqual(['https://api.openai.com', 'https://api.anthropic.com']);
    await reopened.stop();
  } finally {
    await host.stop();
    vi.unstubAllGlobals();
    await rm(data, { recursive: true, force: true });
  }
});
