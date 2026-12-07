// A codebox that does not compile is marked "!" on the patch and its editor lists the
// problem at its line, wherever it is: on its own, as copies (×N), inside a part, as
// copies inside a part, and in a part inside a part. Fixing the code clears both.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

const BAD =
  "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i: { in: Node<'f32'> }) {\n    return { out: i.in.mul('x') };\n  },\n}));\n";
const GOOD =
  "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i: { in: Node<'f32'> }) {\n    return { out: i.in.mul(0.5) };\n  },\n}));\n";

/** The modules marked "!" in the view now on screen. */
const marked = (page: Page) =>
  page.$$eval('.vue-flow__node', els =>
    els
      .filter(e => e.querySelector('.badge'))
      .map(e => e.getAttribute('data-id'))
      .sort(),
  );
/** What the codebox editor of `id` (in the view now on screen) lists under Problems. */
async function problems(page: Page, id: string): Promise<string[]> {
  await page.locator(`.vue-flow__node[data-id="${id}"] button.code`).click();
  await page.waitForSelector('[data-testid=codebox-editor]');
  const listed = await page.locator('[data-testid=codebox-issue]').allInnerTexts();
  await page.click('[data-testid=codebox-editor] button:text-is("Close")');
  await page.waitForSelector('[data-testid=codebox-editor]', { state: 'detached' });
  return listed;
}
async function enter(page: Page, path: string[]) {
  await kit(page, k => k.leavePart(Infinity));
  for (const id of path)
    assert.ok(await page.evaluate(`window.__kit.enterPart(${JSON.stringify(id)})`));
  await page.waitForTimeout(300);
}
async function setCode(page: Page, code: string) {
  await page.evaluate(
    `window.__kit.commit([{ op: 'setCode', node: 'box1', code: ${JSON.stringify(code)} }])`,
  );
  return waitCompiled(page);
}

/** box1 between gain1 and out1, with code that has a type error on line 4. */
async function withBadBox() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await kit(page, k =>
    k.commit([
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 } } },
      { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
      {
        op: 'connect',
        from: { node: 'box1', port: 'out' },
        to: { node: 'out1', port: 'left' },
        replace: true,
      },
    ]),
  );
  assert.equal((await setCode(page, BAD)).status, 'error');
  return { page, errors };
}

/**
 * At each place (the chain of part uses entered from the main patch), the module
 * marked "!" while the code is bad; the last place shows box1 itself. Then the
 * code is fixed and every mark and problem goes away.
 */
async function checkEverywhere(page: Page, places: Array<{ path: string[]; mark: string }>) {
  const status = await waitCompiled(page);
  assert.equal(status.status, 'error');
  assert.equal(status.message, 'Fix the codebox errors.');
  for (const { path, mark } of places) {
    await enter(page, path);
    assert.deepEqual(await marked(page), [mark], `marked at [${path.join(' › ')}]`);
  }
  const listed = await problems(page, 'box1');
  assert.equal(listed.length, 1, `one problem, not one per copy: ${listed.join(' | ')}`);
  assert.match(listed[0]!, /^L4\b/);
  assert.match(listed[0]!, /string/);
  // The AI is told where the problem is in terms of the patch as drawn.
  const inside = [...places.at(-1)!.path, 'box1'];
  const issues = await kit(page, k =>
    k.issues.value
      .filter((i: any) => i.line === 4)
      .map((i: any) => ({ node: i.node, path: i.path })),
  );
  assert.deepEqual(issues, [{ node: inside[0], path: inside.length > 1 ? inside : undefined }]);

  assert.equal((await setCode(page, GOOD)).status, 'ok');
  for (const { path } of places) {
    await enter(page, path);
    assert.deepEqual(await marked(page), [], `nothing marked at [${path.join(' › ')}]`);
  }
  assert.deepEqual(await problems(page, 'box1'), []);
}

describe('codebox compile errors', () => {
  it('on its own', async () => {
    const { page } = await withBadBox();
    await checkEverywhere(page, [{ path: [], mark: 'box1' }]);
    await page.close();
  });

  it('as copies (×3)', async () => {
    const { page } = await withBadBox();
    await kit(page, k => k.commit([{ op: 'setCount', node: 'box1', count: 3 }]));
    await checkEverywhere(page, [{ path: [], mark: 'box1' }]);
    await page.close();
  });

  it('inside a part', async () => {
    const { page } = await withBadBox();
    await kit(page, k =>
      k.commit([{ op: 'makePart', ids: ['box1'], name: 'Boxy', node: 'boxy1' }]),
    );
    await checkEverywhere(page, [
      { path: [], mark: 'boxy1' },
      { path: ['boxy1'], mark: 'box1' },
    ]);
    await page.close();
  });

  it('as copies inside a part', async () => {
    const { page } = await withBadBox();
    await kit(page, k =>
      k.commit([
        { op: 'setCount', node: 'box1', count: 3 },
        { op: 'makePart', ids: ['box1'], name: 'Boxy', node: 'boxy1' },
      ]),
    );
    await checkEverywhere(page, [
      { path: [], mark: 'boxy1' },
      { path: ['boxy1'], mark: 'box1' },
    ]);
    await page.close();
  });

  it('in a part inside a part', async () => {
    const { page } = await withBadBox();
    await kit(page, k =>
      k.commit([{ op: 'makePart', ids: ['box1'], name: 'Boxy', node: 'boxy1' }]),
    );
    await kit(page, k =>
      k.commit([{ op: 'makePart', ids: ['boxy1'], name: 'Outer', node: 'outer1' }]),
    );
    await checkEverywhere(page, [
      { path: [], mark: 'outer1' },
      { path: ['outer1'], mark: 'boxy1' },
      { path: ['outer1', 'boxy1'], mark: 'box1' },
    ]);
    await page.close();
  });
});
