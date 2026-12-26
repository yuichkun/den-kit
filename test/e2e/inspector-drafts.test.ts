// Typing in the Sound and UI inspectors while another edit lands.
import { after, before, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import type { KitSession } from '../../src/editor/session.ts';
import type { Intent } from '../../src/work/ops.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function editor(t: TestContext, view: 'sound' | 'ui') {
  const { page, errors } = await openKit(h);
  t.after(() => page.close());
  await waitCompiled(page);
  const session = await page.evaluateHandle(
    () => (window as unknown as { __kit: KitSession }).__kit,
  );
  const edit = (intent: Intent) =>
    session.evaluate((k, op) => {
      const result = k.commit([op], { author: { kind: 'ai-llm', take: 'edit' } });
      if (!result.ok) throw result.error;
    }, intent);
  const state = () => session.evaluate(k => [k.doc.value.revision, k.history.size]);
  async function cancel(field: Locator, draft: string) {
    const original = await field.inputValue();
    const before = await state();
    await field.fill(draft);
    await page.keyboard.press('Escape');
    assert.equal(await field.inputValue(), original);
    assert.deepEqual(await state(), before);
    assert.ok(await page.getByTestId(`${view}-view`).evaluate(el => el === document.activeElement));
  }
  if (view === 'ui') {
    await page.keyboard.press('ControlOrMeta+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
  } else {
    await page.locator('.vue-flow__node[data-id=osc1] header').click();
  }
  return { page, errors, session, edit, cancel };
}

it('keeps a count across a rename and lets Escape discard just the next edit', async t => {
  const { page, errors, session, edit, cancel } = await editor(t, 'sound');
  await page.getByTestId('stack-toggle').click();
  await page.getByTestId('stack-plus').click();
  const count = page.getByTestId('stack-count');
  await count.fill('1');
  await edit({ op: 'setLabel', node: 'osc1', label: 'Lead' });
  assert.equal(await count.inputValue(), '1');
  await page.keyboard.press('2');
  await page.keyboard.press('Enter');
  assert.equal(await session.evaluate(k => k.doc.value.nodes.osc1.count), 12);
  await cancel(count, '4');
  await count.press('ControlOrMeta+a');
  await count.pressSequentially('1e');
  await edit({ op: 'setLabel', node: 'osc1', label: 'Oscillator' });
  assert.ok(await count.evaluate(el => (el as HTMLInputElement).validity.badInput));
  await page.keyboard.press('Escape');
  assert.equal(await count.inputValue(), '12');
  assert.deepEqual(errors, []);
});

it('keeps a label across a count change but follows a rename and its undo', async t => {
  const { page, errors, session, edit } = await editor(t, 'sound');
  const label = page.getByTestId('module-settings').getByLabel('Label', { exact: true });
  await label.fill('Sub');
  await edit({ op: 'setCount', node: 'osc1', count: 3 });
  await page.keyboard.type(' bass');
  await page.keyboard.press('Enter');
  const saved = () => session.evaluate(k => k.doc.value.nodes.osc1.label);
  assert.equal(await saved(), 'Sub bass');
  await label.fill('Draft');
  await edit({ op: 'setLabel', node: 'osc1', label: 'Reed' });
  assert.equal(await label.inputValue(), 'Reed');
  await label.fill('Another draft');
  assert.ok(await session.evaluate(k => !!k.undo()));
  assert.equal(await label.inputValue(), 'Sub bass');
  await page.keyboard.press('Tab');
  assert.equal(await saved(), 'Sub bass');

  await session.evaluate(k => k.select(['cut1']));
  const inspector = page.getByTestId('inspector');
  await inspector.locator('.value-field[title^="hz:"]').dblclick();
  const hz = inspector.locator('.value-input');
  await hz.fill('700');
  await edit({ op: 'setValue', node: 'cut1', port: 'hz', value: 990 });
  assert.equal(await hz.inputValue(), '990');
  await hz.press('Tab');
  assert.equal(await session.evaluate(k => k.doc.value.nodes.cut1.values.hz), 990);
  assert.deepEqual(errors, []);
});

it('keeps typing while a text moves and cancels only uncommitted UI edits', async t => {
  const { page, errors, session, edit, cancel } = await editor(t, 'ui');
  const rect = { x: 40, y: 32, w: 150, h: 36 };
  await edit({ op: 'addElement', element: { id: 'heading', kind: 'text', rect, text: 'Title' } });
  await page.locator('[data-shield=heading]').click();
  const inspector = page.getByTestId('plugin-inspector');
  const name = inspector.getByLabel('Name', { exact: true });
  await name.fill('Top');
  await name.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  assert.ok(await name.evaluate(el => el === document.activeElement));
  await edit({ op: 'setRect', id: 'heading', rect: { ...rect, x: 60 } });
  await page.keyboard.type(' line');
  await page.keyboard.press('Enter');
  assert.equal(await session.evaluate(k => k.doc.value.ui.elements.heading.name), 'Top line');
  const body = inspector.locator('textarea[data-field=text]');
  await body.fill('Room');
  await edit({ op: 'setRect', id: 'heading', rect: { ...rect, x: 80 } });
  await page.keyboard.type(' size');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('[data-element=heading]').innerText(), 'Room size');
  const x = inspector.getByLabel('X', { exact: true });
  await x.press('ArrowUp');
  assert.equal(await x.inputValue(), '81');
  await cancel(x, '10');
  await cancel(name, 'New');
  await cancel(body, 'Discard');
  await cancel(inspector.locator('.text-style input[type=text].text'), '#abc123');
  assert.deepEqual(errors, []);
});
