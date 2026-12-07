// What den-kit's Settings say and offer about the AI's settings and account and about
// updates, from what the host reports (src/host). Pure functions, unit-tested in Node.
import type { AIAccountInfo, AIModel, AISettingsInfo, AISpeed, CodexStatus } from '../host/ai.ts';
import type { UpdateStatus } from '../host/index.ts';

/**
 * What Settings show: the AI's settings and the person's account with its provider (each null when the
 * host does not let the person manage it here, or there is nothing to choose now), the version and updates.
 */
export interface SettingsInfo {
  ai: AISettingsInfo | null;
  account: AIAccountInfo | null;
  version: string;
  update?: UpdateStatus;
}

export const signInPending = (login: AIAccountInfo['login']) =>
  ['starting', 'waiting', 'checking', 'canceling'].includes(login);

/** An OpenAI API key as a person pastes it; the host checks it again. */
export const looksLikeKey = (value: string) => /^sk-[A-Za-z0-9_-]{16,400}$/.test(value.trim());

/**
 * What the key section offers: a field to enter a key while the person is not signed in and no sign-in
 * runs, and removing the key while one is in use; null hides the section.
 */
export function keyActions(
  info: Pick<AIAccountInfo, 'login' | 'codex' | 'signedIn' | 'key'>,
): { enter: boolean; remove: boolean } | null {
  if (signInPending(info.login) || info.signedIn) return null;
  if (info.key) return { enter: false, remove: true };
  return info.codex.state === 'login' ? { enter: true, remove: false } : null;
}

export function accountStatus(
  state: CodexStatus['state'],
  login: AIAccountInfo['login'],
  signedIn = false,
): string {
  if (login === 'starting') return 'Starting sign-in…';
  if (login === 'waiting') return 'Waiting for sign-in';
  if (login === 'checking') return 'Confirming your account…';
  if (login === 'canceling') return 'Canceling sign-in…';
  switch (state) {
    case 'ok':
      return signedIn ? 'Signed in' : 'Not signed in';
    case 'login':
      return 'Not signed in';
    case 'starting':
      return 'Connecting to ChatGPT…';
    case 'off':
      return 'AI is turned off';
    case 'error':
      return 'Could not connect to ChatGPT. Try again.';
  }
}

/** Recovery stays available after every terminal state, including a failed refresh. */
export function accountActions(info: Pick<AIAccountInfo, 'login' | 'codex' | 'signedIn' | 'key'>) {
  const pending = signInPending(info.login);
  const available = info.codex.state === 'ok' || info.codex.state === 'login';
  return {
    signIn: !pending && available && !info.signedIn && !info.key,
    cancel: pending,
    signOut: !pending && available && info.signedIn,
    reconnect: !pending && (info.codex.state === 'error' || info.codex.state === 'off'),
  };
}

/** The AI settings wait while there is nothing to choose, the AI starts or answers a request, or sign-in runs. */
export function settingsLocked(info: Pick<SettingsInfo, 'ai' | 'account'>, busy: boolean) {
  return (
    busy ||
    !info.ai ||
    info.ai.aiBusy ||
    info.ai.codex.state === 'starting' ||
    (!!info.account && signInPending(info.account.login))
  );
}

/** What the Updates section says and offers; null hides it (development and isolated checks). */
export function updatePresentation(
  update: UpdateStatus | undefined,
): { text: string; check: boolean; install: boolean } | null {
  switch (update?.state) {
    case undefined:
    case 'off':
      return null;
    case 'move':
      return {
        text: 'To receive updates, move den-kit to your Applications folder and open it from there.',
        check: false,
        install: false,
      };
    case 'idle':
      return { text: 'den-kit checks for updates automatically.', check: true, install: false };
    case 'checking':
      return { text: 'Checking for updates…', check: false, install: false };
    case 'current':
      return { text: 'den-kit is up to date.', check: true, install: false };
    case 'downloading':
      return {
        text: `Downloading den-kit ${update.version}… ${update.percent}%`,
        check: false,
        install: false,
      };
    case 'preparing':
      return { text: `Preparing den-kit ${update.version}…`, check: false, install: false };
    case 'ready':
      return {
        text: `den-kit ${update.version} is ready. It installs the next time you quit den-kit, or you can restart now.`,
        check: false,
        install: true,
      };
    case 'error':
      return { text: update.message, check: true, install: false };
  }
}

export type SettingsAction =
  | 'load'
  | 'settings'
  | 'sign-in'
  | 'sign-out'
  | 'key'
  | 'key-remove'
  | 'usage'
  | 'reconnect'
  | 'update-check'
  | 'update-install';
export function settingsError(error: unknown, action: SettingsAction): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (action === 'settings') {
    if (/finish the current AI request/i.test(detail))
      return 'Wait for the current AI request to finish, then save your settings.';
    if (/complete or cancel ChatGPT sign-in/i.test(detail))
      return 'Complete or cancel sign-in before changing settings.';
    if (/invalid model|select a model/i.test(detail)) return 'Choose a model from the list.';
    if (/reasoning effort/i.test(detail))
      return 'Choose a reasoning effort supported by this model.';
    if (/speed/i.test(detail)) return 'Choose a speed this model offers.';
    return 'Settings could not be saved. Try again.';
  }
  if (action === 'sign-in') {
    if (/timed? out|timeout/i.test(detail)) return 'Sign-in timed out. Try signing in again.';
    if (/confirm|account.*read/i.test(detail))
      return 'Your account could not be confirmed. Try signing in again.';
    if (/browser/i.test(detail)) return 'The sign-in page could not be opened. Try again.';
    return 'Sign-in could not be completed. Try again.';
  }
  if (action === 'sign-out') return 'Sign-out could not be completed. Try again.';
  if (action === 'key') {
    if (/invalid API key/i.test(detail))
      return 'That does not look like an OpenAI API key. Paste the whole key, starting with sk-.';
    if (/finish the current AI request/i.test(detail))
      return 'Wait for the current AI request to finish, then enter the key.';
    return 'The key could not be saved. Try again.';
  }
  if (action === 'key-remove') return 'The key could not be removed. Try again.';
  if (action === 'usage') return 'The usage page could not be opened. Try again.';
  if (action === 'reconnect') return 'AI could not reconnect. Try again, or restart den-kit.';
  if (action === 'update-check') return 'Updates could not be checked. Try again later.';
  if (action === 'update-install') {
    if (/finish the current AI request/i.test(detail))
      return 'Wait for the current AI request to finish, then restart.';
    return 'The update could not be installed now. It installs the next time you quit den-kit.';
  }
  return 'Settings are unavailable. Close this window and try again.';
}

/**
 * The Speed setting for a model ('' is the default model): the speeds the model offers, the one to
 * show (the person's choice when the model offers it, otherwise the standard speed, '') and whether
 * to show the setting (some model offers a speed besides the standard one).
 */
export function speedChoice(
  models: AIModel[],
  model: string,
  chosen: string,
): { show: boolean; speeds: AISpeed[]; value: string } {
  const speeds = models.find(m => (model ? m.id === model : m.isDefault))?.speeds ?? [];
  return {
    show: models.some(m => m.speeds.length > 0),
    speeds,
    value: speeds.some(s => s.id === chosen) ? chosen : '',
  };
}

export function effortLabel(value: string): string {
  if (value === 'xhigh') return 'Extra high';
  if (value === 'max') return 'Maximum';
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** A host request that never leaves Settings loading indefinitely. */
export async function withTimeout<T>(operation: Promise<T>, timeoutMs = 90000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('The operation timed out. Try again.')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
