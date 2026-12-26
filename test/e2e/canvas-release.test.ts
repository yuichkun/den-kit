// A canvas can use both f.pointer.down and its own drag state. Letting go ends
// both, even if the page misses the release or the canvas stops during the drag.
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

// Count releases with a second knob. Its write belongs to the same undo step.
const code = `export default {
  draw() {},
  pointer(e, f) {
    if (e.type === 'down') f.state.drag = true;
    if (e.type === 'up' && !f.pointer.down) {
      f.state.drag = false;
      f.set('count', f.value('count') + 0.25);
    }
    if (e.type === 'move') {
      if (f.props.fail && f.pointer.down) throw new Error('drag stopped');
      if (f.pointer.down || f.state.drag) f.setNorm('dial', e.x / f.w);
      if (e.y > f.h * 0.7) f.cursor('crosshair');
    }
  },
};`;

async function drag(fail = false) {
  const { page, errors } = await openKit(h);
  await page.evaluate(
    ({ code, fail }) =>
      (window as any).__kit.commit([
        { op: 'addNode', node: { id: 'dial', type: 'ui.knob', pos: { x: 0, y: 600 } } },
        { op: 'addNode', node: { id: 'count', type: 'ui.knob', pos: { x: 200, y: 600 } } },
        {
          op: 'addElement',
          element: {
            id: 'pad',
            kind: 'canvas',
            code,
            props: { fail },
            rect: { x: 20, y: 20, w: 200, h: 100 },
          },
        },
      ]),
    { code, fail },
  );
  await page.keyboard.press('Control+Alt+KeyE');
  const box = '[data-element=pad] .canvas-box';
  const ready = () => page.waitForSelector(`${box}.live[data-canvas-state=drawn]`);
  await ready();
  const b = (await page.locator(box).boundingBox())!;
  const move = (x: number, y: number) => page.mouse.move(b.x + b.width * x, b.y + b.height * y);
  const values = () =>
    page.evaluate(() => {
      const { dial, count } = (window as any).__kit.doc.value.nodes;
      return [dial.values.value, count.values.value];
    });
  const hover = async () => {
    await move(0.4, 0.6);
    await move(0.2, 0.8);
    // The worker has processed the last move and sent any writes it made.
    await page.waitForSelector(`${box}[style*="crosshair"]`);
    assert.deepEqual(errors, []);
    return values();
  };
  await move(0.25, 0.5);
  await page.mouse.down();
  await move(0.75, 0.5);
  if (fail) await page.waitForSelector(`${box}[data-canvas-error*="drag stopped"]`);
  else
    await page.waitForFunction(() => (window as any).__kit.doc.value.nodes.dial.values.value > 0.7);
  return { page, values, ready, hover };
}

for (const missed of [[], ['pointerup'], ['pointerup', 'lostpointercapture']]) {
  it(`one release and one undo step with ${missed.join(' and ') || 'no events'} missing`, async () => {
    const { page, values, hover } = await drag();
    const [dial] = await values();
    // With both notifications withheld, only the move with the button up can end the drag.
    await page.evaluate(events => {
      for (const event of events)
        window.addEventListener(event, e => e.stopImmediatePropagation(), {
          capture: true,
          once: true,
        });
    }, missed);
    await page.mouse.up();
    // Capture loss alone ends the press, even if the pointer never moves again.
    if (!missed.includes('lostpointercapture'))
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.count.values.value > 0,
      );
    assert.deepEqual(await hover(), [dial, 0.25]);
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await values(), [0, 0]);
    await page.close();
  });
}

it('a release during an error leaves the repaired canvas free to hover in Play', async () => {
  const { page, ready, hover } = await drag(true);
  await page.mouse.up();
  await page.evaluate(() =>
    (window as any).__kit.commit([
      { op: 'updateElement', id: 'pad', set: { props: { fail: false } } },
    ]),
  );
  await ready();
  assert.deepEqual(await hover(), [0, 0]);
  await page.close();
});

it('replacing the code during a press does not pass the drag to the new canvas', async () => {
  const { page, ready, values, hover } = await drag();
  const before = await values();
  await page.evaluate(
    code => (window as any).__kit.commit([{ op: 'updateElement', id: 'pad', set: { code } }]),
    `${code}\n`,
  );
  await ready();
  await page.mouse.up();
  assert.deepEqual(await hover(), before);
  await page.close();
});
