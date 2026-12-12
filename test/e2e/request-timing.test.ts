import { it } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.ts';

it('records created items when they enter view without a subsequent AI update', async () => {
  const h = await startHarness({ bridge: false, localBrowser: true });
  try {
    const page = await h.browser.newPage();
    const url = h.url + 'timing.html';
    await page.route(url, route =>
      route.fulfill({
        contentType: 'text/html',
        body: '<div data-testid="workspace"><div data-testid="patch-view" style="width:200px;overflow:hidden"><div data-node="existing">Out</div></div></div>',
      }),
    );
    await page.goto(url);
    const marks = await page.evaluate(async () => {
      const { RequestTiming } = await import('/src/ai/request-timing.ts' as string);
      const events: string[] = [];
      const recording = new RequestTiming(
        'request',
        performance.now(),
        (row: { event: string }) => events.push(row.event),
        'patch',
      );
      const workspace = document.querySelector('[data-testid=workspace]')!;
      const patch = document.querySelector('[data-testid=patch-view]')!;
      const frames = async () => {
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      };
      recording.edit(['echo', 'mix']);
      const wrapper = document.createElement('div');
      wrapper.style.visibility = 'hidden';
      wrapper.innerHTML = '<div data-node="echo">Delay</div>';
      patch.append(wrapper);
      await frames();
      const hidden = [...events];
      wrapper.style.visibility = 'visible';
      await frames();
      const visible = [...events];
      workspace.innerHTML =
        '<div data-testid="plugin-view" style="overflow:hidden;width:200px"><div data-widget="mix" style="transform:translateX(220px)">Mix</div></div>';
      await frames();
      const clipped = [...events];
      workspace.querySelector<HTMLElement>('[data-widget]')!.style.transform = 'none';
      await frames();
      const switched = [...events];
      recording.finish('applied');
      await frames();
      const finalEdit: string[] = [];
      const last = new RequestTiming(
        'last',
        performance.now(),
        (row: { event: string }) => finalEdit.push(row.event),
        'plugin',
      );
      last.edit(['gain']);
      last.finish('applied');
      await new Promise(requestAnimationFrame);
      workspace.querySelector('[data-testid=plugin-view]')!.innerHTML =
        '<div data-widget="gain">Gain</div>';
      await new Promise(resolve => setTimeout(resolve, 450));
      workspace.innerHTML = '<div data-testid="patch-view"><div data-node="gain">Gain</div></div>';
      await frames();
      return { hidden, visible, clipped, switched, events, finalEdit };
    });
    assert.deepEqual(marks.hidden, ['submit', 'edit.applied']);
    assert.deepEqual(marks.visible, [...marks.hidden, 'frame.node']);
    assert.deepEqual(marks.clipped, marks.visible);
    assert.deepEqual(marks.switched, [...marks.visible, 'frame.control']);
    assert.deepEqual(marks.events, [...marks.switched, 'complete', 'summary']);
    assert.deepEqual(marks.finalEdit, [
      'submit',
      'edit.applied',
      'complete',
      'frame.control',
      'summary',
    ]);
  } finally {
    await h.close();
  }
});
