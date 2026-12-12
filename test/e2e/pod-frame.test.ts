// Exercise the actual frame and message channel. A locked disk must be
// reported before loading the third-party runtime or touching storage.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openKit, startHarness } from './harness.ts';

void test(
  'a failed project frame keeps the reason and recovery step, then releases the frame',
  { timeout: 60_000 },
  async () => {
    const h = await startHarness({ bridge: false });
    try {
      const { page } = await openKit(h, { start: false });
      const downloads: string[] = [];
      await page.route('https://rt.browserpod.io/**', route => {
        downloads.push(route.request().url());
        return route.abort();
      });
      const result = await page.evaluate(async () => {
        const path = '/web/framed-workspace.ts';
        const { framedWorkspace } = (await import(
          /* @vite-ignore */ path
        )) as typeof import('../../web/framed-workspace.ts');
        const work = 'locked';
        const count = () => document.querySelectorAll('iframe').length;
        const before = count();
        const attempt = async () => {
          try {
            const host = await framedWorkspace.create(work);
            host.dispose?.();
            return null;
          } catch (error) {
            const { name, message, fix } = error as Error & { fix?: string };
            return { name, message, fix, frames: count() - before };
          }
        };
        const locked = await navigator.locks.request('den-kit:browserpod:' + work, attempt);
        return { locked, afterRelease: await attempt() };
      });
      assert.deepEqual(result.locked, {
        name: 'PodUnavailable',
        message: 'This work is open in another window.',
        fix: 'Close that window and try again.',
        frames: 0,
      });
      assert.deepEqual(result.afterRelease, {
        name: 'PodUnavailable',
        message: 'The BrowserPod runtime could not be loaded.',
        fix: 'Check the network connection and try again.',
        frames: 0,
      });
      assert.equal(downloads.length, 1);
    } finally {
      await h.close();
    }
  },
);
