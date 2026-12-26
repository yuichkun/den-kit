// Drive the desktop host through a real loopback sign-in. The OS vault, identity
// provider and worker are local stand-ins.
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vite-plus/test';
import type { Engine } from '../../../bridge/pi/host.ts';
import { desktopAI } from '../../../desktop/ai.ts';
import { readRoutes } from '../../../desktop/ai-store.ts';

const native = vi.hoisted(() => ({
  dialog: vi.fn(async () => ({ response: 0 })),
  browser: vi.fn<(url: string) => Promise<void>>(),
  start: vi.fn<Engine['start']>(),
  vault: new Map<string, string>(),
  failure: null as Error | null,
}));
vi.mock('electron', () => ({
  dialog: { showMessageBox: native.dialog },
  shell: { openExternal: native.browser },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (text: string) => {
      const key = crypto.randomUUID();
      native.vault.set(key, text);
      return Buffer.from(key);
    },
    decryptStringAsync: async (bytes: Buffer) => {
      if (native.failure) throw native.failure;
      const result = native.vault.get(bytes.toString());
      if (result === undefined)
        throw Error(
          'Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync.',
        );
      return { result, shouldReEncrypt: false };
    },
  },
}));
vi.mock('../../../desktop/key-window.ts', () => ({ requestKey: vi.fn() }));
vi.mock('../../../desktop/ai-process.ts', () => ({
  workerEngine: () => ({ start: native.start, close: async () => {} }),
}));

const keys = generateKeyPair('RS256');
async function connected() {
  const data = mkdtempSync(join(tmpdir(), 'kit-plan-'));
  const open = () => desktopAI('/fixture', data, () => null);
  let host = open();
  onTestFinished(async () => {
    await host.stop();
    native.vault.clear();
    native.failure = null;
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    rmSync(data, { recursive: true, force: true });
  });
  const { publicKey, privateKey } = await keys;
  const loopback = fetch;
  let nonce = '';
  native.browser.mockImplementation(async url => {
    const params = new URL(url).searchParams;
    nonce = params.get('nonce')!;
    const callback = new URL(params.get('redirect_uri')!);
    expect(callback.hostname).toBe('127.0.0.1');
    callback.search = new URLSearchParams({
      state: params.get('state')!,
      code: 'grant',
      client_id: 'studio',
    }).toString();
    await loopback(callback);
  });
  const request = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname === '/.well-known/jwks.json')
      return Response.json({ keys: [await exportJWK(publicKey)] });
    if (url.pathname === '/v1/models')
      return Response.json({ models: [{ slug: 'gpt-6.3-astra', visibility: 'list' }] });
    if (url.pathname !== '/api/accounts/oauth/token') throw Error('Unexpected request');
    const identity = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(url.origin)
      .setSubject('musician')
      .setAudience('studio')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    return Response.json({
      access_token: 'access-' + native.browser.mock.calls.length,
      refresh_token: 'refresh',
      id_token: identity,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'chatgpt.tokens.use.direct',
    });
  });
  vi.stubGlobal('fetch', request);
  native.start.mockImplementation((_turn, _connection, _settings, sink) =>
    sink.event({ kind: 'done', status: 'completed', ms: 0 }),
  );
  const signIn = async () => {
    await host.access.turnOn('plan');
    await expect.poll(async () => (await host.access.info()).aiBusy).toBe(false);
  };
  const ask = () =>
    new Promise(resolve =>
      host.startTurn(
        { id: 'test', text: 'Describe the sound', instructions: '', workspace: false },
        { call: () => {}, event: resolve },
      ),
    );
  const saved = () => readFileSync(join(data, 'ai', 'accounts.json'), 'utf8');
  const owner = () => readRoutes(join(data, 'ai', 'connections.json')).enabled.plan?.owner;
  await signIn();
  expect(host.status.state).toBe('ok');
  await host.stop();
  request.mockClear();
  native.dialog.mockClear();
  const reopen = () => (host = open());
  return { reopen, saved, owner, signIn, ask, request };
}

it('asks for sign-in after a key reset and uses the new registration after restarting', async () => {
  const { reopen, saved, owner, signIn, ask } = await connected();
  const original = saved(),
    previous = owner();
  native.vault.clear();
  const host = reopen();
  await expect(ask()).resolves.toMatchObject({
    status: 'failed',
    error: { code: 'auth', fix: expect.stringContaining('Choose account') },
  });
  expect(native.start).not.toHaveBeenCalled();
  expect(saved()).toBe(original);
  await signIn();
  expect(host.status.state).toBe('ok');
  expect(native.dialog).toHaveBeenCalledWith(
    expect.objectContaining({
      buttons: ['Add a ChatGPT account', 'Cancel'],
    }),
  );
  expect(native.browser).toHaveBeenCalledTimes(2);
  expect(owner()).toBeTruthy();
  expect(owner()).not.toBe(previous);
  expect(saved()).not.toBe(original);
  await host.stop();
  reopen();
  await expect(ask()).resolves.toMatchObject({ status: 'completed' });
  expect(native.start.mock.calls[0][1].credential).toBe('access-2');
});

it('can remove the plan before signing in again without trying to revoke a lost token', async () => {
  const { reopen, saved, request } = await connected();
  const original = saved();
  native.vault.clear();
  const host = reopen();
  await host.access.remove('plan');
  expect(request).not.toHaveBeenCalled();
  expect(saved()).toBe(original);
  await host.stop();
  const info = await reopen().access.info();
  expect(info.using).toBeNull();
  expect(info.ways.find(way => way.id === 'plan')?.state).toEqual({ is: 'off' });
});

it('leaves unreadable account data alone when the person cancels the new sign-in', async () => {
  const { reopen, saved, signIn } = await connected();
  const original = saved();
  for (const key of native.vault.keys()) native.vault.set(key, 'unreadable text');
  native.dialog.mockResolvedValueOnce({ response: 1 });
  reopen();
  await signIn();
  expect(native.dialog).toHaveBeenCalledOnce();
  expect(native.browser).toHaveBeenCalledTimes(1);
  expect(saved()).toBe(original);
});

it.each([
  'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.',
  'Access denied',
])('preserves the session and retries after storage recovers from %s', async message => {
  const { reopen, saved, signIn, ask } = await connected();
  const original = saved();
  native.failure = Error(message);
  const host = reopen();
  await expect(ask()).resolves.toMatchObject({ status: 'failed' });
  await signIn();
  expect(host.ways().ways.find(way => way.id === 'plan')?.state).toEqual({
    is: 'on',
    setupError: 'Sign-in is unavailable.',
  });
  await expect(host.access.remove('plan')).rejects.toThrow();
  expect(native.dialog).not.toHaveBeenCalled();
  expect(native.browser).toHaveBeenCalledTimes(1);
  expect(saved()).toBe(original);
  native.failure = null;
  await expect(ask()).resolves.toMatchObject({ status: 'completed' });
  expect(native.start.mock.calls[0][1].credential).toBe('access-1');
});
