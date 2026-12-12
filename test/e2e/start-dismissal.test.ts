// Cancelling a new work keeps the editor where it was; starting one opens Patch.
import { instrumentSession } from '../fakes/instrument-session.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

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

describe('dismissing the start screen', () => {
  for (const view of ['patch', 'play', 'edit'] as const) {
    for (const aiShown of [true, false]) {
      it(`keeps ${view}, the work and the ${aiShown ? 'shown' : 'hidden'} AI panel`, async () => {
        const { page, errors } = await openKit(h);
        try {
          await waitCompiled(page);
          if (view !== 'patch') await page.keyboard.press('Control+Alt+KeyE');
          if (view === 'edit') await page.keyboard.press('Control+KeyE');
          if (!aiShown) await page.keyboard.press('Control+KeyJ');
          const selector =
            view === 'patch' ? '[data-testid=patch-view]' : `[data-testid=plugin-${view}].active`;
          await page.locator(selector).waitFor();
          const before = await page.evaluate(() => {
            const k = (window as any).__kit;
            return { doc: k.doc.value, history: k.history.size };
          });
          await page.keyboard.press('Control+Alt+KeyN');
          await page.locator('[data-testid=start-screen]').waitFor();
          await page.keyboard.press('Escape');
          await page.locator('[data-testid=start-screen]').waitFor({ state: 'detached' });
          assert.ok(await page.locator(selector).isVisible(), `kept ${view}`);
          assert.equal(await page.locator('[data-testid=ai-dock]').isVisible(), aiShown);
          assert.deepEqual(
            await page.evaluate(() => {
              const k = (window as any).__kit;
              return { doc: k.doc.value, history: k.history.size };
            }),
            before,
          );
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  }

  for (const request of [false, true]) {
    it(`starts a work in Patch${request ? ' and opens the AI panel for a request' : ''}`, async () => {
      const { page, errors } = await openKit(h);
      try {
        await waitCompiled(page);
        await page.keyboard.press('Control+KeyE');
        await page.locator('[data-testid=plugin-edit].active').waitFor();
        await page.keyboard.press('Control+KeyJ');
        await page.locator('[data-testid=ai-dock]').waitFor({ state: 'hidden' });
        await page.keyboard.press('Control+Alt+KeyN');
        await page.locator('[data-testid=start-screen]').waitFor();
        if (request) {
          await page.waitForFunction(() => (window as any).__kit.llm.ready);
          await page.locator('[data-testid=start-describe]').fill('build a bass');
          await page.keyboard.press('Enter');
          await page.locator('[data-testid=ai-result][data-status=applied]').waitFor();
          assert.equal(
            await page.locator('[data-testid=ai-result] .ask').textContent(),
            'build a bass',
          );
        } else {
          await page.locator('[data-card=empty]').click();
          assert.deepEqual(
            await page.evaluate(() => Object.keys((window as any).__kit.doc.value.nodes).sort()),
            ['in1', 'out1'],
          );
        }
        await page.locator('[data-testid=start-screen]').waitFor({ state: 'detached' });
        assert.ok(await page.locator('[data-testid=patch-view]').isVisible());
        assert.equal(await page.locator('[data-testid=ai-dock]').isVisible(), request);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }
});
