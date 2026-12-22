// The page of test/desktop/crash-app.ts: it starts crash reports as den-kit's page does once the
// person's answer allows them (desktop/page/main.ts), under the environment den-kit's preload gives
// it: at start when the address says so, and later through window.startCrashReports.
import type { DesktopAPI } from '../../desktop/page/api.ts';
import { startCrashReports } from '../../desktop/page/crash-reports.ts';

const { runtime } = (window as unknown as { denKitShell: DesktopAPI }).denKitShell;
const start = () => startCrashReports(runtime.data!.crashReports!.environment);

if (new URLSearchParams(location.search).has('allowed')) void start();
Object.assign(window, {
  startCrashReports: start,
  /** An error nobody catches, thrown from the page's own code. */
  throwInPage: (message: string) =>
    setTimeout(() => {
      throw new Error(message);
    }),
});
