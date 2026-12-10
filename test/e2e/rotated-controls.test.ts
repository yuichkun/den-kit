// Pointer gestures on controls rotated in the plugin inspector.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Locator, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function control(page: Page, type: string, w: number, h: number, skin: string) {
  await waitCompiled(page);
  const result = await page.evaluate(
    ({ type, w, h, skin }) => {
      const k = (window as any).__kit;
      return k.commit([
        {
          op: 'addNode',
          node: {
            id: 'turned',
            type: 'ui.' + type,
            label: 'Control',
            panel: { x: 100, y: 100, w, h },
            ...(type === 'slider' || type === 'knob'
              ? { config: { min: 0, max: 1 }, values: { value: 0.25 } }
              : {}),
          },
        },
        { op: 'setStyle', node: 'turned', style: { skin: { name: skin } } },
        ...(type === 'slider'
          ? [
              {
                op: 'connect',
                from: { node: 'turned', port: 'out' },
                to: { node: 'gain1', port: 'gain' },
                replace: true,
              },
            ]
          : []),
      ]).ok;
    },
    { type, w, h, skin },
  );
  assert.ok(result);
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  await page.locator('[data-shield=turned]').click();
  const rotate = page.getByTestId('plugin-inspector').getByLabel('Rotate', { exact: true });
  await rotate.fill('90');
  await rotate.press('Enter');
  await page.getByTestId('plugin-play').click();
  const widget = page.locator('[data-widget=turned]');
  // Play resizes the stage. Measure the control once the panel has settled at its new centre.
  await widget.hover({ trial: true });
  return widget;
}

async function box(el: Locator) {
  const rect = await el.boundingBox();
  assert.ok(rect);
  return rect;
}

