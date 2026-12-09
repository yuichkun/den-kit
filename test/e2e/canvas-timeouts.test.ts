// Canvas startup and drawing have separate deadlines. Previews leave a failed canvas blank.
// The plugin editor keeps the reason the work stopped.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { openKit, startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

it('draws the start screen previews on a slow CPU when their workers take time to start', async () => {
  const page = await h.browser.newPage();
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    // Make startup exceed a frame's deadline even on a fast test machine.
    await page.context().route('**/canvas.worker.ts?worker_file*', async route => {
      await new Promise(resolve => setTimeout(resolve, 2300));
      await route.continue();
    });
    await page.goto(h.url, { waitUntil: 'domcontentloaded' });
    const previews = page.getByTestId('start-screen');
    const canvases = previews.locator('[data-canvas-state]');
    await canvases.first().waitFor();
    await page.waitForTimeout(6000);
    assert.equal(await previews.getByTestId('canvas-error').count(), 0);
    await previews.locator('[data-canvas-state=loading]').first().waitFor({ state: 'detached' });
    const states = await canvases.evaluateAll(els =>
      els.map(el => el.getAttribute('data-canvas-state')),
    );
    assert.ok(
      states.length > 0 && states.every(state => state === 'drawn'),
      JSON.stringify(states),
    );
  } finally {
    await page.close();
  }
});

it('leaves a failed preview blank after it has drawn, including when its code is reloaded', async () => {
  const { page } = await openKit(h, { startScreen: true, start: false });
  const box = page.getByTestId('start-screen').locator('[data-canvas-state]').first();
  await box.and(page.locator('[data-canvas-state=drawn]')).waitFor();
  await box.locator('canvas').evaluate(async canvas => {
    const runtime = '/src/screen/canvas-runtime.ts';
    const { CANVAS_RUNNERS } = await import(runtime);
    CANVAS_RUNNERS.get(canvas).setCode('await new Promise(() => {}); export default () => {};', {});
  });
  await box.and(page.locator('[data-canvas-state=error]')).waitFor();
  assert.equal(
    await box.getAttribute('data-canvas-error'),
    'Stopped: the code took longer than 10 s to load.',
  );
  assert.equal(await box.getByTestId('canvas-error').count(), 0);
  assert.equal(await box.locator('canvas').isVisible(), false);
  await page.close();
});

it('shows the load timeout and the frame timeout separately in the plugin editor', async () => {
  const { page } = await openKit(h);
  await page.keyboard.press('Control+Alt+KeyE');
  await page.getByTestId('plugin-view').waitFor();
  const started = Date.now();
  await page.evaluate(() =>
    (window as any).__kit.commit([
      {
        op: 'addElement',
        element: {
          id: 'loading',
          kind: 'canvas',
          code: 'await new Promise(() => {}); export default () => {};',
          rect: { x: 0, y: 0, w: 100, h: 80 },
        },
      },
      {
        op: 'addElement',
        element: {
          id: 'drawing',
          kind: 'canvas',
          code: 'export default () => { while (true) {} };',
          rect: { x: 120, y: 0, w: 100, h: 80 },
        },
      },
    ]),
  );
  const drawError = page.locator('[data-element=drawing]').getByTestId('canvas-error');
  const loadError = page.locator('[data-element=loading]').getByTestId('canvas-error');
  await drawError.waitFor({ timeout: 6000 });
  assert.ok(Date.now() - started >= 1500);
  assert.match(await drawError.innerText(), /one frame took longer than 1\.5 s/);
  assert.equal(await loadError.count(), 0);
  await loadError.waitFor({ timeout: 12000 });
  assert.ok(Date.now() - started >= 10000);
  assert.equal(await loadError.innerText(), 'Stopped: the code took longer than 10 s to load.');
  await page.close();
});
