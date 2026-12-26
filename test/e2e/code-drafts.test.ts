// Code, codebox and canvas ask before losing edits when the work changes, the editor
// closes, the app quits or the person leaves the tab.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { openKit, reloadKit, startHarness, waitCompiled, type Harness } from './harness.ts';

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
// Check the browser's leave guard without closing the editor.
const canLeaveTab = (page: Page) =>
  page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })));

type Options = Parameters<typeof openKit>[1];

async function openCodebox(options?: Options) {
  const { page, errors } = await openKit(h, options);
  await waitCompiled(page);
  await kit(
    page,
    (k, code) =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            pos: { x: 0, y: 600 },
            code,
            // An edit from kit_apply_ops can give the port fields in either order.
            ports: {
              inputs: [{ type: 'signal', id: 'in' }],
              outputs: [{ type: 'signal', id: 'out' }],
            },
          },
        },
      ]),
    mk('i.in.mul(0.5)'),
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

async function openCanvas(options?: Options) {
  const { page, errors } = await openKit(h, options);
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
  it('codebox: a port edit counts as a draft, the order of its fields does not', async () => {
    const { page, errors, source } = await openCodebox();
    const editor = page.getByTestId('codebox-editor');
    const apply = editor.getByRole('button', { name: 'Apply', exact: true });
    const type = editor.locator('.port select').first();
    assert.ok(await apply.isDisabled());
    const revision = await kit(page, k => k.doc.value.revision);
    await source.press('ControlOrMeta+Enter');
    assert.equal(await kit(page, k => k.doc.value.revision), revision);
    await type.selectOption('gate');
    assert.ok(await apply.isEnabled());
    assert.equal(await canLeaveTab(page), false);
    await type.selectOption('signal');
    assert.ok(await apply.isDisabled());
    assert.equal(await canLeaveTab(page), true);
    assert.deepEqual(errors, []);
    await page.close();
  });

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

async function openFile(options?: Options) {
  const { page, errors } = await openKit(h, options);
  await page.getByTestId('view-code').click();
  return { page, errors, source: page.getByTestId('file-text') };
}

it('checks an AI edit between the two quit calls before stopping AI', async () => {
  const { page } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.0.0', update: { state: 'off' } }),
  });
  await waitCompiled(page);
  const result = await kit(page, async k => {
    const desktop = window as unknown as {
      __denKitBeforeQuit(): Promise<boolean>;
      __denKitAfterQuit(): Promise<boolean>;
    };
    const shell = window.denKitShell!;
    const storage = shell.storage;
    const key = 'den-kit:editor:work';
    let blocked = false;
    shell.storage = async request => {
      if (blocked && request.op === 'write' && request.key === key) throw Error('Disk full');
      return storage(request);
    };
    const atStop: Promise<unknown>[] = [];
    const stop = k.llm.stop.bind(k.llm);
    k.llm.stop = () => {
      // Read synchronously from the fixture, before pagehide or a later autosave can help.
      atStop.push(storage({ op: 'read', key }));
      stop();
    };
    const quit = async (name: string, fail: boolean) => {
      if (!(await desktop.__denKitBeforeQuit())) throw Error('Unexpected draft');
      blocked = fail;
      const edit = k.commit([{ op: 'setName', name }], {
        author: { kind: 'ai-llm', take: 'test' },
      });
      if (!edit.ok) throw edit.error;
      return desktop.__denKitAfterQuit();
    };
    const failed = await quit('Late edit', true);
    const stopped = atStop.length;
    blocked = false;
    const retried = await quit('One more edit', false);
    return { failed, stopped, retried, saved: await Promise.all(atStop) };
  });
  assert.equal(result.failed, false);
  assert.equal(result.stopped, 0);
  assert.equal(result.retried, true);
  assert.equal(result.saved.length, 1);
  assert.equal(JSON.parse(JSON.parse(result.saved[0]).text).name, 'One more edit');
  await page.close();
});

for (const [name, open, keep] of [
  ['Code', openFile, 'ControlOrMeta+s'],
  ['codebox', openCodebox, 'ControlOrMeta+Enter'],
  ['canvas', openCanvas, 'ControlOrMeta+Enter'],
] as const) {
  const marker = '// my unfinished edit';
  it(`${name}: canceling quit keeps the draft, and keeping the edit lets the app quit quietly`, async () => {
    const { page, source } = await open({
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, { version: '0.0.0', update: { state: 'off' } }),
    });
    const quit = () => page.evaluate('window.__denKitBeforeQuit()');
    const saved = () =>
      page.evaluate<string>("denKitShell.storage({ op: 'read', key: 'den-kit:editor:work' })");
    const questions: string[] = [];
    page.on('dialog', async dialog => {
      questions.push(dialog.type());
      await dialog.dismiss();
    });
    assert.equal(await quit(), true, 'Opening the editor alone leaves no draft');
    const edit = `${await source.inputValue()}\n${marker}`;
    await source.fill(edit);
    assert.equal(await quit(), false);
    assert.equal(await source.inputValue(), edit);
    await source.press(keep);
    assert.equal(await quit(), true);
    assert.ok((await saved()).includes(marker));
    assert.deepEqual(questions, ['confirm']);
    await page.close();
  });

  it(`${name}: canceling tab close keeps the edit, and a kept edit survives reload`, async () => {
    const { page, source } = await open();
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    assert.equal(await canLeaveTab(page), true, 'Opening the editor alone leaves no draft');
    const edit = `${await source.inputValue()}\n${marker}`;
    await source.fill(edit);
    const [question] = await Promise.all([
      page.waitForEvent('dialog'),
      page.close({ runBeforeUnload: true }),
    ]);
    assert.equal(question.type(), 'beforeunload');
    await question.dismiss();
    assert.equal(await source.inputValue(), edit);
    await source.press(keep);
    const questions: string[] = [];
    page.on('dialog', async dialog => {
      questions.push(dialog.type());
      await dialog.accept();
    });
    await reloadKit(page);
    assert.deepEqual(questions, []);
    await page.waitForFunction('!!window.__kit');
    assert.ok((await kit(page, k => JSON.stringify(k.doc.value))).includes(marker));
    await page.close();
  });
}
