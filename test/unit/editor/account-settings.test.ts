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
