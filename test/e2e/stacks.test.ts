// Copies (×N) through the real UI: the inspector's count makes a module
// run as copies (×N badge, stacked box, thick cable, Σ where it is summed) and
// it plays; spreading a knob draws a bar per copy, and moving the spread or
// drawing the bars changes the sound without recompiling and undoes in one
// step; an emptied count or amount field leaves the value as it was; a count
// too big to build is refused with a reason while the last
// sound plays on; Splay and Copy number are in the palette.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import {
  openKit,
  outputPeak,
  reloadKit,
  startAudio,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
async function fresh() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  return { page, errors };
}
async function select(page: Page, id: string) {
  await page.click(`.vue-flow__node[data-id="${id}"] header`);
  await page.waitForSelector('[data-testid=stack-section]');
}
async function openCopies(page: Page, id: string) {
  await select(page, id);
  await page.getByTestId('stack-section').locator('summary').click();
}
const compiles = (page: Page) => kit(page, k => k.compiler.stats.started);
/** Wait until the compile for the latest edit has finished (the status may still read "ok" from before). */
async function settled(page: Page) {
  await page.waitForTimeout(250);
  return waitCompiled(page);
}

describe('copies (×N)', () => {
  it('opens by default only for multiple copies and keeps the chosen state while editing', async () => {
    const { page, errors } = await fresh();
    try {
      const section = page.getByTestId('stack-section');
      const summary = section.locator('summary');
      const count = section.getByTestId('stack-count');
      const title = async () => (await summary.textContent())?.trim().replace(/\s+/g, ' ');
      await select(page, 'osc1');
      assert.equal(await title(), 'Copies ×1');
      assert.ok(await count.isHidden());
      await summary.click();
      assert.ok(await count.isVisible());
      await select(page, 'filter1');
      assert.ok(await count.isHidden(), 'a different single module starts closed');
      await summary.click();
      await section.locator('[data-count="4"]').click();
      assert.equal(await title(), 'Copies ×4');
      await summary.press('Space');
      assert.ok(await count.isHidden(), 'multiple copies can be folded too');
      await select(page, 'osc1');
      assert.ok(await count.isHidden());
      await select(page, 'filter1');
      assert.ok(await count.isVisible(), 'reselecting a stacked module opens its settings');
      assert.equal(await count.inputValue(), '4');
      await section.locator('[data-count="1"]').click();
      assert.ok(await count.isVisible(), 'returning to one copy leaves the field open');
      assert.equal(await title(), 'Copies ×1');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('new random spreads differ per knob, survive reopening, and reroll and undo through the inspector', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    try {
      await page.locator('[data-card=bass]').click();
      await page.getByTestId('start-screen').waitFor({ state: 'detached' });
      await waitCompiled(page);
      await openCopies(page, 'filter1');
      await page.click('[data-testid=stack-section] [data-count="4"]');
      for (const port of ['cutoff', 'resonance']) {
        await page.selectOption(`[data-spread-kind=${port}]`, 'random');
        const amount = page.locator(`[data-spread=${port}] .amount input.num`);
        await amount.fill('1');
        await amount.press('Enter');
      }
      assert.equal((await settled(page)).status, 'ok');
      const before = await kit(page, k => ({
        spreads: k.doc.value.nodes.filter1.spread,
        values: k.generated.value.values,
      }));
      assert.notEqual(before.spreads.cutoff.seed, before.spreads.resonance.seed);
      const started = await compiles(page);
      await page.click('[data-reroll=cutoff]');
      const rerolled = await kit(page, k => k.doc.value.nodes.filter1.spread);
      assert.notEqual(rerolled.cutoff.seed, before.spreads.cutoff.seed);
      assert.deepEqual(rerolled.resonance, before.spreads.resonance);
      await page.keyboard.press('Control+KeyZ');
      assert.deepEqual(await kit(page, k => k.doc.value.nodes.filter1.spread), before.spreads);
      assert.equal(await compiles(page), started);
      await kit(page, k => k.saveNow());
      await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
      await reloadKit(page);
      await startAudio(page);
      assert.equal((await waitCompiled(page)).status, 'ok');
      assert.deepEqual(await kit(page, k => k.doc.value.nodes.filter1.spread), before.spreads);
      assert.deepEqual(await kit(page, k => k.generated.value.values), before.values);
      await kit(page, k => k.noteOn(45, 100));
      assert.ok((await outputPeak(page, 400)) > 0.001, 'reopened random copies play');
      await kit(page, k => k.noteOff(45));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('nested random copies differ, and the inspector previews the first use copy', async () => {
    const { page, errors } = await fresh();
    try {
      await openCopies(page, 'filter1');
      await page.click('[data-testid=stack-section] [data-count="4"]');
      await page.selectOption('[data-spread-kind=cutoff]', 'random');
      await select(page, 'filter1');
      await page.keyboard.press('Control+KeyG');
      await page.waitForSelector('[data-testid=toast]:has-text("Made a part")');
      const use: string = await kit(page, k => k.selection.value[0]);
      await openCopies(page, use);
      await page.click('[data-testid=stack-section] [data-count="2"]');
      assert.equal((await settled(page)).status, 'ok');
      await page.dblclick(`.vue-flow__node[data-id="${use}"] header`);
      await select(page, 'filter1');
      const flat = await kit(page, k => k.validation.value.flat.doc.nodes);
      const first = [0, 1, 2, 3].map(k => flat[`${use}_0_filter1_${k}`].values.cutoff);
      const second = [0, 1, 2, 3].map(k => flat[`${use}_1_filter1_${k}`].values.cutoff);
      assert.notDeepEqual(first, second);
      const heights = await page
        .locator('[data-bars=cutoff] rect')
        .evaluateAll(els => els.map(el => Number(el.getAttribute('height'))));
      first.forEach((v, k) => {
        const expected = 24 * Math.min(1, Math.max(0.02, Math.log(v / 20) / Math.log(20000 / 20)));
        assert.ok(Math.abs(heights[k]! - expected) < 1e-8, `bar ${k} shows the first use copy`);
      });
      await kit(page, k => k.noteOn(45, 100));
      assert.ok((await outputPeak(page, 400)) > 0.001, 'nested random copies play');
      await kit(page, k => k.noteOff(45));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('×8 on the oscillator: a badge and a stacked box, a thick cable summed (Σ) into the filter, and it still plays', async () => {
    const { page, errors } = await fresh();
    await openCopies(page, 'osc1');
    await page.click('[data-testid=stack-section] [data-count="8"]');
    await page.waitForSelector(
      '.vue-flow__node[data-id="osc1"] [data-testid=stack-badge]:has-text("×8")',
    );
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.count), 8);
    assert.equal((await settled(page)).status, 'ok');
    assert.equal(await page.locator('.vue-flow__node[data-id="osc1"] .mod.stacked').count(), 1);
    assert.equal(
      await page.locator('.kit-edge.thick[data-copies="8"]').count(),
      1,
      'the cable out of osc1 is thick',
    );
    assert.equal(
      await page.locator('.kit-edge.thick .sum').count(),
      1,
      'Σ where it meets the single filter',
    );
    assert.match(
      (await page.locator('[data-testid=stack-cost]').textContent()) ?? '',
      /Load: .*CPU here/,
    );
    await kit(page, k => k.noteOn(45, 100));
    assert.ok((await outputPeak(page, 400)) > 0.001, 'eight oscillators per voice still sound');
    await kit(page, k => k.noteOff(45));
    // ⌘Z puts it back to one.
    await page.locator('[data-testid=patch-view]').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Control+KeyZ');
    await page.waitForSelector('.vue-flow__node[data-id="osc1"] [data-testid=stack-badge]', {
      state: 'detached',
    });
    assert.equal(await page.locator('.kit-edge.thick').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a spread knob draws a bar per copy; its amount, a reroll and drawing the bars play live (no recompile); ⌘Z undoes a drawing in one step', async () => {
    const { page, errors } = await fresh();
    await openCopies(page, 'filter1');
    await page.click('[data-testid=stack-section] [data-count="4"]');
    await settled(page);
    await page.selectOption('[data-spread-kind=resonance]', 'random');
    await page.waitForSelector('[data-bars=resonance] rect');
    assert.equal(await page.locator('[data-bars=resonance] rect').count(), 4);
    assert.equal((await settled(page)).status, 'ok');
    const started = await compiles(page);
    const before = await kit(page, k => JSON.stringify(k.generated.value.values));
    // The amount slider, dragged: values move, nothing recompiles.
    await page.locator('[data-spread-amount=resonance]').evaluate((el: HTMLInputElement) => {
      el.value = String(Number(el.max) * 0.8);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const amount = await kit(page, k => k.doc.value.nodes.filter1.spread.resonance.amount);
    assert.ok(amount > 0, `amount set (${amount})`);
    assert.notEqual(
      await kit(page, k => JSON.stringify(k.generated.value.values)),
      before,
      "the copies' AudioParams moved",
    );
    const seed = await kit(page, k => k.doc.value.nodes.filter1.spread.resonance.seed);
    await page.click('[data-reroll=resonance]');
    assert.notEqual(await kit(page, k => k.doc.value.nodes.filter1.spread.resonance.seed), seed);
    // Drawing across the bars gives each copy its own value: one undo step.
    const undoDepth = await kit(page, k => k.history.undoStack.length);
    await page.locator('[data-bars=resonance]').scrollIntoViewIfNeeded();
    const bars = (await page.locator('[data-bars=resonance]').boundingBox())!;
    await page.mouse.move(bars.x + 2, bars.y + bars.height * 0.1);
    await page.mouse.down();
    await page.mouse.move(bars.x + bars.width - 2, bars.y + bars.height * 0.9, { steps: 8 });
    await page.mouse.up();
    const each = await kit(page, k => k.doc.value.nodes.filter1.spread.resonance);
    assert.equal(each.kind, 'each');
    assert.equal(each.values.length, 4);
    assert.ok(each.values[0] > each.values[3], `drawn high to low (${each.values})`);
    assert.equal(
      await kit(page, k => k.history.undoStack.length),
      undoDepth + 1,
      'the drawing is one step',
    );
    await page.waitForTimeout(300);
    assert.equal(await compiles(page), started, 'spreading plays live: no recompile');
    await page.keyboard.press('Control+KeyZ');
    assert.equal(await kit(page, k => k.doc.value.nodes.filter1.spread.resonance.kind), 'random');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('an emptied count or amount field leaves the value as it was; a typed number out of range shows what was set', async () => {
    const { page, errors } = await fresh();
    await openCopies(page, 'osc1');
    await page.click('[data-testid=stack-section] [data-count="8"]');
    const count = page.locator('[data-testid=stack-count]');
    const osc = () => kit(page, k => k.doc.value.nodes.osc1);
    await count.fill('');
    await count.press('Enter');
    assert.equal((await osc()).count, 8, 'an empty count leaves ×8');
    assert.equal(await count.inputValue(), '8');
    await page.click('[data-testid=stack-section] [data-count="1"]');
    await count.fill('-3');
    await count.press('Enter');
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.count ?? 1), 1);
    assert.equal(await count.inputValue(), '1', 'the field shows the count it was held at');
    await count.fill('2.6');
    await count.press('Enter');
    assert.equal((await osc()).count, 3);
    assert.equal(await count.inputValue(), '3');

    await page.click('[data-testid=stack-section] [data-count="4"]');
    await page.selectOption('[data-spread-kind=frequency]', 'range');
    const amount = page.locator('[data-spread=frequency] .amount input.num');
    const before = (await osc()).spread.frequency.amount;
    assert.ok(before > 0, `a range spread starts with an amount (${before})`);
    await amount.fill('');
    await amount.press('Enter');
    assert.equal((await osc()).spread.frequency.amount, before, 'an empty amount leaves it');
    assert.equal(await amount.inputValue(), String(before));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a count too big to build is refused with a reason and the last sound plays on; ×1 builds again', async () => {
    const { page, errors } = await fresh();
    // The pad: four voices, so ×128 oscillators would be 512 of them.
    await kit(page, k => k.loadStarter('pad'));
    assert.equal((await settled(page)).status, 'ok');
    await kit(page, k => k.noteOn(57, 110));
    await page.waitForTimeout(500);
    await openCopies(page, 'osc1');
    await page.fill('[data-testid=stack-count]', '500');
    await page.locator('[data-testid=stack-count]').press('Enter');
    await page.waitForSelector('[data-testid=banner]:has-text("the limit in this PoC")');
    assert.equal(
      await kit(page, k => k.doc.value.nodes.osc1.count),
      128,
      'the count is held at the most copies allowed',
    );
    assert.equal((await settled(page)).status, 'error');
    assert.ok((await outputPeak(page, 500)) > 0.001, 'the last sound plays on');
    await page.click('[data-testid=stack-section] [data-count="1"]');
    await page.waitForSelector('[data-testid=banner]', { state: 'detached' });
    assert.equal((await settled(page)).status, 'ok');
    await kit(page, k => k.noteOff(57));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Splay and Copy number are in the palette; a stacked noise into Splay builds and sounds on both sides', async () => {
    const { page, errors } = await fresh();
    await page.fill('[data-testid=palette-filter]', 'splay');
    await page.waitForSelector('.grid-palette .tile[data-type="kit.splay"]');
    await page.fill('[data-testid=palette-filter]', 'copy number');
    await page.waitForSelector('.grid-palette .tile[data-type="kit.copy"]');
    assert.equal(
      await page.locator('.grid-palette .tile[data-type="kit.stackSum"]').count(),
      0,
      'what expansion makes is not offered',
    );
    const r = await kit(
      page,
      k =>
        k.commit([
          {
            op: 'addNode',
            node: { id: 'noise9', type: 'den.seededNoise', count: 6, pos: { x: 0, y: 700 } },
          },
          { op: 'addNode', node: { id: 'splay9', type: 'kit.splay', pos: { x: 260, y: 700 } } },
          {
            op: 'connect',
            from: { node: 'noise9', port: 'out' },
            to: { node: 'splay9', port: 'in' },
          },
          {
            op: 'connect',
            from: { node: 'splay9', port: 'left' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
          {
            op: 'connect',
            from: { node: 'splay9', port: 'right' },
            to: { node: 'out1', port: 'right' },
            replace: true,
          },
        ]).ok,
    );
    assert.equal(r, true);
    assert.equal((await settled(page)).status, 'ok');
    assert.ok((await outputPeak(page, 300)) > 0.01, 'the noises sound');
    assert.equal(await page.locator('.kit-edge.thick[data-copies="6"]').count(), 1);
    assert.equal(
      await page.locator('.kit-edge.thick .sum').count(),
      0,
      'Splay takes every copy: nothing is summed',
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('inside a part, the bars of a knob that is a parameter start from the value of the use, as it plays', async () => {
    const { page, errors } = await fresh();
    const use: string = await kit(page, k => {
      k.commit([{ op: 'makePart', ids: ['osc1', 'filter1', 'vca1'], name: 'Tone' }]);
      const id = Object.keys(k.doc.value.nodes).find(n => k.doc.value.nodes[n].type === 'kit.part');
      k.commit([{ op: 'setValue', node: id, port: 'resonance', value: 3 }]);
      k.enterPart(id);
      return id;
    });
    assert.equal(await kit(page, k => k.partPath.value.length), 1, `inside ${use}`);
    await openCopies(page, 'filter1');
    await page.click('[data-testid=stack-section] [data-count="4"]');
    assert.equal(
      await kit(
        page,
        k =>
          k.commit([
            {
              op: 'setSpread',
              node: 'filter1',
              port: 'resonance',
              spread: { kind: 'range', amount: 1 },
            },
          ]).ok,
      ),
      true,
    );
    // The use's resonance is 3: the four copies play 2, 2.67, 3.33 and 4 (the knob inside keeps 0.707).
    await page.waitForFunction(() =>
      (document.querySelector('[data-spread=resonance] .ends span')?.textContent ?? '').startsWith(
        '2.0',
      ),
    );
    const ends = await page.$$eval('[data-spread=resonance] .ends span', els =>
      els.map(e => parseFloat(e.textContent ?? '')),
    );
    assert.deepEqual(ends, [2, 4]);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
