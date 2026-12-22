// The parts of Sentry's main-process SDK that den-kit uses (desktop/crash-reports.ts). The app
// loads them through this file, which names them one by one, so that the build leaves the rest of
// the SDK out.
export {
  init,
  IPCMode,
  makeElectronTransport,
  makeElectronOfflineTransport,
} from '@sentry/electron/main';
