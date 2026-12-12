// One scenario for a browser with test project tools and an installed desktop
// app with real project tools. Start with Empty open and the AI connected.
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { delayPrompt, screenPrompt, repairPrompt } from '../fakes/code-requests.ts';
import { outputPeak, savedRecord, waitCompiled } from './harness.ts';

async function ask(page: Page, text: string, summary: string) {
  await page.waitForFunction(() => window.__kit.llm?.ready);
  await page.keyboard.press('ControlOrMeta+KeyK');
  const prompt = page.getByTestId('ai-input');
  await prompt.fill(text);
  await prompt.press('Enter');
  await page.waitForFunction(
    expected => {
      const line = window.__kit.requests?.history.value.at(-1);
      return line?.text === expected && !line.live;
    },
    text,
    { timeout: 900_000 },
  );
  const line = await page.evaluate(() => {
    const result = window.__kit.requests!.history.value.at(-1)!;
    return {
      status: result.status,
      label: result.label,
      steps: result.steps,
      reply: result.reply,
      message: result.message,
    };
  });
  assert.equal(line.status, 'applied', JSON.stringify(line));
  assert.equal(line.label, summary, JSON.stringify(line));
  assert.ok(
    line.steps?.some(step => /listened \(-?\d/.test(step)),
    JSON.stringify(line),
  );
  assert.equal((await waitCompiled(page)).status, 'ok');
}

const snapshot = (page: Page) =>
  page.evaluate(() => {
    const { nodes, edges, panel, ui, files, id, name, parts } = window.__kit.doc.value;
    return { nodes, edges, panel, ui, files, id, name, parts };
  });
const plugin = (page: Page) => page.getByTestId('view-plugin').click();
const scene = (page: Page) =>
  page.locator('[data-element=echo1] iframe').contentFrame().locator('svg');
export async function checkDelay(
  page: Page,
  desktop?: {
    readFrame: (previous?: string) => Promise<string>;
    reopen: () => Promise<Page>;
  },
) {
  const mesh = async (previous?: string) => {
    await page
      .locator('[data-element=echo1] [data-code-state=ready]')
      .waitFor({ timeout: 120_000 });
    if (desktop) {
      const shape = await desktop.readFrame(previous);
      assert.match(shape, /M.*L.*L/);
      return shape;
    }
    const path = scene(page).locator('path').first();
    await path.waitFor();
    const shape = await path.getAttribute('d');
    assert.match(shape ?? '', /M.*L.*L/);
    return shape!;
  };
  await page.waitForFunction(() => window.__kit.doc.value.nodes.in1?.type === 'kit.audioIn');
  await ask(page, delayPrompt, 'Created Afterimage.');
  const delay = await snapshot(page);
  assert.equal(delay.nodes.delay1!.type, 'den.delayFx');
  assert.equal(delay.nodes.mix1!.values.value, 0.32);
  await plugin(page);
  await page.getByTestId('plugin-view').getByTestId('test-signal').selectOption('drums');
  assert.ok((await outputPeak(page, 1000)) > 0.001, 'The delay plays the drums.');

  await ask(page, screenPrompt, 'Added an interactive Three.js view.');
  const designed = await snapshot(page);
  assert.deepEqual(designed.nodes, delay.nodes);
  assert.deepEqual(designed.edges, delay.edges);
  const pkg = designed.files['package.json'];
  assert.ok(pkg && 'text' in pkg && JSON.parse(pkg.text).dependencies.three);
  assert.equal(designed.ui.elements.echo1?.kind, 'code');
  assert.equal(await page.evaluate(() => window.__kit.pod?.state.value), 'ready');
  const shape = await mesh();
  assert.ok((await outputPeak(page, 1000)) > 0.001, 'The delay still plays.');
  if (desktop) await page.locator('[data-element=echo1] iframe').click();
  else await scene(page).click();
  await page.waitForFunction(() => window.__kit.doc.value.nodes.mix1?.values.value === 0.75);
  assert.notEqual(await mesh(shape), shape);

  // Undo the knob gesture, then the entire screen edit, including its project.
  await plugin(page);
  await page.keyboard.press('ControlOrMeta+KeyZ');
  assert.deepEqual(await snapshot(page), designed);
  await page.keyboard.press('ControlOrMeta+KeyZ');
  assert.deepEqual(await snapshot(page), delay);
  await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
  assert.deepEqual(await snapshot(page), designed);
  await mesh();
  await page.evaluate(() => window.__kit.saveNow());
  await savedRecord(page, 'den-kit:editor:work', 'src/parts/echo.ts');
  // Exercise a cold start in the installed app, including a fresh renderer,
  // bridge, model connection and workspace. In the browser, reload the tab.
  if (desktop) page = await desktop.reopen();
  else await page.reload();
  await page.waitForFunction(id => window.__kit?.doc.value.id === id, designed.id);
  if (await page.getByTestId('start-overlay').isVisible())
    await page.getByTestId('start-overlay').click();
  assert.deepEqual(await snapshot(page), designed);
  await plugin(page);
  assert.equal(await mesh(), shape);

  // Start from the saved work and break the part by hand. The next request
  // must see the actual mount error and repair the source in the same work.
  await page.getByTestId('view-project').click();
  const start = page.getByTestId('pod-start');
  if (await start.isVisible()) await start.click();
  await page.waitForFunction(() => window.__kit.pod?.state.value === 'ready', undefined, {
    timeout: 180_000,
  });
  await page.locator('[data-file="src/parts/echo.ts"]').click();
  const editor = page.getByTestId('file-text');
  const original = await editor.inputValue();
  assert.match(original, /new Scene/);
  await editor.fill(
    original.replace('const scene =', "throw new Error('Missing echo mesh'); const scene ="),
  );
  await page.getByTestId('file-keep').click();
  await plugin(page);
  await page.locator('[data-element=echo1] [data-code-state=error]').waitFor({ timeout: 120_000 });
  await ask(page, repairPrompt, 'Repaired the Three.js view.');
  await plugin(page);
  assert.equal(await mesh(), shape);
  const repaired = await snapshot(page);
  assert.deepEqual(repaired.nodes, delay.nodes);
  assert.deepEqual(repaired.edges, delay.edges);
  assert.deepEqual(repaired.files['src/parts/echo.ts'], designed.files['src/parts/echo.ts']);
  assert.ok((await outputPeak(page, 1000)) > 0.001, 'The saved delay plays after repair.');
}
