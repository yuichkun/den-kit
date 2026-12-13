// Browser sign-in navigates the tab. All API calls go to its own account site with cookies.
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { accountOrigin, browserAccount, returningToSettings } from '../../web/account.ts';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const href = 'https://den-kit.app/?work=one#patch';
  const assign = vi.fn<(url: URL) => void>();
  vi.stubGlobal('location', { href, origin: new URL(href).origin, assign });
  const page = new EventTarget();
  vi.stubGlobal('window', Object.assign(page, { top: page }));
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const leave = vi.fn(async () => true);
  return { account: browserAccount(leave)!, assign, leave, fetch, href };
}

it('offers accounts only on the editor origins served by each environment', () => {
  expect(accountOrigin('https://den-kit.app')).toBe('https://account.den-kit.app');
  expect(accountOrigin('https://staging.den-kit.app')).toBe('https://account-staging.den-kit.app');
  expect(accountOrigin('http://localhost:4173')).toBe('http://localhost:5173');
  for (const origin of [
    'http://den-kit.app',
    'https://den-kit.app.example',
    'http://work.localhost:5180',
  ])
    expect(accountOrigin(origin)).toBeNull();
});

it('waits for the work to be saved, preserves the page URL, and consumes the return flag once', async () => {
  const { account, assign, leave, fetch, href } = setup();
  leave.mockResolvedValueOnce(false);
  await account.signIn();
  expect(assign).not.toHaveBeenCalled();
  const pending = account.signIn();
  await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
  const url = assign.mock.calls[0][0];
  expect(url.origin + url.pathname).toBe('https://account.den-kit.app/auth/sign-in');
  expect(fetch).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('pageshow'));
  await pending;
  location.href = url.searchParams.get('return_to')!;
  vi.stubGlobal('history', {
    replaceState: (_: unknown, title: string, page: URL) => {
      location.href = page.href;
    },
  });
  expect(returningToSettings()).toBe(true);
  expect(location.href).toBe(href);
  expect(returningToSettings()).toBe(false);
});

it('preserves HTTP errors, sends the cookie and handles a lost session', async () => {
  const { account, fetch } = setup();
  const denied = Response.json({ error: 'not_signed_in' }, { status: 401 });
  fetch
    .mockResolvedValueOnce(Response.json({ account: { email: 'studio@example.com' } }))
    .mockResolvedValueOnce(denied)
    .mockResolvedValueOnce(denied.clone())
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await account.state()).toEqual({
    signedIn: true,
    email: 'studio@example.com',
    features: [],
  });
  expect(await account.fetch('/v1/me', { credentials: 'omit', redirect: 'follow' })).toBe(denied);
  expect(await account.state()).toEqual({ signedIn: false, features: [] });
  await account.signOut();
  for (const [url, init] of fetch.mock.calls) {
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error' });
    expect(String(url)).toBe(
      'https://account.den-kit.app' + (init?.method === 'POST' ? '/auth/sign-out' : '/v1/me'),
    );
  }
  expect(fetch.mock.calls.at(-1)?.[1]?.method).toBe('POST');
  for (const path of [
    'https://example.com/v1/me',
    '//example.com/v1/me',
    '/auth/token',
    '/v1/%2e%2e/auth/token',
    '/v1/..%2fauth/token',
  ])
    await expect(account.fetch(path)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('does not present a failed check or sign-out as a signed-out account', async () => {
  const { account, fetch } = setup();
  fetch.mockResolvedValue(new Response(null, { status: 503 }));
  await expect(account.state()).rejects.toThrow();
  await expect(account.signOut()).rejects.toThrow();
});