it('a turned slider moves along its track and ignores a drag across it', async () => {
  const { page } = await openKit(h);
  const slider = (await control(page, 'slider', 160, 44, 'bar')).locator('dk-slider');
  const r = await box(slider.locator('.track'));
  const x = r.x + r.width / 2,
    y = r.y + r.height * 0.2;
  const value = async () => Number(await slider.getAttribute('aria-valuenow'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  assert.equal(await value(), 0.25);
  await page.mouse.move(x, y + 60, { steps: 5 });
  const along = await value();
  assert.ok(Math.abs(along - 0.25 - 60 / r.height) < 0.01, `along the track: ${along}`);
  await page.mouse.move(x + 20, y + 60, { steps: 4 });
  await page.mouse.up();
  assert.equal(await value(), along);
  await page.close();
});

it('the first pixel of a fader drag stays relative at page zoom, upright and turned', async () => {
  const page = await h.browser.newPage();
  // A zoomed iframe gives its document a real page zoom without changing the browser profile.
  const zoom = 2;
  await page.goto(h.url);
  await page.setContent(`<body style="margin:0"><iframe style="border:0;width:400px;height:300px;zoom:${zoom}"
    srcdoc="<script type=module>import {defineWidgets} from '/src/screen/widgets/widgets.ts'; defineWidgets()</script>
    <dk-slider skin=fader label=Gain unit=gain value=0.25 style='position:absolute;left:150px;top:50px;width:100px;height:200px'></dk-slider>"></iframe>`);
  const slider = page.frameLocator('iframe').locator('dk-slider');
  const value = async () => Number(await slider.getAttribute('aria-valuenow'));
  for (const angle of [0, 90]) {
    await slider.evaluate((el, angle) => (el.style.rotate = `${angle}deg`), angle);
    const cap = await slider.locator('.cap').evaluate(el => el.getBoundingClientRect().toJSON());
    const track = await slider
      .locator('.track')
      .evaluate(el => el.getBoundingClientRect().toJSON());
    const x = Math.round((cap.x + cap.width / 2) * zoom);
    const y = Math.round((cap.y + cap.height / 2) * zoom);
    const travel = zoom * (angle ? track.width - cap.width : track.height - cap.height);
    const start = await value();
    await page.mouse.move(x, y);
    await page.mouse.down();
    assert.equal(await value(), start);
    await page.mouse.move(x + (angle ? 1 : 0), y - (angle ? 0 : 1));
    assert.ok(Math.abs((await value()) - start - 1 / travel) < 0.0001, `first pixel at ${angle}°`);
    await page.mouse.move(x, y);
    await page.mouse.up();
    assert.ok(Math.abs((await value()) - start) < 0.0001);
  }
  await page.close();
});

it('the dot on a turned XY pad lands under the click', async () => {
  const { page } = await openKit(h);
  const pad = (await control(page, 'xy', 160, 120, 'pad')).locator('.pad');
  const r = await box(pad);
  const x = r.x + 8,
    y = r.y + 9;
  await page.mouse.click(x, y);
  const dot = await box(pad.locator('.dot'));
  assert.ok(
    Math.abs(dot.x + dot.width / 2 - x) < 2 && Math.abs(dot.y + dot.height / 2 - y) < 2,
    `dot at ${dot.x + dot.width / 2}, ${dot.y + dot.height / 2}; clicked ${x}, ${y}`,
  );
  await page.close();
});

for (const skin of ['piano', 'pads']) {
  it(`the ${skin} keyboard plays the visible notes and reads depth after rotation`, async () => {
    const { page } = await openKit(h);
    const keyboard = (await control(page, 'keyboard', 200, 100, skin)).locator('dk-keyboard');
    await keyboard.evaluate(el =>
      el.addEventListener('note', e => {
        const { velocity } = (e as CustomEvent).detail;
        el.setAttribute('data-velocity', String(velocity));
      }),
    );
    const keys = keyboard.locator(skin === 'pads' ? '.pad' : '.b');
    for (let i = 0; i < 2; i++) {
      const key = keys.nth(i);
      const note = Number(await key.getAttribute('data-note'));
      const r = await box(key);
      const depth = i === 0 ? 0.2 : 0.8;
      await page.mouse.move(r.x + r.width * (1 - depth), r.y + r.height / 2);
      if (i === 0) await page.mouse.down();
      assert.deepEqual(await page.evaluate(() => (window as any).__kit.heldNotes.value), [note]);
      const velocity = Number(await keyboard.getAttribute('data-velocity'));
      const expected = 1 + 126 * depth * (skin === 'piano' ? 0.6 : 1);
      assert.ok(Math.abs(velocity - expected) < 4, `velocity ${velocity}, expected ${expected}`);
    }
    await page.mouse.up();
    assert.deepEqual(await page.evaluate(() => (window as any).__kit.heldNotes.value), []);
    await page.close();
  });
}

it('a turned knob still responds to screen-vertical travel', async () => {
  const { page } = await openKit(h);
  const knob = (await control(page, 'knob', 90, 90, 'classic')).locator('dk-knob');
  const r = await box(knob.locator('.dial'));
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y);
  assert.equal(Number(await knob.getAttribute('aria-valuenow')), 0.25);
  await page.mouse.move(x + 20, y - 40, { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs(Number(await knob.getAttribute('aria-valuenow')) - 0.45) < 0.005);
  await page.close();
});

it('an interactive canvas reads its own pixels after rotation', async () => {
  const { page } = await openKit(h);
  await waitCompiled(page);
  const ok = await page.evaluate(
    () =>
      (window as any).__kit.commit([
        { op: 'addNode', node: { id: 'reading', type: 'ui.knob', config: { min: 0, max: 1 } } },
        {
          op: 'addElement',
          element: {
            id: 'surface',
            kind: 'canvas',
            rect: { x: 100, y: 100, w: 160, h: 80 },
            style: { rotate: -90 },
            code: `export default { draw() {}, pointer(e, f) {
        if (e.type === 'down') f.setNorm('reading', e.x / f.w);
        if (e.type === 'move' && f.pointer.down) f.setNorm('reading', e.y / f.h);
      } };`,
          },
        },
      ]).ok,
  );
  assert.ok(ok);
  await page.getByTestId('view-plugin').click();
  const canvas = page.locator('[data-element=surface] .canvas-box[data-interactive]');
  await canvas.waitFor();
  const r = await box(canvas);
  const near = (v: number) =>
    page.waitForFunction(
      v => Math.abs((window as any).__kit.doc.value.nodes.reading.values.value - v) < 0.02,
      v,
    );
  await page.mouse.move(r.x + r.width / 2, r.y + r.height * 0.75);
  await page.mouse.down();
  await near(0.25);
  await page.mouse.move(r.x + r.width * 0.8, r.y + r.height * 0.75);
  await near(0.8);
  await page.mouse.up();
  await page.close();
});
