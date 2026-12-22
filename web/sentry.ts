// The parts of Sentry's browser SDK that the browser editor uses (web/crash-reports.ts). The page
// loads them through this file, which names them one by one, so that the build leaves the rest of
// the SDK out.
export { init, makeFetchTransport } from '@sentry/browser';
