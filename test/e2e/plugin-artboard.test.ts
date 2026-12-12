// The workspace and the transparency grid belong to Edit. Play uses the work's own background.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { THEMES } from '../../src/editor/theme.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

// Sample the composited picture in both directions, away from edges and the shape.
async function centreColours(panel: Locator) {
  const png = await panel.screenshot({ scale: 'css' });
  return panel.evaluate(
    async (_, src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const ctx = new OffscreenCanvas(64, 64).getContext('2d')!;
      ctx.drawImage(image, 32 - Math.floor(image.width / 2), 32 - Math.floor(image.height / 2));
      const count = (w: number, h: number) =>
        new Set(new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer)).size;
      return [count(64, 1), count(1, 64)];
    },
    'data:image/png;base64,' + png.toString('base64'),
  );
}

async function edit() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const result = k.commit([
      { op: 'setPanelSize', width: 500, height: 200 },
      { op: 'setLook', look: { tokens: { bg: '#123456' } } },
      {
        op: 'addElement',
        element: {
          kind: 'shape',
          shape: 'rect',
          id: 'edge',
          rect: { x: 18, y: -15, w: 64, h: 36 },
          style: { fill: [{ kind: 'color', color: 'accent' }] },
        },
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);
    k.select([]);
  });
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  const win = page.getByTestId('plugin-window');
  const panel = win.getByTestId('panel');
  const board = win.locator('.artboard');
  await board.waitFor();
  return { page, errors, win, panel, board };
}

it('shows a neutral workspace and reveals the grid only through transparency in Edit', async () => {
  const { page, errors, win, panel, board } = await edit();
  const bg = (el: Locator) => el.evaluate(e => getComputedStyle(e).backgroundColor);
  assert.deepEqual(await centreColours(panel), [1, 1]);
  const bounds = (await panel.boundingBox())!;
  const frame = (await board.boundingBox())!;
  const outer = (await win.boundingBox())!;
  assert.ok(frame.x > outer.x && frame.y > outer.y);
  assert.ok(frame.x + frame.width < outer.x + outer.width);
  assert.ok(frame.y + frame.height < outer.y + outer.height);
  for (const key of ['x', 'y', 'width', 'height'] as const)
    assert.ok(Math.abs(bounds[key] - frame[key]) < 1, key);
  for (const { id } of THEMES) {
    await page.evaluate(theme => (document.documentElement.dataset.theme = theme), id);
    const workspace = await board.evaluate(el => {
      const style = getComputedStyle(el);
      const stage = getComputedStyle(el.closest('.stage')!);
      return {
        colour: stage.backgroundColor,
        outline: style.outlineStyle,
        shadow: style.boxShadow,
      };
    });
    assert.match(workspace.colour, /^rgb\((\d+), \1, \1\)$/, id);
    assert.equal(workspace.outline, 'solid', id);
    assert.notEqual(workspace.shadow, 'none', id);
    assert.equal(await bg(win), 'rgba(0, 0, 0, 0)', id);
    assert.equal(await bg(panel), 'rgb(18, 52, 86)', id);
  }
  await page.evaluate(() =>
    (window as any).__kit.commit([{ op: 'setLook', look: { tokens: { bg: 'transparent' } } }]),
  );
  assert.ok((await centreColours(panel)).every(n => n > 1));
  await page.keyboard.press('ControlOrMeta+z');
  await page.getByTestId('plugin-play').click();
  assert.equal(await board.count(), 0);
  assert.equal(await bg(win), 'rgb(18, 52, 86)');
  assert.equal(await bg(panel), await bg(win));
  assert.deepEqual(errors, []);
  await page.close();
});

it('drags a shape back onto the plugin by its part outside the frame', async () => {
  const { page, errors, panel } = await edit();
  const shield = page.locator('[data-shield=edge]');
  await shield.hover({ trial: true });
  const box = (await shield.boundingBox())!;
  const art = (await panel.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = (box.y + art.y) / 2;
  assert.ok(y < art.y);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + box.height, { steps: 5 });
  await page.mouse.up();
  const rect = await page.evaluate(() => (window as any).__kit.doc.value.ui.elements.edge.rect);
  assert.deepEqual(rect, { x: 18, y: 21, w: 64, h: 36 });
  assert.deepEqual(errors, []);
  await page.close();
});
