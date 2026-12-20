// The part of Sentry's renderer SDK that den-kit's page uses (desktop/page/crash-reports.ts). The
// page loads it through this file, which names it, so that the build leaves the rest of the SDK out.
export { init } from '@sentry/electron/renderer';
