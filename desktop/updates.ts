// In-app updates with electron-updater: downloaded in the background, installed
// when den-kit quits or when the person chooses Restart now (see docs/usage.md).
import type { UpdateStatus } from './page/api.ts';

/** The part of electron-updater's AppUpdater that den-kit uses. */
export interface AppUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  on(event: string, listener: (value?: unknown) => void): unknown;
  checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null | undefined>;
  quitAndInstall(isSilent?: boolean, forceRunAfter?: boolean): void;
}
/** Electron's Squirrel.Mac updater. electron-updater reports a download before Squirrel has staged it. */
export interface NativeUpdaterLike {
  on(event: 'update-downloaded', listener: () => void): unknown;
}
type Timer = ReturnType<typeof setTimeout>;
interface Timers {
  after(ms: number, run: () => void): Timer;
  every(ms: number, run: () => void): Timer;
  clear(timer: Timer): void;
}
const SYSTEM_TIMERS: Timers = {
  after: (ms, run) => setTimeout(run, ms),
  every: (ms, run) => setInterval(run, ms),
  clear: timer => clearTimeout(timer),
};
export interface UpdatesOptions {
  updater: AppUpdaterLike | null;
  native: NativeUpdaterLike | null;
  /** `move` when updates need the app in the Applications folder, `off` when updates are not used. */
  disabled?: 'off' | 'move';
  /** Whether Restart now reopens den-kit after installing. Isolated checks pass false so it never opens outside their profile. */
  relaunch?: boolean;
  onChange?: (status: UpdateStatus) => void;
  firstCheckMs?: number;
  intervalMs?: number;
  timers?: Timers;
}

export const UPDATE_CHECK_FAILED = 'den-kit could not check for updates. It will try again later.';
export const UPDATE_DOWNLOAD_FAILED =
  'The update could not be downloaded. den-kit will try again later.';

// The updater's events carry no request ID. After a timeout the original operation
// can still finish, so keep listening to it instead of starting a second one.
type Active = UpdateStatus & { state: 'checking' | 'downloading' | 'preparing' };
type State = UpdateStatus | { state: 'stalled'; operation: Active };
const active = (status: State): status is Active =>
  status.state === 'checking' || status.state === 'downloading' || status.state === 'preparing';
const waitMs = { checking: 60_000, downloading: 5 * 60_000, preparing: 5 * 60_000 };

const versionOf = (value: unknown) =>
  typeof (value as { version?: unknown })?.version === 'string'
    ? (value as { version: string }).version
    : '';

/** Downloads updates in the background, installs them on a normal quit, and offers an explicit restart. */
export class DesktopUpdates {
  #status: State;
  readonly #options: UpdatesOptions;
  #timers: Timer[] = [];
  #requestId = 0;
  #checking?: { done: Promise<void>; finish(): void };
  #deadline?: Timer;
  #disposed = false;

