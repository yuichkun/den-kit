// The account request going from the editor through the preload API and back.
import { afterEach, expect, it, vi } from 'vite-plus/test';
import type { AccountSession } from '../../../src/host/index.ts';
import { accountRequests } from '../../../desktop/account-ipc.ts';
import { desktopAccount } from '../../../desktop/page/account.ts';

afterEach(() => vi.unstubAllGlobals());

function setup(fetch: AccountSession['fetch'], openShare = vi.fn()) {
  vi.stubGlobal('location', new URL('http://127.0.0.1:5247/'));
  const host: AccountSession = {
    state: async () => ({ signedIn: false, features: [] }),
    signIn: vi.fn(),
    signOut: vi.fn(),
    fetch,
  };
  const requests = accountRequests(host);
  return desktopAccount({
    ...host,
    webOrigin: 'https://staging.den-kit.app',
    openShare,
    fetch: async request => structuredClone(await requests.fetch(structuredClone(request))),
    abort: async id => requests.abort(id),
  });
}

it('uses the selected web origin and passes only the share ID to the main process', async () => {
  const openShare = vi.fn();
  const account = setup(vi.fn(), openShare);
  const id = 'a123456789bc';
  expect(account.shareUrl(id)).toBe('https://staging.den-kit.app/s/' + id);
  await account.openShare(id);
  expect(openShare).toHaveBeenCalledWith(id);
});

it('transfers binary data, status and ordinary headers without exposing credentials', async () => {
  const bytes = new Uint8Array([0, 1, 255]);
  const fetch = vi
    .fn<AccountSession['fetch']>()
    .mockResolvedValueOnce(
      new Response(bytes, {
        status: 201,
        headers: { 'x-example': 'ok', authorization: 'private', 'set-cookie': 'private' },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const account = setup(fetch);
  const response = await account.fetch('/v1/test', {
    method: 'POST',
    body: new Blob([bytes], { type: 'audio/wav' }),
  });
  const [path, init] = fetch.mock.calls[0]!;
  expect(path).toBe('/v1/test');
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('content-type')).toBe('audio/wav');
  expect(init?.body).toEqual(bytes);
  expect(response.status).toBe(201);
  expect([...response.headers]).toEqual([['x-example', 'ok']]);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  expect((await account.fetch('/v1/test')).body).toBeNull();
});

it('cancels an in-flight request in the main process', async () => {
  const account = setup(
    (_path, init) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener('abort', () => reject(Error('aborted'))),
      ),
  );
  const controller = new AbortController();
  const pending = account.fetch('/v1/me', { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});
