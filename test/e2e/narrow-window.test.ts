// A narrow window, such as a laptop's browser zoomed in: the AI panel folds away and opens
// over the workspace, the palette keeps its categories and tiles in reach, and the
// inspector, the plugin and its Edit inspector stay readable. Wide windows stay as they
// were. Browser zoom is emulated by the CSS size it leaves (1280×720 at 125% is 1024×576).
import { THEMES } from '../../src/editor/theme.ts';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import {
  openKit,
  reloadKit,
  startAudio,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;
const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** Nothing covers the middle of the element: a click there reaches it. */
async function reachable(el: Locator) {
  await el.scrollIntoViewIfNeeded();
  return el.evaluate(e => {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !!hit && (hit === e || e.contains(hit));
  });
}
/** Every category of the palette can be pressed, and pressing it shows its tiles. */
async function categoriesWork(page: Page, label: string) {
  const buttons = page.locator('[data-testid=grid-palette] .catgrid button');
  const count = await buttons.count();
  assert.ok(count > 10, label);
  for (let i = 0; i < count; i++) {
    const b = buttons.nth(i);
    const name = (await b.textContent())!.trim();
    assert.ok(await reachable(b), `${label}: ${name} can be pressed`);
    await b.click();
    assert.match((await b.getAttribute('class')) ?? '', /\bon\b/, `${label}: ${name}`);
  }
  await page
    .locator('[data-testid=grid-palette] .catgrid button', { hasText: 'Oscillator' })
    .click();
}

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

const NARROW = [
  { width: 1024, height: 576 }, // 1280×720 at 125%
  { width: 1024, height: 768 },
  { width: 853, height: 480 }, // 1280×720 at 150%
];

describe('a narrow window', () => {
  for (const viewport of NARROW)
    it(`${viewport.width}×${viewport.height}: everything stays in reach`, async () => {
      const { page, errors } = await openKit(h, { viewport });
      await waitCompiled(page);
      // The AI panel is folded; ✦ AI opens it over the right side, ⌘J folds it again.
      assert.equal(await page.locator('[data-testid=ai-dock]').isVisible(), false);
      const workspace = await box(page, '[data-testid=workspace]');
      assert.ok(workspace.width >= 520, JSON.stringify(workspace));
      // The palette: the categories and at least two whole tiles.
      const tiles = await box(page, '[data-testid=grid-palette] .tiles');
      assert.ok(tiles.width >= 2 * 92 + 10, JSON.stringify(tiles));
      assert.ok(await reachable(page.locator('[data-testid=grid-palette] .tile').nth(1)));
      await categoriesWork(page, `${viewport.width}`);
      // The inspector shows the selected module.
      await page.locator('.vue-flow__node[data-id=filter1]').click();
      await page.getByTestId('module-settings').locator(':scope > summary').click();
      assert.ok(
        await reachable(
          page.locator('[data-testid=inspector] input, [data-testid=inspector] select').first(),
        ),
      );
      assert.ok((await box(page, '[data-testid=inspector]')).width >= 240);
      // The AI panel, over the workspace, readable and ready for a request.
      await page.click('[data-testid=ai-open]');
      await page.waitForSelector('[data-testid=ai-dock]', { state: 'visible' });
      const dock = await box(page, '[data-testid=ai-dock]');
      assert.ok(dock.width >= 300 && dock.height > viewport.height * 0.8, JSON.stringify(dock));
      assert.ok(await reachable(page.locator('[data-testid=ai-input]')));
      assert.equal(
        (await box(page, '[data-testid=workspace]')).width,
        workspace.width,
        'opens over the workspace, which keeps its size',
      );
      await page.keyboard.press('Control+j');
      await page.waitForSelector('[data-testid=ai-dock]', { state: 'hidden' });
      // The plugin is scaled to the workspace, large enough to read, in Play and in Edit
      // (a window 480 high limits it by its height).
      await page.click('[data-testid=view-plugin]');
      const panel = await box(page, '[data-testid=plugin-view] [data-testid=panel]');
      assert.ok(panel.width >= 380, JSON.stringify(panel));
      await page.click('[data-testid=plugin-edit]');
      await page.waitForSelector('[data-testid=plugin-edit].active');
      assert.ok(await reachable(page.locator('[data-testid=plugin-add]')));
      assert.ok(await reachable(page.locator('[data-testid=plugin-inspector] select').first()));
      assert.ok((await box(page, '[data-testid=plugin-inspector]')).width >= 240);
      assert.ok((await box(page, '[data-testid=plugin-view] [data-testid=panel]')).width >= 380);
      assert.deepEqual(errors, []);
      await page.close();
    });

  it('full screen hides the open panel and shows only the plugin; Esc brings the panel back', async () => {
    const { page, errors } = await openKit(h, { viewport: { width: 1024, height: 576 } });
    await waitCompiled(page);
    await page.click('[data-testid=ai-open]');
    await page.waitForSelector('[data-testid=ai-dock]', { state: 'visible' });
    await page.keyboard.press('Escape'); // leave the prompt
    await page.click('[data-testid=view-plugin]');
    await page.keyboard.press('Control+Shift+KeyF');
    await page.waitForSelector('[data-testid=leave-focus]');
    assert.equal(await page.locator('[data-testid=ai-dock]').isVisible(), false);
    assert.ok(await reachable(page.locator('[data-testid=leave-focus]')));
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=leave-focus]', { state: 'detached' });
    await page.waitForSelector('[data-testid=ai-dock]', { state: 'visible' });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a dialog opened from the inspector shows above the open panel', async () => {
    const { page, errors } = await openKit(h, { viewport: { width: 1024, height: 576 } });
    await waitCompiled(page);
    await page.evaluate(
      `window.__kit.commit([{ op: 'addNode', node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 } } }])`,
    );
    await page.click('[data-testid=ai-open]');
    await page.waitForSelector('[data-testid=ai-dock]', { state: 'visible' });
    await page.keyboard.press('Escape'); // leave the prompt
    await page.evaluate(`window.__kit.select(['box1'])`);
    await page.locator('[data-testid=inspector] button.primary', { hasText: /code/i }).click();
    await page.waitForSelector('[data-testid=codebox-editor]');
    for (const name of ['Apply', 'Close'])
      assert.ok(
        await reachable(
          page.locator('[data-testid=codebox-editor] header button', { hasText: name }),
        ),
        name,
      );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('narrower still: the categories become a row of tabs above the tiles', async () => {
    const { page, errors } = await openKit(h, { viewport: { width: 800, height: 600 } });
    await waitCompiled(page);
    const palette = await box(page, '[data-testid=grid-palette]');
    assert.ok(palette.height <= 113, 'the palette keeps its height');
    const cats = await box(page, '[data-testid=grid-palette] .catgrid');
    const tiles = await box(page, '[data-testid=grid-palette] .tiles');
    assert.ok(cats.y + cats.height <= tiles.y + 1, 'the tabs sit above the tiles');
    assert.ok(tiles.width > palette.width - 2, 'the tiles take the whole width');
    assert.ok(await reachable(page.locator('[data-testid=grid-palette] .tile').nth(2)));
    await categoriesWork(page, '800');
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('the left inspector', () => {
  it('switches tabs and opens either from the rail without editing the selection', async () => {
    const { page, errors } = await openKit(h, {
      viewport: { width: 853, height: 480 },
      clearStorage: false,
      initScript: "localStorage.setItem('den-kit:inspector-width','270')",
    });
    await waitCompiled(page);
    await page.locator('.vue-flow__node[data-id=filter1]').click();
    const dock = page.getByTestId('inspector-dock');
    const inspector = page.getByTestId('inspector-tab');
    const assets = page.getByTestId('assets-tab');
    const list = page.getByTestId('asset-panel');
    assert.equal((await dock.boundingBox())!.width, 270);
    for (const { id } of THEMES) {
      await page.evaluate(async theme => {
        document.documentElement.dataset.theme = theme;
        await document.fonts.ready;
      }, id);
      for (const button of [inspector, assets, page.getByTestId('inspector-close')])
        assert.ok(await reachable(button), id);
      const heading = dock.getByRole('tablist');
      assert.ok(await heading.evaluate(el => el.scrollWidth <= el.clientWidth), id);
      assert.ok(
        !overlaps(
          (await heading.boundingBox())!,
          (await page.getByTestId('inspector-close').boundingBox())!,
        ),
        id,
      );
    }
    await inspector.press('ArrowRight');
    assert.equal(await assets.getAttribute('aria-selected'), 'true');
    assert.ok(await list.isVisible());
    await page.locator('.vue-flow__node[data-id=osc1]').click();
    assert.ok(await list.isVisible());
    await page.keyboard.press('Control+b');
    assert.ok(await page.getByTestId('inspector').locator('[data-config=waveform]').isVisible());
    await page.keyboard.press('Control+b');
    assert.ok(await reachable(page.getByTestId('inspector-open')));
    await page.getByTestId('assets-open').click();
    assert.ok(await list.isVisible());
    await assets.press('ArrowLeft');
    assert.equal(await inspector.getAttribute('aria-selected'), 'true');
    await page.getByTestId('view-plugin').click();
    await assets.click();
    assert.ok(await list.isVisible());
    await page.getByTestId('plugin-edit').click();
    assert.ok(await list.isVisible());
    await inspector.click();
    const pluginInspector = page.getByTestId('plugin-inspector');
    assert.ok(await pluginInspector.isVisible());
    assert.equal(await pluginInspector.getByText('Assets', { exact: true }).count(), 0);
    assert.equal(await pluginInspector.getByTestId('asset-panel').count(), 0);
    await assets.click();
    await page.keyboard.press('Control+Shift+KeyF');
    await page.getByTestId('leave-focus').waitFor();
    assert.equal(await dock.isVisible(), false);
    await page.keyboard.press('Escape');
    await list.waitFor();
    await page.getByTestId('assets-close').click();
    await page.getByTestId('inspector-open').click();
    assert.ok(await pluginInspector.isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps Code scrolled and offers its fixed inspector without a toggle shortcut', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.getByTestId('view-code').click();
    const code = page.getByTestId('code-view').locator('pre');
    await code.evaluate(el => (el.scrollTop = 100));
    const pos = await code.evaluate(el => el.scrollTop);
    assert.ok(pos > 0);
    assert.equal(await page.getByTestId('inspector-close').count(), 0);
    await page.getByTestId('inspector-tab').hover();
    assert.equal(await page.getByRole('tooltip').count(), 0);
    await page.getByTestId('assets-tab').click();
    assert.ok(await page.getByTestId('asset-panel').isVisible());
    await page.getByTestId('inspector-tab').click();
    assert.ok(await page.getByTestId('inspector').isVisible());
    assert.equal(await code.evaluate(el => el.scrollTop), pos);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('overlays Assets above the keyboard and gives way to the AI panel', async () => {
    const { page, errors } = await openKit(h, { viewport: { width: 720, height: 600 } });
    await waitCompiled(page);
    const dock = page.getByTestId('inspector-dock');
    const work = await box(page, '[data-testid=workspace]');
    await page.getByTestId('assets-open').click();
    assert.ok(await page.getByTestId('asset-panel').isVisible());
    const over = (await dock.boundingBox())!;
    assert.ok(overlaps(over, work));
    assert.ok(!overlaps(over, await box(page, '[data-testid=keyboard]')));
    assert.deepEqual(await box(page, '[data-testid=workspace]'), work);
    await page.keyboard.press('Control+j');
    assert.ok(await reachable(page.getByTestId('ai-input')));
    assert.ok(await reachable(page.getByTestId('assets-open')));
    await page.getByTestId('assets-open').click();
    assert.ok(!(await page.getByTestId('ai-dock').isVisible()));
    assert.ok(await page.getByTestId('asset-panel').isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the chosen width and visibility across Sound, UI and reloads', async () => {
    const { page, errors } = await openKit(h, { clearStorage: false });
    await waitCompiled(page);
    const inspector = page.getByTestId('inspector-dock');
    const width = async () => (await inspector.boundingBox())!.width;
    const resize = async (to: number) => {
      const edge = (await inspector.locator('.resizer').boundingBox())!;
      await page.mouse.move(edge.x + edge.width / 2, edge.y + 50);
      await page.mouse.down();
      await page.mouse.move(to, edge.y + 50, { steps: 5 });
      await page.mouse.up();
    };
    await resize(175);
    assert.equal(await width(), 270);
    await resize(375);
    assert.equal(await width(), 375);
    await page.getByTestId('view-plugin').click();
    await page.getByTestId('plugin-edit').click();
    assert.ok(await reachable(page.getByTestId('look-theme')));
    assert.equal(await width(), 375);
    const room = (await box(page, '[data-testid=workspace]')).width;
    await page.getByTestId('inspector-close').click();
    assert.ok(!(await page.getByTestId('plugin-inspector').isVisible()));
    assert.ok((await box(page, '[data-testid=workspace]')).width > room + 300);
    await reloadKit(page);
    await startAudio(page);
    await page.getByTestId('inspector-open').click();
    assert.equal(await width(), 375);
    await page.keyboard.press('Control+b');
    assert.ok(await reachable(page.getByTestId('inspector-open')));
    await page.keyboard.press('Control+b');
    await page.setViewportSize({ width: 1100, height: 740 });
    await page.waitForFunction(
      () => document.querySelector('.inspector-dock')?.clientWidth === 280,
    );
    assert.ok((await box(page, '[data-testid=workspace]')).width >= 520);
    assert.ok(await page.getByTestId('ai-dock').isVisible());
    await page.setViewportSize({ width: 720, height: 600 });
    await page.getByTestId('inspector-open').waitFor();
    const canvas = await box(page, '[data-testid=workspace]');
    await page.getByTestId('inspector-open').click();
    assert.ok(overlaps((await inspector.boundingBox())!, canvas));
    assert.deepEqual(await box(page, '[data-testid=workspace]'), canvas);
    await page.keyboard.press('Control+j');
    assert.ok(await reachable(page.getByTestId('ai-input')));
    assert.ok(await reachable(page.getByTestId('inspector-open')));
    await page.getByTestId('inspector-open').click();
    assert.ok(await reachable(page.getByTestId('inspector-close')));
    assert.ok(!(await page.getByTestId('ai-dock').isVisible()));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(
      () => document.querySelector('.inspector-dock')?.clientWidth === 375,
    );
    assert.ok(await page.getByTestId('inspector').isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('a wide window', () => {
  it('1200×800: dragging the panel wider keeps it docked and leaves the workspace its room', async () => {
    const { page, errors } = await openKit(h, { viewport: { width: 1200, height: 800 } });
    await waitCompiled(page);
    const edge = await box(page, '[data-testid=ai-dock] .resizer');
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
    await page.mouse.down();
    await page.mouse.move(edge.x - 200, edge.y + 200, { steps: 10 });
    await page.mouse.up();
    assert.ok(await page.locator('[data-testid=ai-dock]').isVisible(), 'still shown');
    const dock = await box(page, '[data-testid=ai-dock]'),
      workspace = await box(page, '[data-testid=workspace]');
    assert.ok(!overlaps(dock, workspace));
    assert.ok(workspace.width >= 520 - 1, JSON.stringify(workspace));
    assert.deepEqual(errors, []);
    await page.close();
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ])
    it(`${viewport.width}×${viewport.height}: the AI panel docks beside the workspace as before`, async () => {
      const { page, errors } = await openKit(h, { viewport });
      await waitCompiled(page);
      const dock = await box(page, '[data-testid=ai-dock]'),
        workspace = await box(page, '[data-testid=workspace]'),
        palette = await box(page, '[data-testid=grid-palette]'),
        cats = await box(page, '[data-testid=grid-palette] .cats');
      assert.ok(!overlaps(dock, workspace));
      assert.equal(dock.width, 400);
      assert.ok(
        Math.abs(workspace.width - (viewport.width - 310 - 400)) <= 1,
        JSON.stringify(workspace),
      );
      // The categories are a column of 330px beside the tiles.
      assert.equal(cats.width, 330);
      assert.equal(cats.height, palette.height - 1);
      assert.equal(await page.locator('[data-testid=grid-palette].narrow').count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    });
});
