// Exercise the real loopback listener and disk with a test account service and OS keychain.
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vite-plus/test';
import { createAccount } from '../../../desktop/account.ts';
import { accountSettings } from '../../../src/editor/account-settings.ts';

const api = 'https://api.example.com';
const code = 'a'.repeat(64);
const token = 'b'.repeat(64);
const device = 'd_' + 'c'.repeat(32);
const account = { id: 'u_' + 'd'.repeat(32), email: 'music@example.org', plan: 'free' };
const signedOut = { signedIn: false, features: [] };

function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'den-kit-account-'));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  });
  const vault = new Map<string, string>();
  let serial = 0;
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret' as const,
    async encryptStringAsync(value: string) {
      const key = 'sealed-' + serial++;
      vault.set(key, value);
      return Buffer.from(key);
    },
    async decryptStringAsync(bytes: Buffer) {
      const result = vault.get(bytes.toString());
      if (result === undefined)
        throw Error(
          'Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync.',
        );
      return { result, shouldReEncrypt: false };
    },
  };

  const loopback = fetch;
  const openExternal = vi.fn(async (address: string) => {
    const params = new URL(address).searchParams;
    const callback = new URL(params.get('redirect_uri')!);
    callback.search = '?state=wrong&code=' + 'f'.repeat(64);
    expect((await loopback(callback)).status).toBe(400);
    callback.search = new URLSearchParams({ state: params.get('state')!, code }).toString();
    expect(await (await loopback(callback)).text()).toContain('den-kit');
  });
  const requests: Request[] = [];
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    requests.push(req);
    if (req.url === api + '/auth/token')
      return Response.json({
        access_token: token,
        token_type: 'Bearer',
        expires_in: 2592000,
        device_id: device,
        account,
      });
    if (req.url === api + '/auth/sign-out' || req.url === api + '/v1/usage/forget')
      return new Response(null, { status: 204 });
    if (req.headers.get('authorization') !== 'Bearer ' + token)
      return Response.json({ error: 'not_signed_in' }, { status: 401 });
    return Response.json({ account, device_id: device });
  });
  vi.stubGlobal('fetch', request);
  const open = (origin = api) =>
    createAccount({ api: origin, directory, safeStorage, openExternal });
  return {
    open,
    openExternal,
    directory,
    safeStorage,
    requests,
    request,
    replaceKey: () => vault.clear(),
  };
}

