// What den-kit's Settings say and offer about the AI's settings and account and about
// updates, from what the host reports (src/host). Pure functions, unit-tested in Node.
import type { AccessInfo, AIModel, AISettingsInfo, AISpeed, AIWay } from '../host/ai.ts';
import type { UpdateStatus } from '../host/index.ts';

/**
 * The AI settings and connections the host offers. App updates and version are
 * provided separately by the desktop lifecycle.
 */
export interface SettingsInfo {
  ai: AISettingsInfo | null;
  access: AccessInfo | null;
}

/** The model, effort and speed wait while a change is being saved, or while the AI is not ready. A running request does not hold them. */
export function settingsLocked(info: SettingsInfo, busy: boolean) {
  return busy || !info.ai || info.ai.runtime.state !== 'ok';
}

/** Whether a way is connected, and how, in words: signed in, a key saved, on, or what went wrong. */
export function wayStatus(way: AIWay): { text: string; tone: 'on' | 'off' | 'warn' } {
  const { state } = way;
  if (state.is === 'error') return { text: state.message, tone: 'warn' };
  if (state.is === 'turning-on')
    return { text: state.step === 'waiting' ? 'Waiting for setup…' : 'Connecting…', tone: 'off' };
  if (state.is === 'on') {
    if (state.setupError) return { text: state.setupError, tone: 'warn' };
    if (way.kind === 'key') return { text: 'Key saved', tone: 'on' };
    if (way.kind === 'local') return { text: 'On', tone: 'on' };
    return { text: way.account ? 'Signed in as ' + way.account : 'Signed in', tone: 'on' };
  }
  if (way.kind === 'key') return { text: 'No key yet', tone: 'off' };
  if (way.kind === 'local') return { text: 'Off', tone: 'off' };
  return { text: 'Not signed in', tone: 'off' };
}

/** What a way uses when it is in use, in one line: model, effort and speed. */
export function choiceText(choice: AIWay['choice']): string {
  if (!choice) return '';
  return [
    choice.model,
    choice.effort && effortLabel(choice.effort),
    choice.speed && choice.speed + ' replies',
  ]
    .filter(Boolean)
    .join(' · ');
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
      return { text: update.message, check: update.retry !== false, install: false };
  }
}

export type SettingsAction =
  | 'load'
  | 'settings'
  | 'access'
  | 'sign-in'
  | 'sign-out'
  | 'usage'
  | 'reconnect'
  | 'update-check'
  | 'update-install';
export function settingsError(error: unknown, action: SettingsAction): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (action === 'settings') {
    if (/finish the current AI request/i.test(detail))
      return 'Wait for the current AI request to finish, then save your settings.';
    if (/complete or cancel sign-in/i.test(detail))
      return 'Complete or cancel sign-in before changing settings.';
    if (/invalid model|select a model/i.test(detail)) return 'Choose a model from the list.';
    if (/reasoning effort/i.test(detail))
      return 'Choose a reasoning effort supported by this model.';
    if (/speed/i.test(detail)) return 'Choose a speed this model offers.';
    return 'Settings could not be saved. Try again.';
  }
  if (action === 'access') return 'The connection could not be changed. Try again.';
  if (action === 'sign-in') {
    if (/timed? out|timeout/i.test(detail)) return 'Sign-in timed out. Try signing in again.';
    if (/confirm|account.*read/i.test(detail))
      return 'Your account could not be confirmed. Try signing in again.';
    if (/browser/i.test(detail)) return 'The sign-in page could not be opened. Try again.';
    return 'Sign-in could not be completed. Try again.';
  }
  if (action === 'sign-out') return 'Sign-out could not be completed. Try again.';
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
