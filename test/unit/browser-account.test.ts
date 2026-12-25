// Browser sign-in navigates the tab. All API calls go to the account service the deployment names, with cookies.
import { afterEach, expect, it, vi } from 'vite-plus/test';
import type { Account } from '../../src/host/index.ts';
import { isAbsent } from '../../src/host/part.ts';
import { accountReturn, browserAccount } from '../../web/account.ts';

const service = 'https://account.test';

afterEach(() => vi.unstubAllGlobals());

function setup(origin = 'https://page.test', shares: string | null = null) {
  const href = origin + '/?work=one#patch';
  const assign = vi.fn<(url: URL) => void>();
  vi.stubGlobal('location', { href, origin, assign });
  const page = new EventTarget();
  vi.stubGlobal('window', Object.assign(page, { top: page }));
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const leave = vi.fn(async () => true);
  const account = browserAccount(service, shares, leave) as Account;
  return { account, assign, leave, fetch, href };
}

it('offers no account when the deployment names no account service', () => {
  expect(isAbsent(browserAccount(null, null, async () => true))).toBe(true);
});

it.each([undefined, 'share'] as const)(
  'saves the work, preserves the page URL and consumes the return flag once (%s)',
  async target => {
    const { account, assign, leave, fetch, href } = setup();
    leave.mockResolvedValueOnce(false);
    await account.signIn();
    expect(assign).not.toHaveBeenCalled();
    const pending = account.signIn(target);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    const url = assign.mock.calls[0][0];
    expect(url.origin + url.pathname).toBe(service + '/auth/sign-in');
    expect(fetch).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pageshow'));
    await pending;
    location.href = url.searchParams.get('return_to')!;
    vi.stubGlobal('history', {
      replaceState: (_: unknown, title: string, page: URL) => {
        location.href = page.href;
      },
    });
    expect(accountReturn()).toBe(target ?? 'settings');
    expect(location.href).toBe(href);
    expect(accountReturn()).toBeNull();
  },
);

it.each([
  { shares: null, origin: 'https://other-page.test' },
  { shares: 'https://links.test', origin: 'https://links.test' },
])(
  'opens a share on $origin without access to the editor tab when the deployment names $shares for share links',
  async ({ shares, origin }) => {
    const { account } = setup('https://other-page.test', shares);
    const open = vi.fn();
    window.open = open;
    const id = 'a123456789bc';
    expect(account.shareUrl(id)).toBe(origin + '/s/' + id);
    await account.openShare(id);
    expect(open).toHaveBeenCalledWith(account.shareUrl(id), '_blank', 'noopener,noreferrer');
    for (const bad of ['https://other.example/', '../settings', id + '?x', 'A123456789bc', '']) {
      await expect(account.openShare(bad)).rejects.toThrow('Invalid share ID');
    }
    expect(open).toHaveBeenCalledOnce();
  },
);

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
    expect(String(url)).toBe(service + (init?.method === 'POST' ? '/auth/sign-out' : '/v1/me'));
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
