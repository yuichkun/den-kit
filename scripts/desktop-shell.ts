import type { Page } from 'playwright';
import type { DesktopInfo } from '../desktop/page/api.ts';

/**
 * Waits until the desktop shell reports a matching state. Playwright's waitForFunction does not await an async
 * predicate (the pending promise counts as true), so the asynchronous info() call is polled from Node instead.
 */
export async function waitForShell(
  page: Page,
  matches: (info: DesktopInfo) => boolean,
  { timeout = 60000, interval = 500 } = {},
): Promise<DesktopInfo> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const info = await page.evaluate(() => window.denKitShell!.info());
    if (matches(info)) return info;
    if (Date.now() >= deadline) {
      const last = {
        update: info.update,
      };
      throw new Error(
        `den-kit did not reach the expected state within ${timeout} ms. Last state: ${JSON.stringify(last)}`,
      );
    }
    await new Promise(resolve => setTimeout(resolve, interval));
  }
}

interface PartFrame {
  readonly detached: boolean;
  readonly url: string;
  isDestroyed(): boolean;
  executeJavaScript(code: string): Promise<unknown>;
}

/** Passed to ElectronApplication.evaluate, so this runs entirely inside Electron. */
export async function readPublishedPart(
  {
    BrowserWindow,
  }: {
    BrowserWindow: {
      getAllWindows(): Array<{ webContents: { mainFrame: { framesInSubtree: PartFrame[] } } }>;
    };
  },
  {
    element,
    part,
    port,
    deadline,
  }: { element: string; part: string; port: number; deadline: number },
) {
  const frames = BrowserWindow.getAllWindows().flatMap(
    w => w.webContents.mainFrame.framesInSubtree,
  );
  const frame = frames.find(f => {
    if (f.isDestroyed() || f.detached || !f.url.startsWith('http:')) return false;
    const url = new URL(f.url);
    return (
      /^[a-z0-9-]+\.localhost$/.test(url.hostname) &&
      url.port === String(port) &&
      url.searchParams.get('part') === part &&
      url.searchParams.get('el') === element
    );
  });
  if (!frame) return null;
  // Electron can leave executeJavaScript pending forever if a build
  // retires this frame between the request and the reply. Retry only
  // detached frames, with the original deadline for the entire check.
  const gone = () => frame.isDestroyed() || frame.detached;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const read = frame.executeJavaScript(`({
        node: typeof window.require,
        shell: typeof window.denKitShell,
        shape: document.querySelector('svg path')?.getAttribute('d') ?? null,
        value: document.getElementById('desktop-knob')?.textContent ?? null,
        mode: document.getElementById('desktop-knob')?.dataset.mode ?? null
      })`) as Promise<{
      node: string;
      shell: string;
      shape: string | null;
      value: string | null;
      mode: string | null;
    }>;
    const withdrawn = new Promise<null>((resolve, reject) => {
      timer = setInterval(() => {
        if (gone()) resolve(null);
        else if (Date.now() >= deadline)
          reject(Error('Timed out reading the frame for ' + element));
      }, 100);
    });
    const result = await Promise.race([read, withdrawn]);
    return gone() ? null : result;
  } catch (error) {
    if (gone()) return null;
    throw error;
  } finally {
    clearInterval(timer);
  }
}
