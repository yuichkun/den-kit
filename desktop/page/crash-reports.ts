// Crash reports in the desktop app's page (desktop/crash-reports.ts): once the person allows them,
// Sentry's renderer SDK takes the page's errors nobody caught and hands them to the main process
// through den-kit's preload; the main process takes out of them what consent/crash-report.ts says and
// sends them only while the person allows crash reports. Nothing of Sentry loads before.
import { DATA_COLLECTION, PAGE_INTEGRATIONS } from '../../consent/crash-report.ts';

let started: Promise<void> | null = null;

/**
 * Starts Sentry in the page, once, with the name the release gives its environment in Sentry
 * (consent/settings.ts); it stays until the page closes, and turning crash reports off stops the
 * sending in the main process.
 */
export function startCrashReports(environment: string): Promise<void> {
  // Crash reports never stop den-kit: Sentry that cannot start takes nothing.
  started ??= import('./sentry.ts')
    .then(sentry =>
      sentry.init({
        environment,
        integrations: defaults => defaults.filter(i => PAGE_INTEGRATIONS.has(i.name)),
        dataCollection: DATA_COLLECTION,
        beforeBreadcrumb: () => null,
      }),
    )
    .catch(() => undefined);
  return started;
}
