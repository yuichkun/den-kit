// Writing, correcting and moving notes on the patch, including their text limit and sketch history.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const LIMIT = 300;

let h: Harness;
before(async () => {
  // Show the sketch tools without connecting a model.
  h = await startHarness({ localBrowser: true });
});
after(async () => {
  await h?.close();
});

/** Pick up a writing tool on the patch and start a mark. */
async function startNote(page: Page, tool: 'note' | 'text' = 'note') {
  const view = page.locator('[data-testid=patch-view]');
  await view.click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('p');
  await page.waitForSelector('[data-testid=ink-bar]');
  await page.click(`[data-testid=ink-bar] [data-tool=${tool}]`);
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
  it('gives sticky notes paper and draws text as outlined letters in the chosen color', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const pane = (await page.locator('.vue-flow__pane').boundingBox())!;
    await page.keyboard.press('p');
    await page.getByTitle('yellow', { exact: true }).click();
    const field = page.getByTestId('ink-note-input');
    for (const [kind, x] of [
      ['note', 40],
      ['text', 260],
    ] as const) {
      await page.click(`[data-tool=${kind}]`);
      await page.mouse.click(pane.x + x, pane.y + pane.height - 160);
      await field.fill('More resonance');
      await field.press('Enter');
    }
    const box = (kind: string) => page.locator(`[data-ink=patch] [data-kind=${kind}] .note`);
    const surface = (el: Element) => {
      const s = getComputedStyle(el);
      return { paper: s.backgroundColor, border: s.borderWidth, shadow: s.boxShadow };
    };
    const note = await box('note').evaluate(surface);
    assert.notEqual(note.paper, 'rgba(0, 0, 0, 0)');
    assert.equal(note.border, '2px');
    assert.notEqual(note.shadow, 'none');
    assert.deepEqual(await box('text').evaluate(surface), {
      paper: 'rgba(0, 0, 0, 0)',
      border: '0px',
      shadow: 'none',
    });
    // Give the theme token a distinct value to check that both renderings follow it.
    const halo = 'rgb(10, 20, 30)';
    await box('text').evaluate((el, color) => el.style.setProperty('--note-halo', color), halo);
    const letters = (el: Element) => {
      const s = getComputedStyle(el);
      return {
        color: s.color,
        outlined: parseFloat(s.webkitTextStrokeWidth) > 0,
        stroke: s.webkitTextStrokeColor,
      };
    };
    const saved = await box('text').locator('span').evaluate(letters);
    assert.deepEqual(saved, { color: 'rgb(255, 209, 102)', outlined: true, stroke: halo });
    await box('text').click();
    assert.deepEqual(await field.evaluate(letters), saved);
    assert.deepEqual(errors, []);
    await page.close();
  });

  for (const kind of ['note', 'text'] as const) {
    it(`reopens the same ${kind}, cancels with Escape and undoes a correction in one step`, async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const field = await startNote(page, kind);
      await field.fill('louder');
      await field.press('Enter');
      const mark = page.locator('[data-ink=patch] [data-mark]');
      const id = await mark.getAttribute('data-mark');
      await mark.locator('.note').click();
      assert.equal(await mark.count(), 1);
      assert.equal(await field.inputValue(), 'louder');
      await field.fill('discard this');
      await field.press('Escape');
      assert.equal(await mark.locator('.note').innerText(), 'louder');
      await page.click(`[data-tool=${kind === 'note' ? 'text' : 'note'}]`);
      await mark.locator('.note').click();
      await field.fill('quieter');
      await field.press('Enter');
      assert.equal(await mark.locator('.note').innerText(), 'quieter');
      await page.keyboard.press('Control+z');
      assert.equal(await mark.locator('.note').innerText(), 'louder');
      await page.keyboard.press('Control+Shift+z');
      assert.equal(await mark.locator('.note').innerText(), 'quieter');
      assert.equal(await mark.getAttribute('data-mark'), id);
      assert.deepEqual(errors, []);
      await page.close();
    });

    it(`drags a ${kind} with the other writing tool and undoes the whole drag`, async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const field = await startNote(page, kind);
      await field.fill('louder');
      await field.press('Enter');
      await page.click(`[data-tool=${kind === 'note' ? 'text' : 'note'}]`);
      const mark = page.locator('[data-ink=patch] [data-mark]');
      const note = mark.locator('.note');
      const size = () =>
        mark
          .locator('foreignObject')
          .evaluate(el => [el.getAttribute('width'), el.getAttribute('height')]);
      const originalSize = await size();
      const before = (await note.boundingBox())!;
      await note.hover();
      await page.mouse.down();
      await page.mouse.move(before.x + before.width / 2 - 72, before.y + before.height / 2 + 42, {
        steps: 8,
      });
      await page.mouse.up();
      assert.equal(await mark.count(), 1);
      assert.equal(await field.count(), 0);
      const after = (await note.boundingBox())!;
      assert.ok(Math.abs(after.x - before.x + 72) < 2 && Math.abs(after.y - before.y - 42) < 2);
      assert.deepEqual(await size(), originalSize);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await note.boundingBox(), before);
      await page.keyboard.press('Control+Shift+z');
      assert.deepEqual(await note.boundingBox(), after);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  it('keeps a sent note in place and closed under the writing tools', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const field = await startNote(page);
    await field.fill('louder');
    await field.press('Enter');
    await kit(page, k => k.markSent([k.marksHere('patch')[0].id], 'request'));
    const sent = page.locator('[data-ink=patch] .mark.sent .note');
    const before = (await sent.boundingBox())!;
    await sent.click();
    assert.equal(await field.count(), 0);
    await sent.hover();
    await page.mouse.down();
    await page.mouse.move(before.x - 40, before.y - 40);
    await page.mouse.up();
    assert.deepEqual(await sent.boundingBox(), before);
    assert.equal(await page.locator('[data-ink=patch] [data-mark]').count(), 1);
    assert.deepEqual(errors, []);
    await page.close();
  });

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
