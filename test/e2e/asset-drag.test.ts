// Real drags from the work's asset list, over the scaled plugin and into a part.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Locator, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';
import { toneWav } from '../../src/editor/story-tone.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

/** Hold the drag at its destination so the drop indication can be checked. */
async function hold(page: Page, row: Locator, x: number, y: number) {
  await row.hover();
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.move(x, y);
}

it('drops a picture through the narrow overlay in Edit and leaves Play untouched', async () => {
  const { page, errors } = await openKit(h, { viewport: { width: 720, height: 600 } });
  await waitCompiled(page);
  await page.getByTestId('view-ui').click();
  await page.getByTestId('assets-open').click();
  const assets = page.getByTestId('asset-panel');
  await assets.getByTestId('asset-input').setInputFiles({
    name: 'logo.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"></svg>'),
  });
  const logo = assets.locator('[data-asset="assets/logo.svg"]');
  await logo.waitFor();
  const panel = page.getByTestId('panel');
  const version = () => page.evaluate(() => window.__kit.historyVersion.value);
  const beforeDrop = await version();
  await logo.dragTo(panel, { targetPosition: { x: 375, y: 120 } });
  assert.equal(await version(), beforeDrop);

  await page.keyboard.press('Control+KeyE');
  await page.locator('[data-testid=plugin-edit].active').waitFor();
  // Edit's toolbar wraps differently, and the plugin takes its new room in the next frame.
  await page.evaluate(
    () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  const box = (await panel.boundingBox())!;
  const at = { x: Math.round(box.x + box.width / 5), y: Math.round(box.y + box.height / 2) };
  const overlay = (await assets.boundingBox())!;
  assert.ok(at.x < overlay.x + overlay.width && at.y > overlay.y);
  await hold(page, logo, at.x, at.y);
  await page.locator('.inspector-dock.over.dragging').waitFor();
  await page.mouse.up();
  const { rect, frame, files } = await page.evaluate(() => {
    const d = window.__kit.doc.value;
    const picture = Object.values(d.ui.elements).find(
      e => e.kind === 'image' && e.asset === 'assets/logo.svg',
    );
    return { rect: picture?.rect, frame: d.panel, files: Object.keys(d.files) };
  });
  assert.ok(rect);
  assert.ok(Math.abs(rect.x + rect.w / 2 - frame.width / 5) < 2);
  assert.ok(Math.abs(rect.y + rect.h / 2 - frame.height / 2) < 2);
  assert.deepEqual(
    files.filter(path => path.startsWith('assets/')),
    ['assets/logo.svg'],
  );
  assert.equal(await version(), beforeDrop + 1);
  assert.ok(await logo.isVisible());
  await page.evaluate(() => {
    window.__kit.undo();
  });
  assert.equal(
    await page.evaluate(() => Object.keys(window.__kit.doc.value.ui.elements).length),
    0,
  );
  assert.ok(await logo.isVisible());
  assert.deepEqual(errors, []);
  await page.close();
});

it('places a Sampler inside a zoomed part and previews only a single-sound replacement', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  const entered = await page.evaluate(() => {
    const k = window.__kit;
    const part = k.commit([{ op: 'makePart', ids: ['filter1'], name: 'Tone' }]);
    return part.ok && k.enterPart(part.created[0]!);
  });
  assert.ok(entered);
  await page.getByTestId('part-crumbs').waitFor();
  await page.getByTestId('assets-tab').click();
  const assets = page.getByTestId('asset-panel');
  await assets.getByTestId('asset-input').setInputFiles(
    ['kick.wav', 'hat.wav'].map((name, i) => ({
      name,
      mimeType: 'audio/wav',
      buffer: Buffer.from(toneWav(0.1 + i * 0.1)),
    })),
  );
  const kick = assets.locator('[data-asset="assets/kick.wav"]');
  const hat = assets.locator('[data-asset="assets/hat.wav"]');
  await hat.waitFor();
  const sound = page.getByTestId('sound-view');
  await sound.focus();
  const zoom = await page.evaluate(() => window.__kit.viewDetails!().zoom!);
  await page.keyboard.press('Control+Minus');
  await page.waitForFunction(before => window.__kit.viewDetails!().zoom! < before * 0.86, zoom);
  const cursor = { x: 95, y: 90 };
  await kick.dragTo(sound, { targetPosition: cursor });
  const sampler = page.locator('.vue-flow__node:has(.title:text-is("kick"))');
  await sampler.waitFor();
  const drawn = (await sampler.boundingBox())!;
  const canvas = (await sound.boundingBox())!;
  assert.ok(drawn.x < canvas.x + cursor.x && drawn.x + drawn.width >= canvas.x + cursor.x);
  assert.ok(drawn.y < canvas.y + cursor.y && drawn.y + drawn.height >= canvas.y + cursor.y);
  const id = (await sampler.getAttribute('data-id'))!;
  const attached = await page.evaluate(id => {
    const k = window.__kit;
    const node = k.doc.value.nodes[id]!;
    const result = k.commit([
      { op: 'setLabel', node: id, label: 'Custom' },
      { op: 'setConfig', node: id, key: 'loop', value: true },
      { op: 'setConfig', node: id, key: 'releaseMs', value: 27 },
      {
        op: 'connect',
        from: { node: id, port: 'out' },
        to: { node: 'filter1', port: 'cutoff' },
        replace: true,
      },
    ]);
    return { node, scope: k.scope.value, ok: result.ok };
  }, id);
  assert.ok(attached.ok);
  assert.ok(attached.scope);
  assert.equal(attached.node.inside, attached.scope);
  assert.equal(attached.node.pos.x % 12 === 0 && attached.node.pos.y % 12 === 0, true);
  const target = page.locator(`.vue-flow__node[data-id="${id}"]`);
  const state = () =>
    page.evaluate(id => {
      const { nodes, edges, files } = window.__kit.doc.value;
      return {
        node: nodes[id]!,
        edges,
        files,
        count: Object.keys(nodes).length,
        version: window.__kit.historyVersion.value,
      };
    }, id);
  const before = await state();
  await kick.click();
  await hat.click({ modifiers: ['ControlOrMeta'] });
  await kick.dragTo(target);
  await page.getByTestId('toast').filter({ hasText: 'Drop one sound' }).waitFor();
  assert.deepEqual(await state(), before);

  await hat.click();
  const box = (await target.boundingBox())!;
  await hold(page, hat, box.x + box.width / 2, box.y + 12);
  await target.locator('.replace-sound').waitFor();
  await page.mouse.up();
  assert.deepEqual(await state(), {
    ...before,
    version: before.version + 1,
    node: { ...before.node, config: { ...before.node.config, sound: 'assets/hat.wav' } },
  });
  await page.evaluate(() => {
    window.__kit.undo();
  });
  assert.deepEqual(await state(), { ...before, version: before.version + 2 });
  assert.ok(await assets.isVisible());
  assert.deepEqual(errors, []);
  await page.close();
});
