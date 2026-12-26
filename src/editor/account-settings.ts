// Settings, sharing and feedback use the same sign-in, independently of AI and update checks.
import { shallowReactive } from 'vue';
import { withDeadline } from '../work/deadline.ts';
import type { AccountSession } from '../host/index.ts';
import { settingsError, withTimeout } from './settings-presentation.ts';

type Action = 'check' | 'sign-in' | 'sign-out' | 'cancel';
type From = 'settings' | 'share' | 'feedback';

/**
 * What a sign-in was started from, kept until a check finds the person signed in: in a browser the sign-in
 * leaves the page, and the page that opens after it makes that check.
 */
const STARTED_FROM = 'den-kit:sign-in-from';
const startedFrom = (): From | null => {
  try {
    const from = sessionStorage.getItem(STARTED_FROM);
    return from === 'settings' || from === 'share' || from === 'feedback' ? from : null;
  } catch {
    return null;
  }
};
const keepStartedFrom = (from: From | null) => {
  try {
    if (from) sessionStorage.setItem(STARTED_FROM, from);
    else sessionStorage.removeItem(STARTED_FROM);
  } catch {
    /* the sign-in is not told apart from a check */
  }
};

/**
 * `changed` is told when the person has signed in from den-kit, with what they started it from, and when
 * they have signed out.
 */
export function accountSettings(
  account: AccountSession,
  changed?: (state: 'in' | 'out', from?: From) => void,
) {
  const view = shallowReactive({
    info: null as Awaited<ReturnType<AccountSession['state']>> | null,
    pending: null as Action | null,
    error: '',
    run,
  });
  let request = 0;
  async function run(action: Action, returnTo: From = 'settings') {
    if (action === 'cancel' ? view.pending !== 'sign-in' : view.pending) return;
    const id = ++request;
    view.pending = action;
    view.error = '';
    try {
      if (action === 'sign-out' || action === 'cancel') {
        keepStartedFrom(null);
        const result = await withDeadline(90_000, () => account.signOut());
        view.info = { signedIn: false, features: [] };
        if (result === 'data-unsaved')
          view.error =
            'You signed out, but your data settings may not have reached your account. Sign in again and check Settings → Data.';
        if (action === 'sign-out') changed?.('out');
        return;
      }
      if (action === 'sign-in') {
        keepStartedFrom(returnTo);
        // Leave room for the browser sign-in and the host's final account check.
        await withDeadline(4 * 60_000, () => account.signIn(returnTo));
      }
      if (id !== request) return; // Canceled while waiting for the browser.
      view.pending = 'check';
      view.info = await withTimeout(account.state(), 10000);
      const from = startedFrom();
      keepStartedFrom(null);
      if (from && view.info.signedIn) changed?.('in', from);
    } catch (error) {
      if (id !== request) return;
      if (error instanceof Error && error.name === 'TimeoutError' && view.pending !== 'check') {
        view.info = null;
        view.error = 'The account request timed out. Try again to check whether it finished.';
      } else if (view.pending === 'check' || action === 'cancel') {
        view.info = null;
        view.error = 'Could not check your account. Check your connection and try again.';
      } else {
        view.error = settingsError(error, action === 'sign-in' ? 'sign-in' : 'sign-out');
      }
    } finally {
      if (id === request) view.pending = null;
    }
  }
  return view;
}
