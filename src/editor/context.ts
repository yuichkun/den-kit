// How components reach the editing session: provided by App.vue, read with useSession;
// useKeys names a shortcut with the host's names of the keys (src/host/keys.ts).
import { inject, type InjectionKey } from 'vue';
import type { Shortcut } from '../host/keys.ts';
import type { KitSession } from './session.ts';

export const SESSION: InjectionKey<KitSession> = Symbol('den-kit-session');
export function useSession(): KitSession {
  const session = inject(SESSION);
  if (!session) throw new Error('den-kit session is not provided');
  return session;
}

/** Names a shortcut, spelled as in src/host/keys.ts ('mod+alt+E'), as the person's keyboard does. */
export function useKeys(): (shortcut: Shortcut) => string {
  const keys = useSession().keys;
  return shortcut => keys.name(shortcut);
}
