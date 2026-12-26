// The desktop app's crash reports, sent to Sentry only while the person allows them. A release names
// its Sentry project with a DSN and its environment there, such as `production`
// (consent/settings.ts); a build without them has no crash reports.
//
// When the person allowed crash reports, Sentry starts in the main process before the app is ready, so
// that the crash reporter watches every process the app starts; when they allow them later, it starts
// then, and native crashes of the processes already running are reported from the next launch. Sentry
// takes errors nobody caught in the main process and in den-kit's page (which hands them over through
// the preload), and native crashes of the app's processes with their crash dumps. What a report holds
// and what is taken out of it is in consent/crash-report.ts; crash dumps go as they are. Turning crash
// reports off stops all sending at once, reports waiting to be sent included. A launch without them
// starts no Sentry and removes what an earlier launch left: crash dumps and reports waiting to be sent.
//
// This file holds what can be checked without Electron; desktop/main.ts gives it Sentry, and
// desktop/page/crash-reports.ts starts Sentry in the page.
import type { ElectronMainOptions } from '@sentry/electron/main';
import { allowsCrashes, allowsCrashesAtStartup, readKept } from '../consent/answers.ts';
import { DATA_COLLECTION, gate, scrub, type Redaction } from '../consent/crash-report.ts';

/** Before the page checks the account, a saved account yes alone cannot start reporting.
 * Once the page is running, both its current permission and the kept answer must allow it. */
export class CrashPermission {
  private saved: 'off' | 'account' | 'on' = 'off';
  /** Undefined while a new page is starting. */
  page: boolean | undefined;

  kept(record: string | null) {
    const answer = readKept(record);
    this.saved = allowsCrashesAtStartup(answer) ? 'on' : allowsCrashes(answer) ? 'account' : 'off';
  }

  readonly allowed = () => this.saved !== 'off' && (this.page ?? this.saved === 'on');
}

/** The main process's parts of Sentry that are kept: errors and crashes, and what it takes to read them. */
export const MAIN_INTEGRATIONS: ReadonlySet<string> = new Set([
  'SentryMinidump', // native crashes of the app's processes, with their crash dumps
  'ChildProcess', // a GPU or utility process that crashed
  'OnUncaughtException',
  'OnUnhandledRejection',
  'ElectronContext', // den-kit's version, Electron's and the CPU type
  'GpuContext',
  'Context', // the OS, the CPU and the memory size
  'EventFilters',
  'LinkedErrors',
  'NormalizePaths', // paths inside the app instead of where it is installed
]);

/** What den-kit uses of Sentry's main-process SDK (desktop/sentry-main.ts), loaded only once crash reports are allowed. */
export type SentryMain = Pick<
  typeof import('@sentry/electron/main'),
  'init' | 'IPCMode' | 'makeElectronTransport' | 'makeElectronOfflineTransport'
>;

export interface CrashReportsOptions {
  dsn: string;
  /** The name the release gives its environment in Sentry (consent/settings.ts). */
  environment: string;
  /** crashRelease() of den-kit's version. */
  release: string;
  /** Whether the person allows crash reports now. */
  allowed: () => boolean;
  /** The texts to take out of every report, read when a report is made. */
  redactions: () => readonly Redaction[];
  /** Loads Sentry's main-process SDK. */
  sentry: () => Promise<SentryMain>;
  /** Removes the crash dumps and the reports waiting to be sent that a launch left. */
  clear(): void;
}

/** The options Sentry starts with in the main process. */
export function mainOptions(
  sentry: SentryMain,
  o: Omit<CrashReportsOptions, 'sentry' | 'clear'>,
): ElectronMainOptions {
  return {
    dsn: o.dsn,
    environment: o.environment,
    release: o.release,
    // The page hands its reports over through den-kit's preload: no protocol and no preload of Sentry's own.
    ipcMode: sentry.IPCMode.Classic,
    getSessions: () => [],
    integrations: defaults => defaults.filter(i => MAIN_INTEGRATIONS.has(i.name)),
    // No tracing, so no span streaming either.
    traceLifecycle: 'static',
    // Reports waiting to be sent go through the gate too, so turning crash reports off drops them.
    transport: sentry.makeElectronOfflineTransport(gate(sentry.makeElectronTransport, o.allowed)),
    dataCollection: DATA_COLLECTION,
    // Sentry does not take the computer's name.
    includeServerName: false,
    sendClientReports: false,
    beforeBreadcrumb: () => null,
    beforeSend: event => (o.allowed() ? scrub(event, o.redactions()) : null),
  };
}

/** Crash reports for one launch of the app, following the person's answer. */
export class CrashReports {
  private readonly options: CrashReportsOptions;
  private started: Promise<void> | null = null;

  constructor(options: CrashReportsOptions) {
    this.options = options;
  }

  /** At launch: Sentry starts when the person allows crash reports; otherwise what an earlier launch left goes. */
  async launch() {
    if (this.options.allowed()) return this.follow();
    try {
      this.options.clear();
    } catch {
      /* what could not be removed stays until a later launch; nothing sends it */
    }
  }

  /** After the person's answer changed: Sentry starts the first time crash reports are allowed. Turning them off needs nothing more, since gate() and beforeSend send nothing then. */
  async follow() {
    if (!this.options.allowed()) return;
    // Crash reports never stop den-kit: Sentry that cannot start sends nothing.
    this.started ??= this.options
      .sentry()
      .then(sentry => sentry.init(mainOptions(sentry, this.options)))
      .then(
        () => undefined,
        () => undefined,
      );
    await this.started;
  }
}
