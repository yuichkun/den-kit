// How Settings presents app updates.
import type { UpdateStatus } from '../host/index.ts';
export interface SettingsInfo {
  version: string;
  update?: UpdateStatus;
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

export type SettingsAction = 'load' | 'update-check' | 'update-install';
export function settingsError(_error: unknown, action: SettingsAction): string {
  if (action === 'update-check') return 'Updates could not be checked. Try again later.';
  if (action === 'update-install') {
    return 'The update could not be installed now. It installs the next time you quit den-kit.';
  }
  return 'Settings are unavailable. Close this window and try again.';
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
