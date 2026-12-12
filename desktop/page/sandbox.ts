// The Sandbox interface (src/host) in the desktop app's page: each work's origin is
// the app's local server under the work's own host name (sandbox/desktop.ts), on
// the port the page itself comes from.
import type { Sandbox } from '../../src/host/index.ts';
import type { DesktopAPI } from './api.ts';

/** Where a work's files are served under its origin (sandbox/desktop.ts FILES_PATH). */
const FILES_PATH = '/__den-kit/files/';

export function desktopSandbox(shell: Pick<DesktopAPI, 'sandbox' | 'onSandboxRefused'>): Sandbox {
  const labels = new Map<string, string>();
  const label = (work: string) => {
    let value = labels.get(work);
    if (!value) {
      value = crypto.randomUUID();
      labels.set(work, value);
    }
    return value;
  };
  const origin = (work: string) => `http://${label(work)}.localhost:${location.port}`;
  return {
    async open(work, settings) {
      await shell.sandbox({
        op: 'open',
        work: label(work),
        settings: {
          origins: settings.origins,
          devices: settings.devices,
          files: settings.files,
          build: settings.build,
        },
      });
    },
    close(work) {
      void shell.sandbox({ op: 'close', work: label(work) }).catch(() => undefined);
    },
    origin,
    fileUrl: (work, path) =>
      `${origin(work)}${FILES_PATH}${path.split('/').map(encodeURIComponent).join('/')}`,
    onRefused: listener =>
      shell.onSandboxRefused(report => {
        for (const [work, id] of labels)
          if (id === report.work) {
            listener({ ...report, work });
            break;
          }
      }),
  };
}
