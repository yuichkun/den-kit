// The patch view draws again only the modules and cables a change touches, however large the work.
import { after, before, it } from 'node:test';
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

// Vue's development build reports each component it draws again to the hook its devtools use:
// record which modules (KitNode) and cables (KitEdge) were drawn again.
const RECORD_UPDATES = `
  window.__updates = [];
  window.__VUE_DEVTOOLS_GLOBAL_HOOK__ = {
    emit(event, app, uid, parent, c) {
      if (event !== 'component:updated' || !c) return;
      const name = c.type.__name;
      if (name === 'KitNode' || name === 'KitEdge') window.__updates.push(name + ' ' + c.props.id);
    },
    on() {},
    off() {},
    once() {},
  };`;

/** Fifty rows of oscillator → filter → gain → add, the adds chained into Out: 200 modules and 200 cables. */
function rows(count: number) {
  const intents: unknown[] = [];
  const add = (id: string, type: string, x: number, y: number) =>
    intents.push({ op: 'addNode', node: { id, type, pos: { x, y } } });
  const wire = (from: string, to: string) => {
    const [fn, fp] = from.split('.'),
      [tn, tp] = to.split('.');
    intents.push({ op: 'connect', from: { node: fn, port: fp }, to: { node: tn, port: tp } });
  };
  for (let r = 0; r < count; r++) {
    const y = 720 + r * 120;
    add(`rosc${r}`, 'den.oscillator', 0, y);
    add(`rfilter${r}`, 'den.filter', 240, y);
    add(`rgain${r}`, 'kit.gain', 480, y);
    add(`radd${r}`, 'kit.add', 720, y);
    wire(`rosc${r}.out`, `rfilter${r}.input`);
    wire(`rfilter${r}.out`, `rgain${r}.in`);
    wire(`rgain${r}.out`, `radd${r}.a`);
    if (r > 0) wire(`radd${r - 1}.out`, `radd${r}.b`);
  }
  wire(`radd${count - 1}.out`, 'out1.right');
  return intents;
}

/** What one change draws again, once it is on the screen. */
async function redrawnBy(page: Page, change: string): Promise<string[]> {
  await page.evaluate(`window.__updates = []`);
  await page.evaluate(`(() => {
    const r = window.__kit.commit(${change});
    if (!r.ok) throw new Error(r.error.message);
  })()`);
  await page.evaluate(
    `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100))))`,
  );
  return [...new Set((await page.evaluate(`window.__updates`)) as string[])].sort();
}

it('a knob, a move or a selection draws again only what it changes, among 212 modules', async () => {
  const { page, errors } = await openKit(h, { initScript: RECORD_UPDATES });
  await page.click('[data-testid=view-patch]');
  await page.evaluate(`window.__kit.commit(${JSON.stringify(rows(50))})`);
  await page.waitForFunction(() => document.querySelectorAll('.vue-flow__node').length === 212);
  await waitCompiled(page, 120000);
  await page.waitForTimeout(500);

  assert.deepEqual(
    await redrawnBy(
      page,
      `[{ op: 'setValue', node: 'rfilter7', port: 'resonance', value: 2 }], { gesture: 'g1' }`,
    ),
    ['KitNode rfilter7'],
  );
  // A module that moves takes its cables along.
  const moved = await redrawnBy(page, `[{ op: 'move', node: 'rgain7', pos: { x: 492, y: 1572 } }]`);
  assert.deepEqual(
    moved.filter(u => u.startsWith('KitNode')),
    ['KitNode rgain7'],
  );
  assert.ok(
    moved.filter(u => u.startsWith('KitEdge')).length <= 2,
    `only the two cables of the moved module: ${moved.join(', ')}`,
  );
  await page.evaluate(`window.__updates = []`);
  await page.evaluate(`window.__kit.select(['rosc3'])`);
  await page.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  assert.deepEqual(
    [...new Set((await page.evaluate(`window.__updates`)) as string[])].filter(u =>
      u.startsWith('KitNode'),
    ),
    ['KitNode rosc3'],
  );
  assert.deepEqual(errors, []);
  await page.close();
});

it('draws the cables of a loop in an opened work, so the person can see and remove them', async () => {
  // The editor refuses to connect a loop; one comes only with a work that is opened, and the
  // work's checks name it ('cycle').
  const { page, errors } = await openKit(h);
  await page.click('[data-testid=view-patch]');
  const back = (await page.evaluate(`(() => {
    const k = window.__kit;
    const doc = k.doc.value;
    const back = Object.values(doc.edges).find(e => e.from.node === 'cut1' && e.to.node === 'filter1');
    const loop = { id: 'loop1', from: { node: 'filter1', port: 'out' }, to: { node: 'cut1', port: 'hz' } };
    k.replace({ ...doc, edges: { ...doc.edges, loop1: loop } }, 'Open a work with a loop');
    return back.id;
  })()`)) as string;
  for (const id of ['loop1', back])
    await page.locator(`.vue-flow__edge[data-id="${id}"] path`).first().waitFor();
  assert.ok(
    await page.evaluate(`window.__kit.issues.value.some(i => i.code === 'cycle')`),
    'the loop is among the problems',
  );
  assert.deepEqual(errors, []);
  await page.close();
});
