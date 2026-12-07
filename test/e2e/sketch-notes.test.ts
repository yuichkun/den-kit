// Typing a sticky note of the sketch: the note's field takes up to its limit and
// says so at the limit, instead of cutting what was typed when the note is done,
// and never keeps half of a character (an emoji) at the limit.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const LIMIT = 300;

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

/** Picks up the note tool on the patch and starts a note; returns its field. */
async function startNote(page: Page) {
  const view = page.locator('[data-testid=patch-view]');
  await view.click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('p');
  await page.waitForSelector('[data-testid=ink-bar]');
  await page.click('[data-testid=ink-bar] [data-tool=note]');
  const box = (await view.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6);
  const field = page.locator('[data-testid=ink-note-input]');
  await field.waitFor();
  return field;
}
const noteTexts = (page: Page): Promise<string[]> =>
  kit(page, k =>
    k.sketch.value.patch.filter((m: any) => m.kind === 'note').map((m: any) => m.text),
  );

describe('typing a sticky note', () => {
  it('takes text up to the limit and says so, keeping what it took', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const field = await startNote(page);
    await page.keyboard.insertText('ベース'.repeat(30));
    assert.equal(await page.locator('[data-testid=ink-note-limit]').count(), 0);
    // Pasting more than the note holds: the field stops at the limit and says so.
    await field.fill('');
    await page.keyboard.insertText('あ'.repeat(LIMIT + 100));
    assert.equal((await field.inputValue()).length, LIMIT);
    assert.equal(
      await page.locator('[data-testid=ink-note-limit]').textContent(),
      `Up to ${LIMIT} characters`,
    );
    await page.keyboard.press('Enter');
    assert.deepEqual(await noteTexts(page), ['あ'.repeat(LIMIT)]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps no half of an emoji at the limit', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const field = await startNote(page);
    // The emoji takes two of the 300: only half of it fits.
    await page.keyboard.insertText(`${'あ'.repeat(LIMIT - 1)}🎹${'い'.repeat(10)}`);
    assert.ok((await field.inputValue()).length <= LIMIT);
    await page.keyboard.press('Enter');
    const [text] = await noteTexts(page);
    assert.equal(text, 'あ'.repeat(LIMIT - 1), 'the note keeps whole characters');
    assert.equal(await page.locator('[data-ink=patch] .note span').textContent(), text);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
