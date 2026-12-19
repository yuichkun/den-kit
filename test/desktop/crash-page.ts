// The page of test/desktop/crash-app.ts: it starts crash reports as den-kit's page does once the
// person's answer allows them (desktop/page/main.ts): at start when the address says so, and
// later through window.startCrashReports.
import { startCrashReports } from '../../desktop/page/crash-reports.ts';

if (new URLSearchParams(location.search).has('allowed')) void startCrashReports();
Object.assign(window, {
  startCrashReports,
  /** An error nobody catches, thrown from the page's own code. */
  throwInPage: (message: string) =>
    setTimeout(() => {
      throw new Error(message);
    }),
});
