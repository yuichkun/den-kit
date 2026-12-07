// A Comment's text is written on the patch, and a double-click on a module adds nothing.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const nodeIds = (page: Page) => kit(page, k => Object.keys(k.doc.value.nodes).sort());
const textOf = (page: Page) => kit(page, k => k.doc.value.nodes.comment1?.text);
const UNDO = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
const SEARCH = '[data-testid=palette-search]';
const EDIT = '[data-testid=comment-edit]';
const NOTE = '.vue-flow__node[data-id="comment1"] .note';
/** A spot on the patch with no module or cable under it. */
async function emptySpot(page: Page) {
  const box = (await page.locator('[data-testid=patch-view] .vue-flow__pane').boundingBox())!;
  for (let y = box.y + box.height - 30; y > box.y; y -= 40)
    for (let x = box.x + 30; x < box.x + box.width; x += 40)
      if (
        await page.evaluate(
          ([px, py]) => {
            const at = document.elementFromPoint(px!, py!);
            return (
              !!at?.closest('.vue-flow__pane') && !at.closest('.vue-flow__node, .vue-flow__edge')
            );
          },
          [x, y],
        )
      )
        return { x, y };
  throw new Error('no empty spot on the patch');
}
async function addComment(page: Page) {
  const empty = await emptySpot(page);
  await page.mouse.click(empty.x, empty.y);
  await page.keyboard.press('Tab');
  await page.fill(SEARCH, 'comment');
  await page.keyboard.press('Enter');
  await page.locator(NOTE).waitFor();
  assert.equal(await textOf(page), '');
}

describe('comment on the patch', () => {
  it('a double-click opens its text for typing; leaving the field saves it as one undo step', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await addComment(page);
    const ids = await nodeIds(page);

    await page.locator(NOTE).dblclick();
    await page.locator(EDIT).waitFor();
    assert.equal(await page.locator(SEARCH).count(), 0, 'the add-module search stays closed');
    assert.ok(await page.evaluate(() => document.activeElement?.matches('textarea.note-edit')));
    await page.keyboard.type('Bass line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('filter opens with the note');
    // Keys typed in the field are text: Backspace takes a letter, not the module.
    await page.keyboard.type('s');
    await page.keyboard.press('Backspace');
    assert.equal(await textOf(page), '', 'nothing is saved while typing');

    const empty = await emptySpot(page);
    await page.mouse.click(empty.x, empty.y);
    assert.equal(await textOf(page), 'Bass line\nfilter opens with the note');
    assert.equal(await page.locator(EDIT).count(), 0);
    assert.equal(await page.locator(NOTE).innerText(), 'Bass line\nfilter opens with the note');
    assert.deepEqual(await nodeIds(page), ids);

    await page.keyboard.press(UNDO);
    assert.equal(await textOf(page), '');
    assert.deepEqual(await nodeIds(page), ids, 'the comment itself is still there');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Enter on the selected comment opens its text; ⌘Enter saves, Esc leaves it as it was', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await addComment(page);
    assert.deepEqual(await kit(page, k => k.selection.value), ['comment1']);

    await page.keyboard.press('Enter');
    await page.locator(EDIT).waitFor();
    assert.ok(
      await page.evaluate(() => document.activeElement?.matches('textarea.note-edit')),
      'Enter goes to the comment, not to the AI prompt',
    );
    await page.keyboard.type('First');
    await page.keyboard.press('ControlOrMeta+Enter');
    assert.equal(await textOf(page), 'First');
    assert.equal(await page.locator(EDIT).count(), 0);

    // Opened again, the text is selected: typing replaces it; Esc drops what was typed.
    await page.keyboard.press('Enter');
    await page.locator(EDIT).waitFor();
    assert.equal(await page.locator(EDIT).inputValue(), 'First');
    await page.keyboard.type('Second');
    assert.equal(await page.locator(EDIT).inputValue(), 'Second');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(EDIT).count(), 0);
    assert.equal(await textOf(page), 'First');
    assert.deepEqual(
      await kit(page, k => k.selection.value),
      ['comment1'],
      'Esc closes the field and keeps the selection',
    );
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('double-click on the patch', () => {
  it('opens the add-module search on the empty patch only, not on a module or a cable', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const ids = await nodeIds(page);
    const moduleId = await kit(
      page,
      k => Object.values<any>(k.doc.value.nodes).find((n: any) => n.type !== 'kit.part').id,
    );

    await page.locator(`.vue-flow__node[data-id="${moduleId}"] header`).dblclick();
    assert.equal(await page.locator(SEARCH).count(), 0, 'a module title opens no search');
    const box = (await page.locator(`.vue-flow__node[data-id="${moduleId}"]`).boundingBox())!;
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height - 4);
    assert.equal(await page.locator(SEARCH).count(), 0, 'a module body opens no search');

    const cable = await page.evaluate(() => {
      const path = document.querySelector<SVGPathElement>('.vue-flow__edge path');
      if (!path) return null;
      const p = path.getPointAtLength(path.getTotalLength() / 2);
      const m = path.getScreenCTM()!;
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    });
    assert.ok(cable, 'the starter has a cable');
    assert.ok(
      await page.evaluate(
        ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('.vue-flow__edge'),
        [cable.x, cable.y],
      ),
      'the point is on a cable',
    );
    await page.mouse.dblclick(cable.x, cable.y);
    assert.equal(await page.locator(SEARCH).count(), 0, 'a cable opens no search');
    assert.deepEqual(await nodeIds(page), ids);

    const empty = await emptySpot(page);
    await page.mouse.dblclick(empty.x, empty.y);
    await page.locator(SEARCH).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  });
});