  constructor(options: UpdatesOptions) {
    this.#options = options;
    this.#status = {
      state: options.disabled ?? (options.updater ? 'idle' : 'off'),
    };
  }

  get status(): UpdateStatus {
    if (this.#status.state === 'downloading')
      return { ...this.#status, percent: Math.floor(this.#status.percent) };
    if (this.#status.state !== 'stalled') return this.#status;
    const step = this.#status.operation.state;
    const what = {
      checking: 'Checking for updates',
      downloading: 'Downloading the update',
      preparing: 'Preparing the update',
    }[step];
    return {
      state: 'error',
      message: `${what} timed out. It may still finish. Quit and reopen den-kit to try again later.`,
      retry: false,
    };
  }
  get #operation() {
    return this.#status.state === 'stalled' ? this.#status.operation : this.#status;
  }
  get enabled() {
    return !!this.#updater && !this.#options.disabled;
  }
  get #updater() {
    return this.#options.updater;
  }

  start() {
    const updater = this.#updater;
    if (!this.enabled || !updater) return;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    // Read only by quitAndInstall (Restart now). An ordinary quit installs the staged update without reopening den-kit.
    updater.autoRunAppAfterInstall = this.#options.relaunch ?? true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on('checking-for-update', () => this.#set({ state: 'checking' }));
    updater.on('update-not-available', () => this.#set({ state: 'current' }));
    updater.on('update-available', info =>
      this.#set({ state: 'downloading', version: versionOf(info), percent: 0 }),
    );
    updater.on('download-progress', progress => {
      const current = this.#operation;
      if (current.state !== 'downloading') return;
      // Even a fraction of a percent is progress on a slow connection.
      const percent = Number((progress as { percent?: unknown })?.percent);
      if (Number.isFinite(percent) && percent > current.percent && current.percent < 100)
        this.#set({ ...current, percent: Math.min(100, percent) });
    });
    updater.on('update-downloaded', info =>
      this.#set({
        state: this.#options.native ? 'preparing' : 'ready',
        version: versionOf(info) || this.#version(),
      }),
    );
    // Restarting is only safe once Squirrel.Mac has staged the update; until then quitAndInstall waits indefinitely.
    this.#options.native?.on('update-downloaded', () => {
      if (this.#status.state !== 'ready') this.#set({ state: 'ready', version: this.#version() });
    });
    updater.on('error', error => this.#failed(error));
    const timers = this.#options.timers ?? SYSTEM_TIMERS;
    this.#timers.push(timers.after(this.#options.firstCheckMs ?? 15_000, () => void this.check()));
    this.#timers.push(
      timers.every(this.#options.intervalMs ?? 6 * 60 * 60_000, () => void this.check()),
    );
  }

  /** Checks once; a download in progress or a staged update is left alone. */
  async check(): Promise<UpdateStatus> {
    const updater = this.#updater;
    if (
      this.#disposed ||
      !this.enabled ||
      !updater ||
      ['downloading', 'preparing', 'stalled', 'ready', 'move'].includes(this.#status.state)
    )
      return this.status;
    if (!this.#checking) {
      let finish!: () => void;
      const done = new Promise<void>(resolve => {
        finish = resolve;
      });
      this.#checking = { done, finish };
      this.#set({ state: 'checking' });
      void this.#request(updater, ++this.#requestId);
    }
    await this.#checking?.done;
    return this.status;
  }

  async #request(updater: AppUpdaterLike, id: number) {
    try {
      const result = await updater.checkForUpdates();
      // The download is a separate promise, even with autoDownload enabled.
      if (result?.downloadPromise) await result.downloadPromise;
      if (id === this.#requestId && this.#operation.state === 'checking') this.#failed(null);
    } catch (error) {
      // A failure may have already been reported through the updater's error event.
      if (id === this.#requestId && active(this.#operation)) this.#failed(error);
    }
  }

  /** Quits and installs the staged update. `prepare` saves the work first; quitting must be allowed afterwards. */
  async install(prepare: () => Promise<void>) {
    if (this.#status.state !== 'ready' || !this.#updater)
      throw new Error('The update is not ready to install yet.');
    await prepare();
    if (this.#options.native) this.#updater.quitAndInstall();
    else this.#updater.quitAndInstall(true, this.#options.relaunch ?? true);
  }

  dispose() {
    this.#disposed = true;
    this.#checking?.finish();
    this.#checking = undefined;
    const timers = this.#options.timers ?? SYSTEM_TIMERS;
    for (const timer of this.#timers.splice(0)) timers.clear(timer);
    if (this.#deadline !== undefined) timers.clear(this.#deadline);
  }

  #version() {
    const current = this.#operation;
    return 'version' in current ? current.version : '';
  }

  #failed(error: unknown) {
    if (this.#status.state === 'ready') return; // A staged update still installs on quit.
    const text = error instanceof Error ? error.message : String(error);
    if (this.#options.native && /read-only volume/i.test(text)) {
      this.#set({ state: 'move' });
      return;
    }
    this.#set({
      state: 'error',
      message:
        this.#operation.state === 'preparing'
          ? 'The update could not be prepared. Try checking for updates again later.'
          : this.#operation.state === 'downloading'
            ? UPDATE_DOWNLOAD_FAILED
            : UPDATE_CHECK_FAILED,
    });
  }

  #set(status: State) {
    if (this.#disposed || this.#status.state === 'ready') return;
    const timers = this.#options.timers ?? SYSTEM_TIMERS;
    if (this.#deadline !== undefined) timers.clear(this.#deadline);
    this.#deadline = undefined;
    this.#status = status;
    if (status.state !== 'checking') {
      this.#checking?.finish();
      this.#checking = undefined;
    }
    if (active(status)) {
      this.#deadline = timers.after(waitMs[status.state], () => {
        if (this.#status === status) this.#set({ state: 'stalled', operation: status });
      });
    }
    this.#options.onChange?.(this.status);
  }
}
