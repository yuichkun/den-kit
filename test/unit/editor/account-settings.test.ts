import { expect, it, vi } from 'vite-plus/test';
import { accountSettings } from '../../../src/editor/account-settings.ts';
import type { AccountSession } from '../../../src/host/index.ts';

const signedOut = { signedIn: false, features: [] };
const signedIn = { signedIn: true, email: 'studio@example.com', features: [] };
function host(): AccountSession {
  return {
    state: vi.fn(async () => signedOut),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    fetch: vi.fn(),
  };
}

it('checks only on demand and allows retry after an unavailable account', async () => {
  const account = host();
  vi.mocked(account.state).mockRejectedValueOnce(new Error('Internal failure'));
  const view = accountSettings(account);
  expect(account.state).not.toHaveBeenCalled();
  await view.run('check');
  expect(view.info).toBeNull();
  expect(view.error).toMatch(/try again/i);
  expect(view.error).not.toContain('Internal failure');
  await view.run('check');
  expect(view.info).toEqual(signedOut);
  expect(view.error).toBe('');
  expect(account.signIn).not.toHaveBeenCalled();
});

it('keeps the pending sign-in across reopening Settings and ignores late results after cancel', async () => {
  const account = host();
  let fail!: (error: Error) => void;
  vi.mocked(account.signIn).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  const view = accountSettings(account);
  await view.run('check');
  const pending = view.run('sign-in');
  await view.run('check');
  expect(view.pending).toBe('sign-in');
  expect(account.state).toHaveBeenCalledTimes(1);
  await view.run('cancel');
  expect(account.signOut).toHaveBeenCalledTimes(1);
  expect(view.info).toEqual(signedOut);
  vi.mocked(account.state).mockResolvedValueOnce(signedIn);
  await view.run('sign-in');
  fail(new Error('Sign-in timed out'));
  await pending;
  expect(view.pending).toBeNull();
  expect(view.error).toBe('');
  expect(view.info).toEqual(signedIn);
});

it('keeps sign-in and sign-out available after failures and clears the email on sign-out', async () => {
  const account = host();
  const view = accountSettings(account);
  await view.run('check');
  vi.mocked(account.signIn).mockRejectedValueOnce(new Error('Sign-in timed out'));
  await view.run('sign-in');
  expect(view.error).toMatch(/timed out/i);
  expect(view.info).toEqual(signedOut);
  vi.mocked(account.state).mockResolvedValueOnce(signedIn);
  await view.run('sign-in');
  expect(view.error).toBe('');
  vi.mocked(account.signOut).mockRejectedValueOnce(new Error('Offline'));
  await view.run('sign-out');
  expect(view.error).toMatch(/sign-out/i);
  expect(view.info).toEqual(signedIn);
  await view.run('sign-out');
  expect(view.error).toBe('');
  expect(view.info).toEqual(signedOut);
});

it('shows a signed-out account and how to check a data change that could not be confirmed', async () => {
  const account = host();
  vi.mocked(account.state).mockResolvedValueOnce(signedIn);
  vi.mocked(account.signOut).mockResolvedValueOnce('data-unsaved');
  const changed = vi.fn();
  const view = accountSettings(account, changed);
  await view.run('check');
  await view.run('sign-out');
  expect(view.info).toEqual(signedOut);
  expect(view.error).toMatch(/sign in again.*settings.*data/i);
  expect(changed).toHaveBeenCalledExactlyOnceWith('out');
});

it('tells a sign-in with what it was started from, also after the page was left for it, and a sign-out', async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  try {
    const account = host();
    const changed = vi.fn();
    const view = accountSettings(account, changed);
    // A check is no sign-in.
    vi.mocked(account.state).mockResolvedValueOnce(signedIn);
    await view.run('check');
    expect(changed).not.toHaveBeenCalled();

    vi.mocked(account.state).mockResolvedValueOnce(signedIn);
    await view.run('sign-in', 'share');
    expect(changed).toHaveBeenCalledExactlyOnceWith('in', 'share');
    await view.run('sign-out');
    expect(changed).toHaveBeenLastCalledWith('out');
    expect(changed).toHaveBeenCalledTimes(2);

    // In a browser the sign-in leaves the page: the page that opens after it finds the person signed in.
    vi.mocked(account.signIn).mockImplementationOnce(() => new Promise(() => {}));
    void view.run('sign-in');
    const told = vi.fn();
    const next = accountSettings(account, told);
    vi.mocked(account.state).mockResolvedValueOnce(signedIn);
    await next.run('check');
    expect(told).toHaveBeenCalledExactlyOnceWith('in', 'settings');
    await next.run('check');
    expect(told).toHaveBeenCalledOnce();

    // A sign-in that did not sign the person in is not told.
    const failed = vi.fn();
    const third = accountSettings(account, failed);
    await third.run('sign-in');
    expect(failed).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['sign-in', 'sign-out'] as const)(
  'checks the real account after an unanswered %s',
  async action => {
    vi.useFakeTimers();
    try {
      const account = host();
      const view = accountSettings(account);
      let finish!: () => void;
      vi.mocked(action === 'sign-in' ? account.signIn : account.signOut).mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          }),
      );
      vi.mocked(account.state).mockResolvedValueOnce(action === 'sign-in' ? signedOut : signedIn);
      await view.run('check');
      const pending = view.run(action);
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      await pending;
      expect(view).toMatchObject({
        info: null,
        pending: null,
        error: expect.stringMatching(/timed out/i),
      });
      await view.run('check');
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(view).toMatchObject({ info: signedOut, pending: null, error: '' });
      expect(account.state).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);
