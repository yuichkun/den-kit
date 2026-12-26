// The code editors (codebox and canvas) never lose code without saying so: a change to the
// work while the editor is open, and closing with code that is not applied.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { CommitOptions } from '../../src/work/history.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any, arg: any) => unknown, arg?: unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit, ${JSON.stringify(arg)})`);
const mk = (expr: string) =>
  `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i: { in: Node<'f32'> }) {\n    return { out: ${expr} };\n  },\n}));\n`;
const notice = '[data-testid=code-notice]';
const action = (name: string) => `${notice} button[data-action=${name}]`;

async function openCodebox(options: CommitOptions = {}) {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await kit(
    page,
    (k, { code, options }) =>
      k.commit(
        [
          {
            op: 'addNode',
            node: {
              id: 'box1',
              type: 'kit.codebox',
              pos: { x: 0, y: 600 },
              code,
            },
          },
        ],
        options,
      ),
    { code: mk('i.in.mul(0.5)'), options },
  );
  await page.waitForTimeout(300);
  await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
  await page.waitForSelector('[data-testid=codebox-editor]');
  return { page, errors, source: page.locator('[data-testid=codebox-source]') };
}
/** What the AI does: the same operation, from outside the editor. */
const setCode = (page: Page, code: string) =>
  kit(page, (k, c) => k.commit([{ op: 'setCode', node: 'box1', code: c }]), code);
const docCode = (page: Page) => kit(page, k => k.doc.value.nodes.box1.code);

async function openCanvas() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.keyboard.press('Control+Alt+KeyE');
  await page.waitForSelector('[data-testid=ui-view]');
  await page.keyboard.press('Control+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
  await page.keyboard.press('Shift+Space');
  await page.keyboard.type('canvas');
  await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-element=canvas1] canvas');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid=canvas-editor]');
  return { page, errors, source: page.locator('[data-testid=canvas-source]') };
}
const canvasCode = (page: Page) => kit(page, k => k.doc.value.ui.elements.canvas1.code);
const setCanvasCode = (page: Page, code: string) =>
  kit(page, (k, c) => k.commit([{ op: 'updateElement', id: 'canvas1', set: { code: c } }]), code);

