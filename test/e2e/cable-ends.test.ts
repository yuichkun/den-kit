// The end of a cable at an input, moved with the mouse: to another input, off into the empty
// patch, and back where it was.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

type Point = { x: number; y: number };
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** The cables into g1, g2 and the LFO, as `from.port>to.port`, sorted. */
const cables = (page: Page) =>
  kit(page, k =>
    Object.values<any>(k.doc.value.edges)
      .filter((e: any) => ['g1', 'g2', 'lfoA'].includes(e.to.node))
      .map((e: any) => `${e.from.node}.${e.from.port}>${e.to.node}.${e.to.port}`)
      .sort(),
  );
async function handle(page: Page, node: string, port: string, type: 'source' | 'target') {
  const el = page.locator(
    `.vue-flow__node[data-id="${node}"] .vue-flow__handle[data-handleid="${port}"].${type}`,
  );
  await el.waitFor();
  const box = (await el.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function drag(page: Page, a: Point, b: Point) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++)
    await page.mouse.move(a.x + ((b.x - a.x) * k) / 12, a.y + ((b.y - a.y) * k) / 12);
  await page.mouse.up();
}
const undo = (page: Page) => page.keyboard.press('Control+z');

/** An LFO into g1, with g2 below it and nothing else near. */
async function open() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await kit(page, k =>
    k.commit([
      { op: 'addNode', node: { id: 'lfoA', type: 'den.lfo', pos: { x: 0, y: 720 } } },
      { op: 'addNode', node: { id: 'g1', type: 'kit.gain', pos: { x: 360, y: 720 } } },
      { op: 'addNode', node: { id: 'g2', type: 'kit.gain', pos: { x: 360, y: 900 } } },
      { op: 'connect', from: { node: 'lfoA', port: 'out' }, to: { node: 'g1', port: 'in' } },
    ]),
  );
  await page.evaluate(`window.__kit.loadEpoch.value++`);
  await page.waitForTimeout(500);
  return { page, errors };
}

describe("a cable's end at an input", () => {
  it('moves to the input it is dropped on, and one undo puts it back', async () => {
    const { page, errors } = await open();
    await drag(
      page,
      await handle(page, 'g1', 'in', 'target'),
      await handle(page, 'g2', 'in', 'target'),
    );
    assert.deepEqual(await cables(page), ['lfoA.out>g2.in']);
    await undo(page);
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in']);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('takes the place of the cable already in the input it is dropped on, as one undo step', async () => {
    const { page } = await open();
    await kit(page, k =>
      k.commit([
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'g2', port: 'in' } },
      ]),
    );
    await page.waitForTimeout(200);
    await drag(
      page,
      await handle(page, 'g1', 'in', 'target'),
      await handle(page, 'g2', 'in', 'target'),
    );
    assert.deepEqual(await cables(page), ['lfoA.out>g2.in']);
    await undo(page);
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in', 'osc1.out>g2.in']);
    await page.close();
  });

  it('is unplugged when dropped on the empty patch, and one undo plugs it back', async () => {
    const { page } = await open();
    const from = await handle(page, 'g1', 'in', 'target');
    await drag(page, from, { x: from.x - 60, y: from.y + 90 });
    assert.deepEqual(await cables(page), []);
    await undo(page);
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in']);
    await page.close();
  });

  it('stays where it was when pressed without a drag, dropped back, or dropped on what cannot take it', async () => {
    const { page } = await open();
    const size = () => kit(page, k => k.history.size);
    const steps = await size();
    const from = await handle(page, 'g1', 'in', 'target');
    await page.mouse.click(from.x, from.y);
    // Out and back to its own input.
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 40, from.y + 60, { steps: 6 });
    await page.mouse.move(from.x, from.y, { steps: 6 });
    await page.mouse.up();
    // Onto an output, and onto a module's header.
    await drag(page, from, await handle(page, 'g2', 'out', 'source'));
    const header = (await page.locator('.vue-flow__node[data-id="g2"] header').boundingBox())!;
    await drag(page, from, { x: header.x + header.width / 2, y: header.y + header.height / 2 });
    // Onto the LFO's own input: the cable would feed the LFO from itself.
    await drag(page, from, await handle(page, 'lfoA', 'rate', 'target'));
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in']);
    assert.equal(await size(), steps);
    // Onto another cable, which is not the empty patch.
    await kit(page, k =>
      k.commit([
        { op: 'connect', from: { node: 'lfoA', port: 'out' }, to: { node: 'g2', port: 'in' } },
      ]),
    );
    const other: string = await kit(
      page,
      k => Object.values<any>(k.doc.value.edges).find((e: any) => e.to.node === 'g2')!.id,
    );
    await page.waitForSelector(`.vue-flow__edge[data-id="${other}"] path.cable`);
    const onOther = await page.evaluate(id => {
      const path = document.querySelector<SVGPathElement>(
        `.vue-flow__edge[data-id="${id}"] path.cable`,
      )!;
      const p = path.getPointAtLength(path.getTotalLength() / 2);
      const at = new DOMPoint(p.x, p.y).matrixTransform(path.getScreenCTM()!);
      return { x: at.x, y: at.y };
    }, other);
    assert.equal(
      await page.evaluate(
        ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.vue-flow__edge'),
        onOther,
      ),
      true,
    );
    const withOther = await size();
    await drag(page, await handle(page, 'g1', 'in', 'target'), onOther);
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in', 'lfoA.out>g2.in']);
    assert.equal(await size(), withOther);
    await page.close();
  });

  it('keeps the cable when the patch pans an invalid input away from the pointer', async () => {
    const { page, errors } = await open();
    const steps = await kit(page, k => k.history.size);
    const from = await handle(page, 'g1', 'in', 'target');
    // The LFO cannot feed itself. Its rate input is near the left edge, where dragging pans.
    const rate = await handle(page, 'lfoA', 'rate', 'target');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(rate.x, rate.y, { steps: 12 });
    await page.locator('.vue-flow__connection-path.invalid').waitFor({ state: 'attached' });
    await page.waitForFunction(
      ({ x, y }) => document.elementFromPoint(x, y)?.matches('.vue-flow__pane'),
      rate,
    );
    await page.mouse.up();
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in']);
    assert.equal(await kit(page, k => k.history.size), steps);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('is hidden while it is in the hand, and a line from its output follows the pointer', async () => {
    const { page } = await open();
    const edgeId = await kit(
      page,
      k => Object.values<any>(k.doc.value.edges).find((e: any) => e.to.node === 'g1').id,
    );
    const cable = page.locator(`.vue-flow__edge[data-id="${edgeId}"]`);
    assert.equal(await cable.count(), 1);
    const from = await handle(page, 'g1', 'in', 'target');
    const out = await handle(page, 'lfoA', 'out', 'source');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 30, from.y + 80, { steps: 6 });
    assert.equal(await cable.count(), 0);
    const line = (await page.locator('.vue-flow__connection-path').boundingBox())!;
    assert.ok(Math.abs(line.x - out.x) < 12, 'the line starts at the output');
    await page.mouse.move(from.x, from.y, { steps: 6 });
    await page.mouse.up();
    assert.equal(await cable.count(), 1);
    await page.close();
  });

  it('starts a new cable from an input that has none', async () => {
    const { page } = await open();
    await drag(
      page,
      await handle(page, 'g2', 'in', 'target'),
      await handle(page, 'lfoA', 'out', 'source'),
    );
    assert.deepEqual(await cables(page), ['lfoA.out>g1.in', 'lfoA.out>g2.in']);
    await page.close();
  });
});
