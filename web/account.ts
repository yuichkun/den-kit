// The browser sends the account service's HttpOnly cookie. Only a top-level
// navigation leaves the editor, with the current page as the return address.
import { accountState, accountUrl } from '../account.ts';
import type { Absent, Account } from '../src/host/index.ts';
import { absent } from '../src/host/part.ts';
import { shareUrl } from '../src/host/share.ts';

const returnFlag = 'account-return';
export function accountReturn() {
  const url = new URL(location.href);
  const target = url.searchParams.get(returnFlag);
  if (target === null) return null;
  url.searchParams.delete(returnFlag);
  history.replaceState(history.state, '', url);
  return target === 'share' || target === 'feedback' ? target : 'settings';
}

/**
 * The account at the service the deployment names, or absent when it names none. Its share links
 * open the origin the deployment names for them, or the editor's own when it names none.
 */
export function browserAccount(
  api: string | null,
  shares: string | null,
  beforeLeave: () => Promise<boolean>,
): Account | Absent {
  if (!api) return absent();
  const link = (id: unknown) => shareUrl(shares ?? location.origin, id);
  const request = (url: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.delete('authorization');
    return fetch(url, { ...init, headers, credentials: 'include', redirect: 'error' });
  };

  let cancel: (() => void) | undefined;
  return {
    async state() {
      return accountState(await request(accountUrl(api, '/v1/me')));
    },
    async signIn(returnTo = 'settings') {
      if (window.top !== window || cancel) throw Error('Cannot start sign-in.');
      let canceled = false;
      cancel = () => {
        canceled = true;
      };
      try {
        if (!(await beforeLeave()) || canceled) return;
        const page = new URL(location.href);
        page.searchParams.set(returnFlag, returnTo);
        const signIn = new URL('/auth/sign-in', api);
        signIn.searchParams.set('return_to', page.href);
        location.assign(signIn);
        // A normal return loads the editor again. Back can restore this document.
        await new Promise<void>(resolve => {
          const finish = () => {
            window.removeEventListener('pageshow', finish);
            resolve();
          };
          cancel = finish;
          window.addEventListener('pageshow', finish);
        });
      } finally {
        cancel = undefined;
      }
    },
    async signOut() {
      if (cancel) return cancel();
      const response = await request(new URL('/auth/sign-out', api), { method: 'POST' });
      if (response.status !== 204 && response.status !== 401) throw Error('Could not sign out.');
    },
    async fetch(path, init) {
      return request(accountUrl(api, path), init);
    },
    shareUrl: link,
    async openShare(id) {
      window.open(link(id), '_blank', 'noopener,noreferrer');
    },
  };
}