it('trades only the matching callback with PKCE, restores the session and reuses the device after sign-out', async () => {
  const { open, openExternal, requests, directory } = setup();
  const host = open();
  expect(await host.state()).toEqual(signedOut);
  expect(requests).toHaveLength(0);
  await host.signIn();
  const authorize = new URL(openExternal.mock.calls[0][0]);
  const params = authorize.searchParams;
  expect(authorize.origin + authorize.pathname).toBe(api + '/auth/authorize');
  expect(params.get('client_id')).toBe('den-kit');
  expect(params.get('response_type')).toBe('code');
  expect(params.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  expect(params.get('state')).toMatch(/^[\w.~-]{16,256}$/);
  expect(params.get('code_challenge_method')).toBe('S256');
  const trade = requests[0];
  expect(trade).toMatchObject({ url: api + '/auth/token', method: 'POST', redirect: 'error' });
  expect(trade.headers.get('content-type')).toContain('application/x-www-form-urlencoded');
  const form = new URLSearchParams(await trade.text());
  expect(form.get('grant_type')).toBe('authorization_code');
  expect(form.get('client_id')).toBe('den-kit');
  expect(form.get('redirect_uri')).toBe(params.get('redirect_uri'));
  expect(form.get('code')).toBe(code);
  expect(form.has('device_id')).toBe(false);
  const verifier = form.get('code_verifier')!;
  expect(verifier).toMatch(/^[\w.~-]{43,128}$/);
  expect(params.get('code_challenge')).toBe(
    createHash('sha256').update(verifier).digest('base64url'),
  );
  expect(authorize.href).not.toContain(verifier);
  for (const name of readdirSync(directory)) {
    const saved = readFileSync(join(directory, name), 'utf8');
    expect(saved).not.toContain(token);
    expect(saved).not.toContain(device);
  }
  expect(await open('https://other.example.org').state()).toEqual(signedOut);
  const reopened = open();
  expect(await reopened.state()).toEqual({ signedIn: true, email: account.email, features: [] });
  expect(requests.at(-1)?.url).toBe(api + '/v1/me');
  await reopened.signOut();
  const logout = requests.at(-1)!;
  expect(logout).toMatchObject({ url: api + '/auth/sign-out', method: 'POST', redirect: 'error' });
  expect(logout.headers.get('authorization')).toBe('Bearer ' + token);
  const next = open();
  expect(await next.state()).toEqual(signedOut);
  await next.signIn();
  const again = new URL(openExternal.mock.calls[1][0]).searchParams;
  expect(again.get('state')).not.toBe(params.get('state'));
  expect(again.get('code_challenge')).not.toBe(params.get('code_challenge'));
  expect(new URLSearchParams(await requests.at(-1)!.text()).get('device_id')).toBe(device);
});

it('confines authenticated requests to the API and forgets an expired session while returning the 401', async () => {
  const { open, requests, request } = setup();
  const host = open();
  await host.signIn();
  for (const path of [
    'https://other.example.org/v1/me',
    '//other.example.org/v1/me',
    '/v1/../auth/token',
  ])
    await expect(host.fetch(path)).rejects.toThrow();
  expect(requests).toHaveLength(1);
  const response = await host.fetch('/v1/me', {
    headers: { Authorization: 'spoofed', Cookie: 'spoofed' },
    redirect: 'follow',
  });
  expect(await response.json()).toEqual({ account, device_id: device });
  const me = requests.at(-1)!;
  expect(me.headers.get('authorization')).toBe('Bearer ' + token);
  expect(me.headers.has('cookie')).toBe(false);
  expect(me.redirect).toBe('error');
  request.mockResolvedValueOnce(new Response('Expired', { status: 401 }));
  const expired = await host.fetch('/v1/me');
  expect(expired.status).toBe(401);
  expect(await expired.text()).toBe('Expired');
  expect(await host.state()).toEqual(signedOut);
  expect(await open().state()).toEqual(signedOut);
  const anonymous = await host.fetch('/v1/me', { headers: { authorization: 'spoofed' } });
  expect(anonymous.status).toBe(401);
  expect(await anonymous.json()).toEqual({ error: 'not_signed_in' });
  expect(requests.at(-1)!.headers.has('authorization')).toBe(false);
});

it('sends the file bytes and preserves encoded asset names in an upload', async () => {
  const { open, requests } = setup();
  const host = open();
  await host.signIn();
  const path = '/v1/shares/a123456789bc/uploads/new/files/assets/kick%20%40%2B.wav';
  const body = new Uint8Array([0, 127, 255]);
  await host.fetch(path, { method: 'PUT', body });
  const upload = requests.at(-1)!;
  expect(upload.url).toBe(api + path);
  expect(upload.headers.get('authorization')).toBe('Bearer ' + token);
  expect(new Uint8Array(await upload.arrayBuffer())).toEqual(body);
});

it('can cancel a pending sign-in and start again after a failed exchange', async () => {
  const { open, openExternal, request } = setup();
  const host = open();
  openExternal.mockResolvedValueOnce(undefined);
  const pending = host.signIn();
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
  await host.signOut();
  await pending;
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(new Response(null, { status: 400 }));
  await expect(host.signIn()).rejects.toThrow();
  expect(await host.state()).toEqual(signedOut);
  await host.signIn();
  expect((await host.state()).signedIn).toBe(true);
});

it('keeps the session on sign-out failure and ignores a late 401 from an earlier session', async () => {
  const { open, request } = setup();
  const host = open();
  await host.signIn();
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(host.signOut()).rejects.toThrow();
  expect((await host.state()).signedIn).toBe(true);
  request.mockImplementationOnce(async () => {
    await host.signOut();
    await host.signIn();
    return new Response(null, { status: 401 });
  });
  expect((await host.fetch('/v1/me')).status).toBe(401);
  expect((await open().state()).signedIn).toBe(true);
});

it('does not start sign-in without secure storage', async () => {
  const { open, safeStorage, openExternal } = setup();
  safeStorage.isAsyncEncryptionAvailable = async () => false;
  await expect(open().signIn()).rejects.toThrow();
  expect(openExternal).not.toHaveBeenCalled();
});

for (const before of ['signed in', 'signed out'])
  it(`offers a fresh sign-in in Settings after a keychain reset while ${before}`, async () => {
    const { open, openExternal, replaceKey, requests } = setup();
    await open().signIn();
    if (before === 'signed out') await open().signOut();
    replaceKey();
    openExternal.mockClear();
    requests.length = 0;

    const settings = accountSettings(open());
    await settings.run('check');
    expect(settings.error).toBe('');
    expect(settings.info).toEqual(signedOut);
    expect(requests).toHaveLength(0);
    await settings.run('sign-in');
    expect(settings.error).toBe('');
    expect(settings.info?.signedIn).toBe(true);
    expect(openExternal).toHaveBeenCalledOnce();
    expect(new URLSearchParams(await requests[0].text()).has('device_id')).toBe(false);
    expect((await open().state()).signedIn).toBe(true);
    await settings.run('sign-out');
    expect(await open().state()).toEqual(signedOut);
  });

it('can request deletion of usage data before checking the account after a keychain reset', async () => {
  const { open, replaceKey, requests } = setup();
  await open().signIn();
  replaceKey();
  const body = JSON.stringify({ install: crypto.randomUUID() });
  const response = await open().fetch('/v1/usage/forget', { method: 'POST', body });
  expect(response.status).toBe(204);
  const sent = requests.at(-1)!;
  expect(sent.headers.has('authorization')).toBe(false);
  expect(await sent.text()).toBe(body);
});

it('ignores unreadable text and device IDs sealed for another service', async () => {
  const { open, safeStorage, requests } = setup();
  await open().signIn();
  vi.spyOn(safeStorage, 'decryptStringAsync')
    .mockResolvedValueOnce({ result: 'not JSON', shouldReEncrypt: false })
    .mockResolvedValueOnce({
      result: JSON.stringify({ api: 'https://other.example.org', value: device }),
      shouldReEncrypt: false,
    });
  expect(await open().state()).toEqual(signedOut);
  await open().signIn();
  expect(new URLSearchParams(await requests.at(-1)!.text()).has('device_id')).toBe(false);
});

it('preserves the session and device when the keychain is locked or reports an unknown error', async () => {
  const { open, safeStorage, request, openExternal, directory } = setup();
  await open().signIn();
  const file = join(directory, readdirSync(directory)[0]);
  const saved = readFileSync(file);
  const decrypt = vi.spyOn(safeStorage, 'decryptStringAsync');
  for (const message of [
    'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.',
    'Access denied',
  ]) {
    decrypt.mockRejectedValue(Error(message));
    await expect(open().state()).rejects.toThrow('Could not open the saved account.');
    await expect(open().signOut()).rejects.toThrow();
    await expect(open().signIn()).rejects.toThrow();
  }
  expect(request).toHaveBeenCalledOnce();
  expect(openExternal).toHaveBeenCalledOnce();
  expect(readFileSync(file)).toEqual(saved);
  decrypt.mockRestore();
  expect((await open().state()).signedIn).toBe(true);
});
