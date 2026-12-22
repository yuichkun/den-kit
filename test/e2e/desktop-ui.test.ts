import { instrumentSession } from '../fakes/instrument-session.ts';
// Exercise the desktop renderer with a native API stand-in and the real Vue UI.
// No Electron instance, external account, or BrowserPod service is used here.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DesktopInfo } from '../../desktop/page/api.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { openKit, startHarness, type Harness } from './harness.ts';

const info = (overrides: Partial<DesktopInfo> = {}): DesktopInfo => ({
  version: '0.1.0',
  update: { state: 'off' },
  ...overrides,
});

describe('desktop interface', () => {
  let h: Harness;
  let fixture: Awaited<ReturnType<typeof instrumentSession>>;
  before(async () => {
    fixture = await instrumentSession();
    h = await startHarness({
      runtime: fixture.host,
      access: fixture.host.access,
      localBrowser: true,
    });
  });
  after(async () => {
    await h?.close();
    await fixture?.close();
  });

  it('shares the app window only after the eye is enabled and discards a capture stopped in flight', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      const requestsBefore = fixture.requests.length;
      const sharing = () =>
        page.evaluate(() => ({
          state: (window as any).__kit.screen.state.value.is,
          source: (window as any).__kit.screen.source,
          captures: (window as any).__desktopTest.captures.length,
        }));
      const tryPicture = () =>
        page.evaluate(async () => {
          try {
            await (window as any).__kit.screen.picture({ x: 0, y: 0, width: 80, height: 60 });
            return 'captured';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });
      assert.deepEqual(await sharing(), { state: 'off', source: null, captures: 0 });
      assert.equal(
        await page.locator('[data-testid=ai-screen]').getAttribute('aria-pressed'),
        'false',
      );
      assert.match(await tryPicture(), /not shared/i);
      assert.equal(
        (await sharing()).captures,
        0,
        'An off screen must not call the native capture API.',
      );

      await page.click('[data-testid=ai-screen]');
      assert.equal(
        await page.locator('[data-testid=ai-screen]').getAttribute('aria-pressed'),
        'true',
      );
      assert.deepEqual(await sharing(), { state: 'on', source: 'shell', captures: 0 });
      const picture = await page.evaluate(async () => {
        const image = await (window as any).__kit.screen.picture({
          x: 0,
          y: 0,
          width: 80,
          height: 60,
        });
        return {
          source: image.source,
          width: image.width,
          height: image.height,
          bytes: image.data.length,
        };
      });
      assert.equal(picture.source, 'shell');
      assert.equal(picture.width, 80);
      assert.equal(picture.height, 60);
      assert.ok(picture.bytes > 0);
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.captures), [
        { x: 0, y: 0, width: 80, height: 60 },
      ]);
      await page.click('[data-testid=ai-screen]');
      assert.deepEqual(await sharing(), { state: 'off', source: null, captures: 1 });
      assert.match(await tryPicture(), /not shared/i);
      assert.equal((await sharing()).captures, 1);

      await page.click('[data-testid=ai-screen]');
      await page.evaluate(() => {
        const fixture = (window as any).__desktopTest;
        fixture.holdCapture = true;
        void (window as any).__kit.screen.picture({ x: 0, y: 0, width: 80, height: 60 }).then(
          () => {
            fixture.captureResult = 'captured';
          },
          (error: unknown) => {
            fixture.captureResult = error instanceof Error ? error.message : String(error);
          },
        );
      });
      await page.waitForFunction(
        () => typeof (window as any).__desktopTest.finishCapture === 'function',
      );
      await page.click('[data-testid=ai-screen]');
      await page.evaluate(() => (window as any).__desktopTest.finishCapture());
      await page.waitForFunction(() => (window as any).__desktopTest.captureResult !== null);
      assert.match(
        await page.evaluate(() => (window as any).__desktopTest.captureResult),
        /not shared|stopped/i,
      );
      assert.deepEqual(await sharing(), { state: 'off', source: null, captures: 2 });
      assert.equal(
        fixture.requests.length,
        requestsBefore,
        'Toggling screen sharing must not send an AI request.',
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shows the version and checks for updates while the AI bridge is offline', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ update: { state: 'idle' } })),
    });
    try {
      await page.evaluate(() => (window as any).__kit.bridge.stop());
      await page.getByTestId('desktop-settings-open').click();
      await page.getByTestId('settings-updates').click();
      await page.getByText('den-kit 0.1.0', { exact: true }).waitFor();
      await page.getByTestId('desktop-update-check').click();
      await page.getByText('den-kit is up to date.', { exact: true }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shows pending checks, lets the person retry a stalled account and never offers a second update during staging', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ update: { state: 'idle' } })),
    });
    try {
      await page.clock.install();
      await page.evaluate(() => {
        const shell = window.denKitShell!;
        shell.account!.state = () => new Promise(() => {});
        shell.checkForUpdates = () => new Promise(() => {});
      });
      await page.getByTestId('desktop-settings-open').click();
      const settings = page.getByTestId('desktop-settings');
      const account = page.getByTestId('settings-account');
      await account.click();
      await settings.locator('.pane [role=status] .activity-indicator').waitFor();
      assert.doesNotMatch(await account.innerText(), /not signed in/i);
      await page.clock.fastForward(10_001);
      await settings
        .getByRole('alert')
        .filter({ hasText: /could not check your account/i })
        .waitFor();
      await page.evaluate(() => {
        window.denKitShell!.account!.state = async () => ({
          signedIn: true,
          features: [],
          email: 'studio@example.com',
        });
      });
      await settings.getByRole('button', { name: 'Try again' }).click();
      await settings.getByText(/signed in as studio@example.com/i).waitFor();
      await settings.getByTestId('settings-updates').click();
      const check = settings.getByTestId('desktop-update-check');
      await check.click();
      await settings.getByText('Checking for updates…').locator('.activity-indicator').waitFor();
      await page.clock.fastForward(90_001);
      await settings
        .getByRole('alert')
        .filter({ hasText: /updates could not be checked/i })
        .waitFor();
      await page.evaluate(() => {
        const shell = window.denKitShell!;
        shell.checkForUpdates = async () => {
          (window as any).__desktopTest.info.update = { state: 'preparing', version: '0.2.0' };
          return shell.info();
        };
      });
      await check.click();
      await settings
        .getByText(/preparing den-kit/i)
        .locator('.activity-indicator')
        .waitFor();
      await page.evaluate(() => {
        (window as any).__desktopTest.info.update = {
          state: 'error',
          message: 'Preparing the update timed out.',
          retry: false,
        };
      });
      await page.clock.fastForward(1501);
      await settings
        .getByRole('alert')
        .filter({ hasText: /preparing the update timed out/i })
        .waitFor();
      assert.equal(await check.count(), 0);
      assert.equal(await settings.getByTestId('desktop-update-install').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shows update progress and offers a restart only for a staged update', async () => {
    const commit = 'abcdef0123456789abcdef0123456789abcdef01';
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ update: { state: 'idle' } }), commit),
    });
    try {
      assert.equal(await page.locator('[data-testid=desktop-update-ready]').count(), 0);
      await page.click('[data-testid=desktop-settings-open]');
      await page.getByTestId('settings-updates').click();
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('checks for updates automatically'),
      );
      const build = page.getByTestId('app-version');
      assert.equal(await build.innerText(), 'den-kit 0.1.0 (abcdef01)');
      assert.equal(await build.getAttribute('title'), commit);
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
      assert.equal(await build.innerText(), 'den-kit 0.1.0 (abcdef01)');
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
      await page.getByTestId('settings-updates').click();
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('Applications folder'),
      );
      assert.equal(await page.getByTestId('app-version').innerText(), 'den-kit 0.1.0');
      assert.equal(await page.getByTestId('app-version').getAttribute('title'), null);
      assert.equal(await page.locator('[data-testid=desktop-update-check]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('offers reopening when the project builder remains running after a startup timeout', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      await page.evaluate(() => {
        const pod = (window as any).__kit.pod;
        pod.tools = { is: 'available', workspace: { kind: 'fake' } };
        pod.host = { kind: 'fake' };
        pod.builder = {
          name: 'builder',
          running: true,
          done: new Promise(() => undefined),
          output: () => '',
        };
        pod.status.value = {
          is: 'failed',
          message: 'The project builder did not start.',
          fix: 'Close and reopen den-kit, then try again.',
        };
      });
      await page.click('[data-testid=view-code]');
      await page.locator('[data-testid=code-view]').waitFor();
      assert.equal(await page.locator('[data-testid=pod-start]').count(), 0);
      assert.match(
        await page.locator('[data-testid=pod-fix]').innerText(),
        /Close and reopen den-kit/,
      );
      assert.equal(await page.evaluate(() => (window as any).__kit.pod.builder.running), true);
      assert.equal(await page.locator('[data-testid=code-diagnostics]').getAttribute('open'), null);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('offers to start the code tools only before they start, and to retry them once they fail', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      const status = (value: object) =>
        page.evaluate(value => {
          const pod = (window as any).__kit.pod;
          pod.tools = { is: 'available', workspace: { kind: 'fake' } };
          pod.status.value = value;
        }, value);
      const start = page.getByTestId('pod-start');
      await status({ is: 'off' });
      await page.click('[data-testid=view-code]');
      assert.equal(await start.innerText(), 'Start code tools');
      // A code part or the AI may have started them: a button offered now would go away by itself
      // as the start goes on, from under the click meant for it.
      await status({ is: 'booting', message: 'Loading code tools…' });
      assert.equal(await start.count(), 0);
      await status({
        is: 'unavailable',
        message: 'Code tools could not connect.',
        fix: 'Check your internet connection and reopen den-kit.',
      });
      assert.equal(await start.innerText(), 'Retry code tools');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
