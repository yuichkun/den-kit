// The browser editor's crash reports, sent to Sentry only while the person allows them. A
// deployment names its Sentry project with a DSN (web/deployment.ts); one without has no crash
// reports.
//
// Nothing of Sentry loads before the person allows crash reports. Once they do, Sentry's browser
// SDK takes the page's errors nobody caught; what a report holds and what is taken out of it is in
// consent/crash-report.ts. Turning crash reports off stops the sending at once: Sentry stays
// loaded until the page closes and sends nothing. A report that could not be sent is not kept.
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
  /** den-kit's version; a page that does not say it names no release. */
  version: string | undefined;
  /** The texts to take out of every report, read when a report is made. */
  redactions: () => readonly Redaction[];
  /** Loads Sentry's browser SDK. */
  sentry: () => Promise<SentryBrowser>;
}

/** The options Sentry starts with in the page. */
export function pageOptions(
  sentry: SentryBrowser,
  o: Pick<WebCrashReportsOptions, 'dsn' | 'version' | 'redactions'> & { allowed: () => boolean },
): BrowserOptions {
  return {
    dsn: o.dsn,
    release: o.version === undefined ? undefined : crashRelease(o.version),
    integrations: defaults => defaults.filter(i => PAGE_INTEGRATIONS.has(i.name)),
    transport: gate(sentry.makeFetchTransport, o.allowed),
    dataCollection: DATA_COLLECTION,
    sendClientReports: false,
    beforeBreadcrumb: () => null,
    beforeSend: event => (o.allowed() ? scrub(event, o.redactions()) : null),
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
