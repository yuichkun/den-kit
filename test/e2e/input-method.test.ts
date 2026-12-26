// Typing with an input method (Japanese input) in den-kit's own fields. While a
// conversion is open, Esc cancels it and Enter confirms it: den-kit's fields
// leave those keys to the input method, so typing in place, the inspector, the
// add menu and the module search keep what was typed and stay open.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CDPSession, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const texts = (page: Page): Promise<string[]> =>
  kit(page, k =>
    Object.values<any>(k.doc.value.ui.elements)
      .filter((e: any) => e.kind === 'text')
      .map((e: any) => e.text),
  );
/** Opens a conversion in the focused field, as Japanese input does before it is confirmed. */
const compose = (cdp: CDPSession, text: string) =>
  cdp.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
/** Confirms the open conversion as `text`. */
const confirm = (cdp: CDPSession, text: string) => cdp.send('Input.insertText', { text });

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('typing with an input method', () => {
  it('keeps Esc and Enter for the conversion in the plugin text and its inspector', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const cdp = await page.context().newCDPSession(page);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=ui-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');

    // The add menu stays open while a conversion is open in its search.
    await page.keyboard.press('Shift+Space');
    await page.waitForSelector('[data-testid=insert-menu]');
    await compose(cdp, 'てき');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('[data-testid=insert-menu]').count());
    await confirm(cdp, '');
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.type('text');
    await page.keyboard.press('Enter');

    // Typing a new text: Esc and ⌘Enter during the conversion leave the text open with what was typed.
    await page.waitForSelector('.text-edit');
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.type('Bass ');
    await compose(cdp, 'おと');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+Enter');
    assert.equal(await page.locator('.text-edit').inputValue(), 'Bass おと');
    await confirm(cdp, '音');
    assert.equal(await page.locator('.text-edit').inputValue(), 'Bass 音');
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.waitForSelector('.text-edit', { state: 'detached' });
    assert.ok((await texts(page)).includes('Bass 音'));

    // An inspector field keeps the keys while a conversion is open; Esc after it hands them back.
    const name = page.locator(
      '[data-testid=plugin-inspector] .row:has(> label:text-is("Name")) input',
    );
    await name.click();
    await page.keyboard.type('Lead ');
    await compose(cdp, 'もじ');
    await page.keyboard.press('Escape');
    assert.ok(await name.evaluate(el => el === document.activeElement));
    await confirm(cdp, '文字');
    assert.equal(await name.inputValue(), 'Lead 文字');
    await page.keyboard.press('Escape');
    assert.equal(await name.inputValue(), '');
    assert.ok(await name.evaluate(el => el !== document.activeElement));
    assert.ok(await kit(page, k => !k.doc.value.ui.elements[k.selection.value[0]].name));
    await name.click();
    await page.keyboard.type('Lead ');
    await compose(cdp, 'もじ');
    await confirm(cdp, '文字');
    await page.keyboard.press('Enter');
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.ui.elements).some((e: any) => e.name === 'Lead 文字'),
      ),
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps Esc and Enter for the conversion in the module search', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const cdp = await page.context().newCDPSession(page);
    const nodes = () => kit(page, k => Object.keys(k.doc.value.nodes).length);
    const n0 = await nodes();
    await page.locator('[data-testid=sound-view]').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Tab');
    await page.waitForSelector('[data-testid=palette-search]');
    await page.keyboard.type('reverb');
    await compose(cdp, 'りば');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await nodes(), n0);
    assert.ok(await page.locator('[data-testid=palette-search]').count());
    await confirm(cdp, '');
    await page.keyboard.press('Enter');
    assert.equal(await nodes(), n0 + 1);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
