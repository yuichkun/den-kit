// Settings and sharing use the same sign-in, independently of AI and update checks.
import { shallowReactive } from 'vue';
import type { AccountSession } from '../host/index.ts';
import { settingsError, withTimeout } from './settings-presentation.ts';

type Action = 'check' | 'sign-in' | 'sign-out' | 'cancel';

export function accountSettings(account: AccountSession) {
  const view = shallowReactive({
    info: null as Awaited<ReturnType<AccountSession['state']>> | null,
    pending: null as Action | null,
    error: '',
    run,
  });
  let request = 0;
  async function run(action: Action, returnTo: 'settings' | 'share' = 'settings') {
    if (action === 'cancel' ? view.pending !== 'sign-in' : view.pending) return;
    const id = ++request;
    view.pending = action;
    view.error = '';
    try {
      if (action === 'sign-out' || action === 'cancel') {
        await withTimeout(account.signOut());
        view.info = { signedIn: false, features: [] };
        return;
      }
      if (action === 'sign-in') await account.signIn(returnTo);
      if (id !== request) return; // Canceled while waiting for the browser.
      view.pending = 'check';
      view.info = await withTimeout(account.state(), 10000);
    } catch (error) {
      if (id !== request) return;
      if (view.pending === 'check' || action === 'cancel') {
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
