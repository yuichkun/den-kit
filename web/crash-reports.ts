// The browser editor's crash reports, sent to Sentry only while the person allows them. A
// deployment names its Sentry project with a DSN and its environment there, such as `staging`
// (web/deployment.ts); one without has no crash reports.
//
// Nothing of Sentry loads before the person allows crash reports. Once they do, Sentry's browser
// SDK takes the page's errors nobody caught; what a report holds and what is taken out of it is in
// consent/crash-report.ts. Turning crash reports off stops the sending at once: Sentry stays
// loaded until the page closes and sends nothing. A report that could not be sent is not kept.
//
// A window that den-kit did not start in (a second tab) is not told when the person changes the
// answer in the window den-kit runs in. So the answer den-kit keeps is read again as each report
// is made, and a report goes only while that answer allows it too.
import type { BrowserOptions } from '@sentry/browser';
import {
  DATA_COLLECTION,
  PAGE_INTEGRATIONS,
  crashRelease,
  gate,
  scrub,
  type Redaction,
} from '../consent/crash-report.ts';

/** What den-kit uses of Sentry's browser SDK (web/sentry.ts), loaded only once crash reports are allowed. */
export type SentryBrowser = Pick<typeof import('@sentry/browser'), 'init' | 'makeFetchTransport'>;

export interface WebCrashReportsOptions {
  dsn: string;
  /** The name the deployment gives its environment in Sentry (consent/settings.ts). */
  environment: string;
  /** den-kit's version; a page that does not say it names no release. */
  version: string | undefined;
  /** The texts to take out of every report, read when a report is made. */
  redactions: () => readonly Redaction[];
  /** Loads Sentry's browser SDK. */
  sentry: () => Promise<SentryBrowser>;
  /** Whether the answer den-kit keeps allows crash reports, read when a report is made. */
  kept: () => Promise<boolean>;
}

type Allowed = Pick<WebCrashReportsOptions, 'kept'> & {
  /** Whether this page was last told that crash reports are allowed. */
  allowed: () => boolean;
};

/** Whether a report may go now. While the kept answer cannot be read, none does. */
async function mayGo(o: Allowed): Promise<boolean> {
  try {
    return o.allowed() && (await o.kept()) && o.allowed();
  } catch {
    return false;
  }
}

/** The options Sentry starts with in the page. */
export function pageOptions(
  sentry: SentryBrowser,
  o: Pick<WebCrashReportsOptions, 'dsn' | 'environment' | 'version' | 'redactions'> & Allowed,
): BrowserOptions {
  return {
    dsn: o.dsn,
    environment: o.environment,
    release: o.version === undefined ? undefined : crashRelease(o.version),
    integrations: defaults => defaults.filter(i => PAGE_INTEGRATIONS.has(i.name)),
    transport: gate(sentry.makeFetchTransport, o.allowed),
    dataCollection: DATA_COLLECTION,
    sendClientReports: false,
    beforeBreadcrumb: () => null,
    beforeSend: async event => ((await mayGo(o)) ? scrub(event, o.redactions()) : null),
  };
}

/**
 * Crash reports that follow the person's answer: the result is called with whether they are allowed, once
 * the answer is read and with each change. Sentry starts the first time they are.
 */
export function webCrashReports(o: WebCrashReportsOptions): (on: boolean) => void {
  let allowed = false;
  let started: Promise<void> | null = null;
  return on => {
    allowed = on;
    if (!on) return;
    // Crash reports never stop den-kit: Sentry that cannot load or start takes nothing.
    started ??= o
      .sentry()
      .then(sentry => void sentry.init(pageOptions(sentry, { ...o, allowed: () => allowed })))
      .catch(() => undefined);
  };
}
