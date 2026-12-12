// Tab in den-kit's code editors (a codebox's, a canvas's and the Project tab's)
// indents as typing would: what is typed right after it lands after the indent,
// and ⌘Z takes back the indent and what was typed before it, step by step.
// In Project, leaving the view or creating a file asks before dropping a draft.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

it('asks before deleting an empty project file and respects cancellation', async () => {
  const { page, errors } = await openKit(h);
  await page.getByTestId('view-project').click();
  const path = 'src/parts/empty.ts';
  await page.getByPlaceholder('src/parts/new.ts').fill(path);
  await page.getByTestId('project-files').getByRole('button', { name: 'New', exact: true }).click();
  const file = page.locator(`[data-file="${path}"]`);
  const remove = page
    .getByTestId('project-view')
    .getByRole('button', { name: 'Delete', exact: true });
  for (const accept of [false, true]) {
    let prompt = '';
    page.once('dialog', async dialog => {
      prompt = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    await remove.click();
    assert.ok(prompt.includes(`Delete ${path}`));
    assert.equal(await file.count(), accept ? 0 : 1);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

it('asks before losing a project draft to another view or a new file', async () => {
  const { page, errors } = await openKit(h);
  await page.getByTestId('view-project').click();
  const field = page.getByTestId('file-text');
  const path = 'src/parts/second.ts';
  const create = page
    .getByTestId('project-files')
    .getByRole('button', { name: 'New', exact: true });
  const file = page.locator(`[data-file="${path}"]`);
  const prompts: string[] = [];
  let discard = false;
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());
    if (discard) await dialog.accept();
    else await dialog.dismiss();
  });
  await field.fill('my draft');
  await page.getByTestId('view-patch').click();
  assert.equal(await field.inputValue(), 'my draft');
  await page.keyboard.press('Control+Alt+KeyE');
  assert.equal(await field.inputValue(), 'my draft');
  await page.getByPlaceholder('src/parts/new.ts').fill(path);
  await create.click();
  assert.equal(await file.count(), 0);
  assert.equal(await field.inputValue(), 'my draft');
  assert.equal(prompts.length, 3);
  assert.ok(prompts.every(message => message.includes('without keeping')));
  discard = true;
  await create.click();
  assert.equal(await file.count(), 1);
  assert.equal(await field.inputValue(), '');
  assert.equal(prompts.length, 4);
  await field.fill('export const value = 1;');
  await page.getByTestId('file-keep').click();
  await page.getByTestId('view-patch').click();
  await page.getByTestId('patch-view').waitFor();
  assert.equal(prompts.length, 4, 'leaving a kept file needs no confirmation');
  await page.getByTestId('view-project').click();
  await file.click();
  assert.equal(await field.inputValue(), 'export const value = 1;');
  assert.deepEqual(errors, []);
  await page.close();
});

/** Types at the end of the code, indents in the middle of it, types on, then takes it all back. */
async function indentAndUndo(page: Page, field: Locator) {
  const original = await field.inputValue();
  await field.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('abcdef');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Tab');
  await page.keyboard.type('X');
  const typed = await field.inputValue();
  assert.ok(typed.startsWith(original), 'the code before stays as it was');
  assert.equal(typed.slice(original.length), 'abc  Xdef', 'what is typed after Tab follows it');
  for (let i = 0; i < 12; i++) await page.keyboard.press('ControlOrMeta+KeyZ');
  const undone = await field.inputValue();
  assert.ok(
    undone === original,
    `⌘Z takes back the indent and the typing (left at the end: ${JSON.stringify(undone.slice(original.length - 10))})`,
  );
}

describe('Tab in the code editors', () => {
  it("indents a codebox's code as typing does", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => {
      k.commit([
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 } } },
      ]);
      k.select(['box1']);
    });
    await page.click('[data-testid=inspector] button:text-is("Edit code")');
    await page.waitForSelector('[data-testid=codebox-editor]');
    await indentAndUndo(page, page.locator('[data-testid=codebox-source]'));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("indents a canvas's code as typing does", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('canvas');
    await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-element=canvas1] canvas');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=canvas-editor]');
    await indentAndUndo(page, page.locator('[data-testid=canvas-source]'));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("indents a project file's text as typing does", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.click('[data-testid=view-project]');
    await page.waitForSelector('[data-testid=project-view]');
    await indentAndUndo(page, page.locator('[data-testid=file-text]'));
    assert.deepEqual(errors, []);
    await page.close();
  });
});

it('reports whether copying the processor actually succeeds', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('view-code').click();
  const copy = page.getByTestId('code-view').getByRole('button', { name: 'Copy' });
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
    });
  });
  await copy.click();
  await page.getByTestId('toast').filter({ hasText: 'Could not copy' }).waitFor();
  assert.equal(await page.getByText('Copied the generated processor.').count(), 0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          (window as any).copied = text;
        },
      },
    });
  });
  await copy.click();
  await page.getByText('Copied the generated processor.').waitFor();
  assert.equal(
    await page.evaluate(() => (window as any).copied),
    await kit(page, k => k.generated.value.source),
  );
  assert.deepEqual(errors, []);
  await page.close();
});
