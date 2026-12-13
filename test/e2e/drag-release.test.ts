// A drag on a knob or a slider ends when the pointer is let go, also when the page never
// hears the release: the next move with the button up, or the browser taking the pointer
// capture away, ends it. A wheel notch in the middle of a drag stays part of the drag, so the
// control is not rebuilt under the pointer.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CDPSession, Locator, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

async function centre(target: Locator) {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Press, drag up, and leave the page without the release: then move with no button held. */
async function dragWithoutRelease(cdp: CDPSession, at: { x: number; y: number }) {
  const mouse = (type: string, y: number, buttons: number, extra: object = {}) =>
    cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y, buttons, ...extra } as any);
  await mouse('mouseMoved', at.y, 0);
  await mouse('mousePressed', at.y, 1, { button: 'left', clickCount: 1 });
  for (let k = 1; k <= 6; k++) await mouse('mouseMoved', at.y - k * 5, 1, { button: 'left' });
  // The release is lost: the next move comes with no button held.
  await mouse('mouseMoved', at.y - 30, 0);
}
/** Move up and down over the control with no button held. */
async function hover(cdp: CDPSession, at: { x: number; y: number }) {
  for (let k = 0; k < 6; k++)
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: at.x,
      y: at.y - 40 + k * 15,
      buttons: 0,
    } as any);
}

/** The plugin screen with a knob for the cutoff; returns its document id and its element. */
async function pluginKnob(page: Page) {
  await page.locator('.vue-flow__node[data-id="cut1"] header').click();
  await page.click('[data-expose="hz"]');
  const id: string = await kit(
    page,
    k => Object.values<any>(k.doc.value.nodes).find((n: any) => n.type === 'ui.knob')?.id,
  );
  assert.ok(id);
  await waitCompiled(page);
  await page.click('[data-testid=view-plugin]');
  const widget = page.locator(`[data-widget="${id}"] dk-knob`);
  const dial = widget.locator('.dial');
  await dial.waitFor({ state: 'visible' });
  await dial.hover();
  return { id, widget, dial };
}
const knobValue = (page: Page, id: string) =>
  page.evaluate(i => {
    const nodes = (window as any).__kit.doc.value.nodes;
    const { node, port } = nodes[i].binding;
    return nodes[node].values[port];
  }, id);

describe('a drag ends when the pointer is let go', () => {
  it('plugin knob: a move with no button held ends the drag whose release was lost', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const { id, dial } = await pluginKnob(page);
    const size0 = await kit(page, k => k.history.size);
    const cdp = await page.context().newCDPSession(page);
    const at = await centre(dial);
    const v0 = await knobValue(page, id);
    await dragWithoutRelease(cdp, at);
    const v1 = await knobValue(page, id);
    assert.ok(v1 > v0, `the drag moved it (${v0} → ${v1})`);
    // Moving over the knob again with no button held leaves it where the drag left it.
    await hover(cdp, at);
    assert.equal(await knobValue(page, id), v1);
    assert.equal(await kit(page, k => k.history.size), size0 + 1, 'the drag is one undo step');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('plugin knob: a wheel notch in the middle of a drag, then a new label, still lets go on release', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const { id, widget, dial } = await pluginKnob(page);
    const size0 = await kit(page, k => k.history.size);
    const at = await centre(dial);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    for (let k = 1; k <= 4; k++) await page.mouse.move(at.x, at.y - k * 5);
    await page.mouse.wheel(0, -100);
    await widget.evaluate(el => el.setAttribute('label', 'Renamed'));
    for (let k = 1; k <= 4; k++) await page.mouse.move(at.x, at.y - 20 - k * 5);
    // Let go away from the knob, as a drag often ends.
    await page.mouse.move(at.x + 150, at.y - 40);
    await page.mouse.up();
    const v1 = await knobValue(page, id);
    for (let k = 0; k < 6; k++) await page.mouse.move(at.x, at.y - 40 + k * 15);
    assert.equal(await knobValue(page, id), v1, 'the knob stays still after the release');
    assert.equal(
      await kit(page, k => k.history.size),
      size0 + 1,
      'the drag and its notch are one undo step',
    );
    // The new label arrives once the drag is over.
    assert.equal(await widget.locator('.label').textContent(), 'Renamed');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('patch module knob: a move with no button held ends the drag whose release was lost', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const knob = page.locator('.vue-flow__node[data-id="filter1"] .grid-knob.big svg').first();
    const resonance = () => kit(page, k => k.doc.value.nodes.filter1.values.resonance);
    const cdp = await page.context().newCDPSession(page);
    const at = await centre(knob);
    const v0 = await resonance();
    await dragWithoutRelease(cdp, at);
    const v1 = await resonance();
    assert.ok(v1 > v0, `the drag moved it (${v0} → ${v1})`);
    await hover(cdp, at);
    assert.equal(await resonance(), v1);
    assert.equal(
      await page.locator('.vue-flow__node[data-id="filter1"] .grid-knob.active').count(),
      0,
    );
    assert.deepEqual(errors, []);
    await page.close();
  });
});