describe('code editors and changes to the work', () => {
  it('codebox: an untouched editor follows the work; an edited one says so and never overwrites unasked', async () => {
    const { page, errors, source } = await openCodebox();
    // Nothing typed yet: the editor shows the new code, and its problems are about what it shows.
    await setCode(page, mk('i.in.mul(2).tanh()'));
    await page.waitForFunction(() =>
      (
        document.querySelector('[data-testid=codebox-source]') as HTMLTextAreaElement
      )?.value.includes('tanh()'),
    );
    assert.equal(await page.locator(notice).count(), 0);
    // Typed, then the work changes: the editor keeps the typing and says the work changed.
    await source.fill((await source.inputValue()).replace('mul(2)', 'mul(3)'));
    await setCode(page, mk('i.in.mul(4)'));
    await page.waitForSelector(notice);
    assert.match(await source.inputValue(), /mul\(3\)\.tanh\(\)/);
    // Apply and ⌘Enter do not overwrite the new code.
    assert.equal(await page.isDisabled('[data-testid=codebox-editor] button.primary'), true);
    await source.press('ControlOrMeta+Enter');
    assert.equal(await docCode(page), mk('i.in.mul(4)'));
    // Load the new code: the typing goes, the editor shows the work.
    await page.click(action('load'));
    assert.equal(await source.inputValue(), mk('i.in.mul(4)'));
    assert.equal(await page.locator(notice).count(), 0);
    // Again, and this time keep mine: it is applied on purpose, and undoes in one step.
    await source.fill(mk('i.in.mul(5)'));
    await setCode(page, mk('i.in.mul(6)'));
    await page.click(action('overwrite'));
    assert.equal(await docCode(page), mk('i.in.mul(5)'));
    assert.equal(await page.locator(notice).count(), 0);
    // Applying from the editor itself is not a change from outside.
    await source.fill(mk('i.in.mul(7)'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal(await docCode(page), mk('i.in.mul(7)'));
    await page.waitForTimeout(100);
    assert.equal(await page.locator(notice).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('codebox: emptied code is what the editor shows and keeps, applied or set from outside', async () => {
    const { page, errors, source } = await openCodebox();
    // Emptied and applied: the editor shows the empty code and has nothing left to apply.
    await source.fill('');
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal(await docCode(page), '');
    assert.equal(await source.inputValue(), '');
    await source.press('Escape');
    await page.waitForSelector('[data-testid=codebox-editor]', { state: 'detached' });
    // Opened again over other code, untouched, it follows the work as it is emptied.
    await setCode(page, mk('i.in.mul(2)'));
    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    await page.waitForSelector('[data-testid=codebox-editor]');
    await setCode(page, '');
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid=codebox-source]') as HTMLTextAreaElement)?.value ===
        '',
    );
    assert.equal(await page.locator(notice).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('canvas: an untouched editor follows the work; an edited one says so', async () => {
    const { page, errors, source } = await openCanvas();
    await setCanvasCode(page, 'export default (ctx, f) => {};\n');
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid=canvas-source]') as HTMLTextAreaElement)?.value ===
        'export default (ctx, f) => {};\n',
    );
    await source.fill('export default (ctx, f) => { /* mine */ };\n');
    await setCanvasCode(page, 'export default (ctx, f) => { /* ai */ };\n');
    await page.waitForSelector(notice);
    assert.equal(await page.isDisabled('[data-testid=canvas-apply]'), true);
    await source.press('ControlOrMeta+Enter');
    assert.equal(await canvasCode(page), 'export default (ctx, f) => { /* ai */ };\n');
    await page.click(action('overwrite'));
    assert.equal(await canvasCode(page), 'export default (ctx, f) => { /* mine */ };\n');
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('when the object being edited leaves the work', () => {
  for (const [kind, open, read] of [
    ['codebox', openCodebox, docCode],
    ['canvas', openCanvas, canvasCode],
  ] as const) {
    it(`${kind}: undo keeps the draft, redo lets it apply to the restored object`, async () => {
      const { page, source, errors } = await open();
      const editor = page.getByTestId(`${kind}-editor`);
      const edit = `${await source.inputValue()}\n// in progress`;
      await source.fill(edit);
      if (kind === 'codebox') await editor.getByRole('button', { name: '+ input' }).click();
      else await editor.locator('header').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('ControlOrMeta+z');
      assert.match(await editor.getByRole('alert').innerText(), /no longer in the current work/);
      assert.equal(await source.inputValue(), edit);
      assert.ok(await editor.locator('header button.primary').isDisabled());
      assert.ok(await editor.getByRole('button', { name: 'Template' }).isDisabled());
      await source.press('ControlOrMeta+Enter');
      await source.press('Escape');
      assert.equal(await page.locator(action('apply')).count(), 0);
      await page.click(action('keep'));
      await editor.locator('header').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('ControlOrMeta+Shift+z');
      assert.equal(await page.locator(notice).count(), 0);
      assert.equal(await source.inputValue(), edit);
      if (kind === 'codebox') assert.equal(await editor.locator('.port').count(), 3);
      await source.press('ControlOrMeta+Enter');
      assert.equal(await read(page), edit);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  it('a port rename still carries its cable after undoing removal of the codebox', async () => {
    const { page, errors } = await openCodebox();
    const editor = page.getByTestId('codebox-editor');
    await kit(page, k =>
      k.commit([
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
      ]),
    );
    await editor.locator('.port input').first().fill('audio');
    await kit(page, k =>
      k.commit([{ op: 'removeNode', id: 'box1' }], { author: { kind: 'ai-llm', take: 'remove' } }),
    );
    assert.ok(await editor.getByRole('alert').isVisible());
    await editor.locator('header').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('ControlOrMeta+z');
    await editor.locator('header button.primary').click();
    assert.equal(
      await kit(
        page,
        k => Object.values<any>(k.doc.value.edges).find(e => e.to.node === 'box1')?.to.port,
      ),
      'audio',
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a different work with the same canvas id cannot run or receive the draft', async () => {
    const { page, source, errors } = await openCanvas();
    const saved = await canvasCode(page);
    const settings = page.getByTestId('canvas-editor').locator('aside textarea');
    await settings.fill('{"speed":2}');
    await kit(page, k => k.replace({ ...k.doc.value, name: 'Copy' }, 'Open'));
    assert.ok(await page.locator(notice).isVisible());
    assert.equal(await page.locator('[data-testid=canvas-editor] .preview canvas').count(), 0);
    assert.equal(await settings.inputValue(), '{"speed":2}');
    await source.fill('// another edit');
    await source.press('ControlOrMeta+Enter');
    assert.equal(await canvasCode(page), saved);
    await source.press('Escape');
    await page.click(action('discard'));
    assert.equal(await page.getByTestId('canvas-editor').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('closes a clean editor without asking when its codebox goes away', async () => {
    const { page, errors } = await openCodebox();
    await kit(page, k => k.commit([{ op: 'removeNode', id: 'box1' }]));
    assert.equal(await page.getByTestId('codebox-editor').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  async function replaceCodebox(page: Page, code: string) {
    assert.equal(
      await kit(
        page,
        (k, code) =>
          k.commit(
            [
              { op: 'removeNode', id: 'box1' },
              {
                op: 'addNode',
                node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 }, code },
              },
            ],
            { author: { kind: 'ai-llm', take: 'replace' } },
          ).ok,
        code,
      ),
      true,
    );
  }

  it('only the original codebox can take the draft when the same id and code are reused', async () => {
    const { page, source, errors } = await openCodebox();
    const saved = await docCode(page);
    const edit = mk('i.in.mul(3)');
    await source.fill(edit);
    await replaceCodebox(page, saved);
    assert.ok(await page.locator(notice).isVisible());
    await source.press('ControlOrMeta+Enter');
    assert.equal(await docCode(page), saved);
    await kit(page, k => k.undo());
    assert.equal(await page.locator(notice).count(), 0);
    await source.press('ControlOrMeta+Enter');
    assert.equal(await docCode(page), edit);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the draft off a replacement when the original AI request continues', async () => {
    const request = { author: { kind: 'ai-llm', take: 'create' }, group: 'create' } as const;
    const { page, source, errors } = await openCodebox(request);
    const saved = await docCode(page);
    await source.fill(mk('i.in.mul(3)'));
    await replaceCodebox(page, saved);
    assert.ok(await page.locator(notice).isVisible());
    // The first request moves to the top of Undo, but its add predates the replacement.
    await kit(
      page,
      (k, options) => k.commit([{ op: 'move', node: 'box1', pos: { x: 50, y: 600 } }], options),
      request,
    );
    assert.equal(await kit(page, k => k.history.peek().group), request.group);
    await source.press('ControlOrMeta+Enter');
    assert.equal(await docCode(page), saved);
    assert.ok(await page.locator(notice).isVisible());
    // The replacement leaves a full stack before the older add.
    await kit(page, k => {
      k.history.limit = 2;
      k.commit([{ op: 'move', node: 'box1', pos: { x: 60, y: 600 } }]);
    });
    assert.ok(await page.locator(notice).isVisible());
    await kit(page, k => k.commit([{ op: 'move', node: 'box1', pos: { x: 70, y: 600 } }]));
    assert.ok(await page.locator(notice).isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the original and its replacement apart when their adds leave the undo stack', async () => {
    const { page, source, errors } = await openCodebox();
    const saved = await docCode(page);
    await source.fill(mk('i.in.mul(3)'));
    // Fill the undo stack with two edits instead of hundreds.
    await kit(page, k => {
      k.history.limit = 2;
    });
    const move = (x: number) =>
      kit(
        page,
        (k, x) => {
          k.commit([{ op: 'setName', name: 'At ' + x }]);
          k.commit([{ op: 'move', node: 'box1', pos: { x, y: 600 } }]);
        },
        x,
      );
    await move(20);
    assert.equal(await page.locator(notice).count(), 0);
    await replaceCodebox(page, saved);
    assert.ok(await page.locator(notice).isVisible());
    await kit(page, k => k.undo());
    assert.equal(await page.locator(notice).count(), 0);
    await kit(page, k => k.redo());
    await move(40);
    assert.ok(await page.locator(notice).isVisible());
    await source.press('ControlOrMeta+Enter');
    assert.equal(await docCode(page), saved);
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('closing a code editor with code that is not applied', () => {
  it('codebox: Esc, Close and a click outside ask first; nothing to apply closes at once', async () => {
    const { page, errors, source } = await openCodebox();
    const before = await docCode(page);
    await source.fill(mk('i.in.mul(0.6)'));
    for (const close of [
      () => source.press('Escape'),
      () => page.click('[data-testid=codebox-editor] header button:text-is("Close")'),
      () => page.mouse.click(5, 450),
    ]) {
      await close();
      await page.waitForSelector(notice);
      assert.equal(await page.locator('[data-testid=codebox-editor]').count(), 1);
      // Keep editing: the question goes, the typing stays.
      await page.click(action('keep'));
      assert.equal(await page.locator(notice).count(), 0);
      assert.equal(await source.inputValue(), mk('i.in.mul(0.6)'));
    }
    // Esc answers the question as "keep editing".
    await source.press('Escape');
    await page.waitForSelector(notice);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(notice).count(), 0);
    assert.equal(await page.locator('[data-testid=codebox-editor]').count(), 1);
    // Discard: the editor closes and the work is as it was.
    await source.press('Escape');
    await page.click(action('discard'));
    await page.waitForSelector('[data-testid=codebox-editor]', {
      state: 'detached',
    });
    assert.equal(await docCode(page), before);
    // Apply and close.
    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    await source.fill(mk('i.in.mul(0.7)'));
    await source.press('Escape');
    await page.click(action('apply'));
    await page.waitForSelector('[data-testid=codebox-editor]', {
      state: 'detached',
    });
    assert.equal(await docCode(page), mk('i.in.mul(0.7)'));
    // Nothing to apply: Esc closes at once.
    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    await source.press('Escape');
    await page.waitForSelector('[data-testid=codebox-editor]', {
      state: 'detached',
    });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('canvas: a click outside, Esc and Template ask first', async () => {
    const { page, errors, source } = await openCanvas();
    const before = await canvasCode(page);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\n// my edit\n');
    await page.mouse.click(10, 300);
    await page.waitForSelector(notice);
    assert.equal(await page.locator('[data-testid=canvas-editor]').count(), 1);
    await page.click(action('keep'));
    // Template asks before it replaces the typing.
    await page.click('[data-testid=canvas-editor] header button:text-is("Template")');
    await page.waitForSelector(notice);
    assert.match(await source.inputValue(), /my edit/);
    await page.click(action('keep'));
    assert.match(await source.inputValue(), /my edit/);
    await page.click('[data-testid=canvas-editor] header button:text-is("Template")');
    await page.click(action('replace'));
    assert.doesNotMatch(await source.inputValue(), /my edit/);
    // Discard from Esc.
    await source.press('ControlOrMeta+End');
    await page.keyboard.type('\n// again\n');
    await source.press('Escape');
    await page.click(action('discard'));
    await page.waitForSelector('[data-testid=canvas-editor]', {
      state: 'detached',
    });
    assert.equal(await canvasCode(page), before);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
