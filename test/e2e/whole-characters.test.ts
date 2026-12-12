// Text with emoji in the page: a name cut at its limit keeps whole characters,
// and half of a character already in a work (a lone surrogate, as works saved
// before kept) does not stop the plugin from being looked over, by the AI's
// look or by ✓ Check.
import { instrumentSession } from '../fakes/instrument-session.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({ runtime: fixture.host, localBrowser: true });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

describe('whole characters', () => {
  it('a control label with half a character: the look and ✓ Check still see the plugin', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => {
      const r = k.commit([
        {
          op: 'addNode',
          node: {
            id: 'kdrum',
            type: 'ui.knob',
            pos: { x: -300, y: 0 },
            panel: { x: 40, y: 40, w: 120, h: 140 },
          },
        },
        // As a work saved before kept it: half of an emoji in the middle of the label.
        { op: 'setLabel', node: 'kdrum', label: 'Gendang \ud83e 低音' },
      ]);
      if (!r.ok) throw r.error;
    });
    const seen = await page.evaluate(async () => {
      const r = await (window as any).__kit.look({ picture: true });
      return { png: r.png?.length ?? 0, issues: r.issues.length };
    });
    assert.ok(seen.png > 0, 'the look has a picture of the plugin');
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Control+Alt+KeyK');
    await page.waitForSelector('[data-testid=plugin-checks]');
    const toasts: string[] = await kit(page, k => k.toasts.value.map((t: any) => t.text));
    assert.ok(!toasts.some(t => /Could not check/.test(t)), JSON.stringify(toasts));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('the name taken from a request on the start screen keeps whole characters', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    await page.waitForSelector('[data-testid=start-screen]');
    // The 40th place falls inside the emoji.
    await page.fill(
      '[data-testid=start-describe]',
      `${'Buat bunyi gendang yang kuat dan padat '}🥁 dengan reverb`,
    );
    await page.click('[data-card=empty]');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    assert.equal(await kit(page, k => k.doc.value.name), 'Buat bunyi gendang yang kuat dan padat ');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
