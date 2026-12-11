// Exercise the desktop renderer with a native API stand-in and the real Vue UI.
// No Electron instance, external account, or BrowserPod service is used here.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DesktopInfo } from '../../desktop/page/api.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { openKit, startHarness, type Harness } from './harness.ts';

const info = (overrides: Partial<DesktopInfo> = {}): DesktopInfo => ({
  version: '0.1.0',
  podConfigured: true,
  update: { state: 'off' },
  ...overrides,
});

describe('desktop interface', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h?.close();
  });

  it('shows update progress and offers a restart only for a staged update', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ update: { state: 'idle' } })),
    });
    try {
      assert.equal(await page.locator('[data-testid=desktop-update-ready]').count(), 0);
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('checks for updates automatically'),
      );
      await page.click('[data-testid=desktop-update-check]');
      await page.waitForFunction(() =>
        document.querySelector('[data-testid=desktop-update]')?.textContent?.includes('up to date'),
      );
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);

      await page.evaluate(() => {
        (window as any).__desktopTest.info.update = {
          state: 'downloading',
          version: '0.2.0',
          percent: 40,
        };
      });
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('Downloading den-kit 0.2.0… 40%'),
      );
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-update-check]').count(), 0);

      // The toolbar learns about a staged update from the native event, not by polling.
      await page.getByRole('button', { name: 'Close settings' }).click();
      await page.evaluate(() => {
        (window as any).__desktopTest.info.update = { state: 'ready', version: '0.2.0' };
        window.dispatchEvent(new Event('den-kit:update'));
      });
      await page.locator('[data-testid=desktop-update-ready]').waitFor();
      await page.click('[data-testid=desktop-update-ready]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('den-kit 0.2.0 is ready'),
      );
      assert.match(
        await page.locator('[data-testid=desktop-settings]').innerText(),
        /Your work is saved before den-kit restarts/,
      );

      await page.waitForFunction(
        () =>
          !(document.querySelector('[data-testid=desktop-update-install]') as HTMLButtonElement)
            ?.disabled,
      );
      await page.click('[data-testid=desktop-update-install]');
      await page.waitForFunction(() =>
        (window as any).__desktopTest.calls.includes('installUpdate'),
      );
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.calls), [
        'checkForUpdates',
        'installUpdate',
      ]);
      assert.doesNotMatch(
        await page.locator('[data-testid=desktop-settings]').innerText(),
        /GitHub|Squirrel|latest-mac|zip|Escentier/i,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('asks for the Applications folder instead of offering update checks that cannot install', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ update: { state: 'move' } })),
    });
    try {
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('Applications folder'),
      );
      assert.equal(await page.locator('[data-testid=desktop-update-check]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('offers reopening instead of a retry after a live preview startup timeout', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      await page.evaluate(() => {
        const pod = (window as any).__kit.pod;
        pod.factory.kind = 'fake';
        pod.host = { kind: 'fake' };
        pod.dev = {
          name: 'dev',
          running: true,
          done: new Promise(() => undefined),
          output: () => '',
        };
        pod.state.value = 'failed';
        pod.message.value = 'The project preview did not become ready in time.';
        pod.fix.value = 'Close and reopen den-kit, then try again.';
      });
      await page.click('[data-testid=view-project]');
      await page.locator('[data-testid=project-view]').waitFor();
      assert.equal(await page.locator('[data-testid=pod-start]').count(), 0);
      assert.match(
        await page.locator('[data-testid=pod-fix]').innerText(),
        /Close and reopen den-kit/,
      );
      assert.equal(await page.evaluate(() => (window as any).__kit.pod.dev.running), true);
      assert.equal(
        await page.locator('[data-testid=project-diagnostics]').getAttribute('open'),
        null,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
