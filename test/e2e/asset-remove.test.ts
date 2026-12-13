// Removing an asset from its thumbnail uses the same protections and undo step as its details.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES } from '../../src/editor/theme.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function pictures() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  await page.getByTestId('assets-tab').click();
  const panel = page.getByTestId('asset-panel');
  await panel.getByTestId('asset-input').setInputFiles(
    ['dot.png', 'cover.png'].map(name => ({
      name,
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=',
        'base64',
      ),
    })),
  );
  const thumb = panel.locator('[data-asset="assets/dot.png"]');
  const cover = panel.locator('[data-asset="assets/cover.png"]');
  await cover.waitFor();
  const remove = panel.getByRole('button', { name: 'Remove dot.png', exact: true });
  const detail = panel.getByTestId('asset-detail');
  return { page, errors, panel, thumb, cover, remove, detail };
}

it('removes a picture from its corner without opening it and restores it on undo', async () => {
  const { page, errors, panel, thumb, cover, remove, detail } = await pictures();
  await cover.click();
  assert.equal(await detail.count(), 0);
  assert.equal(await remove.isVisible(), false);
  for (const { id } of THEMES) {
    await page.evaluate(t => (document.documentElement.dataset.theme = t), id);
    await thumb.hover();
    await remove.waitFor();
    assert.equal(
      await panel.getByRole('button', { name: 'Remove cover.png' }).isVisible(),
      false,
      id,
    );
    const box = (await thumb.boundingBox())!;
    const corner = (await remove.boundingBox())!;
    assert.equal(corner.width, corner.height, id);
    assert.ok(corner.x > box.x + box.width / 2 && corner.y < box.y + box.height / 2, id);
    assert.equal(await remove.evaluate(el => getComputedStyle(el).borderRadius), '50%', id);
  }
  await remove.click();
  await thumb.waitFor({ state: 'detached' });
  assert.equal(await detail.count(), 0);
  await page.keyboard.press('Control+KeyZ');
  await thumb.waitFor();
  assert.equal(await detail.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

it('protects a background while another thumbnail is removed by keyboard', async () => {
  const { page, errors, panel, thumb, cover, remove, detail } = await pictures();
  await detail.getByRole('button', { name: 'Background' }).click();
  await cover.hover();
  const protectedButton = panel.getByRole('button', { name: 'Remove cover.png' });
  const detailed = detail.getByRole('button', { name: 'Remove', exact: true });
  assert.ok(await protectedButton.isDisabled());
  assert.ok(await detailed.isDisabled());
  assert.match((await protectedButton.getAttribute('title'))!, /used by .*background/i);
  await page.mouse.move(0, 0);
  await cover.focus();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await thumb.evaluate(el => el === document.activeElement));
  assert.ok(await remove.isVisible());
  await page.keyboard.press('Tab');
  assert.ok(await remove.isVisible());
  assert.ok(await remove.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  await thumb.waitFor({ state: 'detached' });
  assert.equal(await detail.locator('[data-field=name]').inputValue(), 'cover');
  assert.ok(await detailed.isDisabled());
  await page.keyboard.press('Control+KeyZ');
  await thumb.waitFor();
  await page.keyboard.press('Control+KeyZ');
  await detailed.click();
  await cover.waitFor({ state: 'detached' });
  assert.equal(await detail.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});
