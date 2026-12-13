// Parts through the real UI: ⌘G makes a part from the selection and the
// sound goes on; Enter / double-click go inside, breadcrumbs and Esc come out;
// a knob of the part (◆) turned inside sets the use we came through, without
// recompiling; edits inside reach every use; ⇧⌘G and ⌘Z put things back.
import { instrumentSession } from '../fakes/instrument-session.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false, localBrowser: true });
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const snapshot = (page: Page) =>
  kit(page, k => {
    const sort = (v: any): any =>
      Array.isArray(v)
        ? v.map(sort)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map(key => [key, sort(v[key])]),
            )
          : v;
    return JSON.stringify(
      sort({ n: k.doc.value.nodes, e: k.doc.value.edges, p: k.doc.value.parts }),
    );
  });
const shown = (page: Page) =>
  page.$$eval('.vue-flow__node', els => els.map(e => e.getAttribute('data-id')).sort());

async function fresh() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  return { page, errors };
}
/** Click modules one by one (Shift adds), like a person picking them. */
async function pick(page: Page, ids: string[]) {
  for (const [i, id] of ids.entries())
    await page.click(`.vue-flow__node[data-id="${id}"] header`, { modifiers: i ? ['Shift'] : [] });
}
async function openBassPatch() {
  const { page, errors } = await openKit(h, { startScreen: true, start: false });
  await page.locator('[data-card=bass]').click();
  await waitCompiled(page);
  return { page, errors };
}
async function groupPart(page: Page, ids: string[], name: string) {
  await pick(page, ids);
  await page.keyboard.press('Control+KeyG');
  await page.getByTestId('part-name').fill(name);
  await page.getByTestId('sound-view').focus();
}
async function compiles(page: Page) {
  return kit(page, k => k.compiler.stats.started);
}
/** Where something is once the view has stopped moving (going into a part refits the view). */
async function settledBox(page: Page, selector: string) {
  let last = '';
  for (let i = 0; i < 40; i++) {
    const box = await page.locator(selector).boundingBox();
    const now = JSON.stringify(box);
    if (box && now === last) return box;
    last = now;
    await page.waitForTimeout(80);
  }
  throw new Error(`${selector} never stopped moving`);
}

describe('parts', () => {
  it('Hear alone shows a warning on a part with no connected sound output until Hear everything', async () => {
    const { page, errors } = await fresh();
    await page.click('.grid-palette .tile[data-type="den.oscillator"]');
    await page.getByTestId('sound-view').focus();
    await page.keyboard.press('Control+KeyG');

    const inspector = page.getByTestId('inspector');
    const message =
      'Oscillator has no sound output connected inside, so there is nothing to hear alone.';
    const badge = page.locator('.mod.part.selected .badge');
    const warning = inspector.getByText(message, { exact: true });
    const before = await kit(page, k => k.issues.value);
    await inspector.getByRole('button', { name: 'Hear alone' }).click();
    await warning.waitFor();
    assert.equal(await badge.getAttribute('title'), message);
    await page.getByTestId('sound-view').focus();
    await page.keyboard.down('a');
    assert.ok((await outputPeak(page, 400)) > 0.001, 'the bass still plays');
    await page.keyboard.up('a');
    await inspector.getByRole('button', { name: 'Hear everything' }).click();
    await warning.waitFor({ state: 'detached' });
    assert.equal(await badge.count(), 0);
    assert.deepEqual(await kit(page, k => k.issues.value), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows the path of a nested part heard alone after leaving it for the main patch', async () => {
    const { page, errors } = await openBassPatch();
    await groupPart(page, ['osc1', 'filter1'], 'Tone');
    await page.keyboard.press('Enter');
    await groupPart(page, ['filter1'], 'Inner');
    await page.keyboard.press('Enter');
    const bar = page.getByTestId('part-crumbs');
    await bar.getByRole('button', { name: 'Hear alone', exact: true }).click();
    assert.ok(await bar.getByRole('button', { name: '● Alone' }).isVisible());
    assert.equal(await bar.getByRole('button', { name: 'Hear everything' }).count(), 0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape'); // Clear the selected inner use.
    await page.keyboard.press('Escape');
    assert.deepEqual(await kit(page, k => k.partPath.value), []);
    assert.ok(await bar.getByText('Tone › Inner', { exact: true }).isVisible());
    await bar.getByRole('button', { name: 'Hear everything' }).click();
    assert.equal(await kit(page, k => k.solo.value), null);
    assert.equal(await bar.count(), 0);
    assert.equal((await waitCompiled(page)).status, 'ok');
    await page.getByTestId('sound-view').focus();
    await page.keyboard.down('a');
    assert.ok((await outputPeak(page, 400)) > 0.001, 'the full patch plays');
    await page.keyboard.up('a');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows which other part is heard alone and can end it from the open part', async () => {
    const { page, errors } = await openBassPatch();
    await groupPart(page, ['gain1'], 'Level');
    await groupPart(page, ['osc1'], 'Tone');
    await page.keyboard.press('Enter');
    const bar = page.getByTestId('part-crumbs');
    await bar.getByRole('button', { name: 'Hear alone', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('.mod.selected .alone').isVisible());
    assert.ok(
      await page
        .getByTestId('inspector')
        .getByRole('button', { name: 'Hear everything' })
        .isVisible(),
    );
    await page.locator('.mod.part header').getByText('Level', { exact: true }).dblclick();
    assert.ok(await bar.getByRole('button', { name: 'Level' }).isVisible());
    assert.ok(await bar.getByText('Tone', { exact: true }).isVisible());
    await bar.getByRole('button', { name: 'Hear everything' }).click();
    assert.equal(await kit(page, k => k.solo.value), null);
    assert.equal(await bar.getByText('Tone', { exact: true }).count(), 0);
    assert.ok(await bar.getByRole('button', { name: 'Hear alone', exact: true }).isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('⌘G makes a part of the picked modules and it still plays; Enter goes in, Esc comes out; ⇧⌘G unpacks; ⌘Z undoes each step', async () => {
    const { page, errors } = await fresh();
    const before = await snapshot(page);
    await pick(page, ['osc1', 'filter1', 'vca1']);
    await page.keyboard.press('Control+KeyG');
    await page.waitForSelector('[data-testid=toast]:has-text("Made a part")');
    const use: string = await kit(page, k => k.selection.value[0]);
    assert.match(use, /^oscillatorLowpassVca\d$/);
    assert.equal(
      await page
        .locator(`.vue-flow__node[data-id="${use}"] [data-testid=part-contents]`)
        .textContent(),
      'Oscillator → Lowpass → VCA',
    );
    assert.deepEqual(await waitCompiled(page).then(r => r.status), 'ok');
    // It still sounds: play a note.
    await kit(page, k => k.noteOn(45, 100));
    assert.ok((await outputPeak(page, 400)) > 0.001, 'the bass still plays through the part');
    await kit(page, k => k.noteOff(45));
    // Enter goes inside: only the part's modules (and its inputs and outputs) are shown.
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=part-crumbs]');
    assert.equal(
      await page.locator('[data-testid=part-crumbs] .crumb.here').textContent(),
      'Oscillator + Lowpass + VCA',
    );
    const inside = await shown(page);
    assert.ok(inside.includes('osc1') && inside.includes('filter1') && inside.includes('vca1'));
    assert.ok(
      !inside.includes('voice1') && !inside.includes(use),
      'the main patch is not shown inside',
    );
    // The ◆ knob inside (resonance, a parameter) sets the use's own value, without recompiling.
    const started = await compiles(page);
    const box = await settledBox(
      page,
      '.vue-flow__node[data-id="filter1"] [data-param=resonance] svg',
    );
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y - 40, { steps: 6 });
    await page.mouse.up();
    const value = await kit(page, (k: any) => {
      const id = k.partPath.value[0];
      return k.doc.value.nodes[id].values.resonance;
    });
    assert.ok(value > 0.707, `the use's resonance went up (${value})`);
    assert.equal(
      await kit(page, k => k.doc.value.nodes.filter1.values.resonance),
      0.707,
      'the knob inside keeps the default',
    );
    await page.waitForTimeout(300);
    assert.equal(await compiles(page), started, 'turning a parameter does not recompile');
    // Esc clears a selection first; with nothing selected it comes out, with the use selected. Double-click goes back in; the breadcrumb comes out too.
    if ((await kit(page, k => k.selection.value.length)) > 0) {
      await page.keyboard.press('Escape');
      assert.deepEqual(await kit(page, k => k.selection.value), []);
      assert.equal(await page.locator('[data-testid=part-crumbs]').count(), 1, 'still inside');
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=part-crumbs]', { state: 'detached' });
    assert.deepEqual(await kit(page, k => k.selection.value), [use]);
    await page.dblclick(`.vue-flow__node[data-id="${use}"] header`);
    await page.waitForSelector('[data-testid=part-crumbs]');
    await page.click('[data-testid=part-crumbs] [data-crumb="0"]');
    await page.waitForSelector('[data-testid=part-crumbs]', { state: 'detached' });
    // ⇧⌘G puts the modules back; ⌘Z three times returns to the very start.
    await page.click(`.vue-flow__node[data-id="${use}"] header`);
    await page.keyboard.press('Control+Shift+KeyG');
    await page.waitForFunction(() => !Object.keys((window as any).__kit.doc.value.parts).length);
    assert.equal(await kit(page, k => k.doc.value.nodes.filter1.inside), undefined);
    await page.keyboard.press('Control+KeyZ');
    await page.waitForFunction(
      () => Object.keys((window as any).__kit.doc.value.parts).length === 1,
    );
    await page.keyboard.press('Control+KeyZ'); // the knob turn
    await page.keyboard.press('Control+KeyZ'); // the part
    await page.waitForFunction(() => !Object.keys((window as any).__kit.doc.value.parts).length);
    assert.equal(await snapshot(page), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('the knob and inspector two parts deep show and change the resonance that plays', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      for (const op of [
        { op: 'makePart', ids: ['filter1'], name: 'Tone' },
        { op: 'setValue', node: 'tone1', port: 'resonance', value: 2.25 },
        { op: 'makePart', ids: ['tone1'], name: 'Layer' },
        { op: 'addParam', part: 'layer', node: 'tone1', port: 'resonance', id: 'peak' },
      ]) {
        const r = k.commit([op]);
        if (!r.ok) throw r.error;
      }
      // An existing work can have the outer parameter without a value on its use.
      const doc = structuredClone(k.doc.value);
      delete doc.nodes.layer1.values.peak;
      k.replace(doc, 'Open nested parts', false);
    });
    await page.dblclick('.vue-flow__node[data-id="layer1"] header');
    await page.dblclick('.vue-flow__node[data-id="tone1"] header');
    await pick(page, ['filter1']);
    const knob = page.locator('.vue-flow__node[data-id="filter1"] [data-param=resonance]');
    const row = page.getByTestId('inspector').locator('.row:has([data-param-toggle=resonance])');
    const checkShown = async (value: string) => {
      await knob.hover();
      assert.equal(await knob.locator('.label').innerText(), value);
      assert.equal(await row.locator('.value-field').innerText(), value);
    };
    const checkAudio = (value: number) =>
      page.waitForFunction(expected => {
        const param = (window as any).__kit.engine.current?.node.params
          .layer1_tone1_filter1_resonance;
        return param && Math.abs(param.value - expected) < 0.0001;
      }, value);

    await checkShown('2.25');
    await checkAudio(2.25);
    await kit(page, k => {
      const r = k.commit([{ op: 'setValue', node: 'layer1', port: 'peak', value: 5 }]);
      if (!r.ok) throw r.error;
    });
    await checkAudio(5);
    await checkShown('5.00');

    await row.locator('.value-field').dblclick();
    await row.locator('input').fill('1.5');
    await row.locator('input').press('Enter');
    await checkShown('1.50');
    await checkAudio(1.5);
    assert.equal(await kit(page, k => k.doc.value.nodes.layer1.values.peak), 1.5);

    const box = await settledBox(
      page,
      '.vue-flow__node[data-id="filter1"] [data-param=resonance] svg',
    );
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y - 25, { steps: 4 });
    await page.mouse.up();
    const outer = await kit(page, k => k.doc.value.nodes.layer1.values.peak);
    assert.ok(outer > 1.5);
    await checkAudio(outer);
    assert.equal(await kit(page, k => k.doc.value.nodes.tone1.values.resonance), 2.25);
    assert.deepEqual(errors, []);
    await page.close();
  });

  for (const action of ['shortcut', 'inspector']) {
    it(`unpacking a stacked part with the ${action} shows the recovery message and keeps it selected`, async () => {
      const { page, errors } = await openBassPatch();
      try {
        const made = await kit(page, k =>
          k.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }]),
        );
        assert.equal(made.ok, true);
        await pick(page, ['tone1']);
        await page.getByTestId('stack-toggle').click();
        await page.getByTestId('stack-presets').click();
        await page.getByTestId('stack-section').locator('[data-count="2"]').click();
        await pick(page, ['tone1']);
        if (action === 'shortcut') await page.keyboard.press('Control+Shift+KeyG');
        else await page.getByTestId('part-unpack').click();

        const warning = page.getByTestId('toast').filter({ hasText: 'tone1 runs as' });
        assert.equal(
          await warning.innerText(),
          'tone1 runs as ×2 copies; set it to ×1 before unpacking it.',
        );
        assert.deepEqual(await kit(page, k => k.selection.value), ['tone1']);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }

  it('⇧⌘G on two picked parts unpacks both as one undo step', async () => {
    const { page, errors } = await fresh();
    await pick(page, ['filter1']);
    await page.keyboard.press('Control+KeyG');
    await page.waitForSelector('[data-testid=toast]:has-text("Made a part")');
    const first: string = await kit(page, k => k.selection.value[0]);
    await page.keyboard.press('Control+KeyD');
    await page.waitForFunction(f => (window as any).__kit.selection.value[0] !== f, first);
    const second: string = await kit(page, k => k.selection.value[0]);
    await waitCompiled(page);
    const packed = await snapshot(page);
    const size0 = await kit(page, k => k.history.size);
    await page.click(`.vue-flow__node[data-id="${first}"] header`, { modifiers: ['Shift'] });
    assert.deepEqual((await kit(page, k => k.selection.value)).sort(), [first, second].sort());
    await page.keyboard.press('Control+Shift+KeyG');
    await page.waitForFunction(() => !Object.keys((window as any).__kit.doc.value.parts).length);
    assert.equal(await kit(page, k => k.history.size), size0 + 1);
    assert.equal(await kit(page, k => k.selection.value.length), 2, 'both are picked');
    await page.keyboard.press('Control+KeyZ');
    assert.equal(await snapshot(page), packed);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a part used twice: an edit inside reaches both; the inspector shows a knob on the part, hears it alone and makes an own copy', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      const r = k.commit([{ op: 'makePart', ids: ['filter1'], name: 'Tone' }]);
      if (!r.ok) throw r.error;
      const r2 = k.commit([
        {
          op: 'addNode',
          node: { id: 'tone2', type: 'kit.part', part: 'tone', pos: { x: 600, y: 700 } },
        },
        {
          op: 'connect',
          from: { node: 'mix1', port: 'out' },
          to: { node: 'tone2', port: 'input' },
        },
        {
          op: 'connect',
          from: { node: 'tone2', port: 'out' },
          to: { node: 'out1', port: 'right' },
        },
      ]);
      if (!r2.ok) throw r2.error;
    });
    await waitCompiled(page);
    // Go inside through tone2 (selected, then the inspector's button).
    await page.click('.vue-flow__node[data-id="tone2"] header');
    assert.equal(
      await page.locator('[data-testid=part-inspector] [data-testid=part-name]').inputValue(),
      'Tone',
    );
    await page.click('[data-testid=part-enter]');
    await page.waitForSelector('[data-testid=part-crumbs]');
    // A module added inside (from the search palette) is in the part; widgets are not offered here.
    await page.locator('[data-testid=sound-view]').focus();
    await page.keyboard.press('Tab');
    await page.fill('[data-testid=palette-search]', 'knob');
    assert.equal(
      await page.locator('.palette li[data-type="ui.knob"]').count(),
      0,
      'no controls inside a part',
    );
    await page.fill('[data-testid=palette-search]', 'gain');
    await page.keyboard.press('Enter');
    const gain: string = await kit(page, k => k.selection.value[0]);
    assert.equal(
      await kit(page, (k: any) => k.doc.value.nodes[k.selection.value[0]].inside),
      'tone',
    );
    // ◇ next to its knob shows it on the part: both uses get the parameter.
    await page.click(`[data-testid=inspector] [data-param-toggle=gain]`);
    await page.waitForFunction(() =>
      (window as any).__kit.doc.value.parts.tone.params.some((p: any) => p.id === 'gain'),
    );
    assert.equal(await kit(page, k => k.doc.value.nodes.tone2.values.gain), 1);
    assert.ok(
      await kit(page, k =>
        Object.values(k.doc.value.nodes)
          .filter((n: any) => n.type === 'kit.part')
          .every((n: any) => n.iface.inputs.some((p: any) => p.id === 'gain')),
      ),
    );
    // An edit inside (a cable through the new gain) reaches every use.
    await kit(page, (k: any) => {
      const outlet = k.doc.value.parts.tone.outputs[0].node;
      const gain = k.selection.value[0];
      const r = k.commit([
        { op: 'connect', from: { node: 'filter1', port: 'out' }, to: { node: gain, port: 'in' } },
        {
          op: 'connect',
          from: { node: gain, port: 'out' },
          to: { node: outlet, port: 'in' },
          replace: true,
        },
      ]);
      if (!r.ok) throw r.error;
    });
    await waitCompiled(page);
    const flat: string[] = await kit(page, (k: any) => Object.keys(k.generated.value.values));
    for (const use of ['tone1', 'tone2'])
      assert.ok(
        flat.includes(`${use}_${gain}_gain`),
        `${use} has the gain inside (${flat.join(', ')})`,
      );
    // Hear alone (the crumb bar), then everything again.
    const issues = await kit(page, k => k.issues.value);
    await page.click('[data-testid=part-solo]');
    await page.waitForFunction(
      () => JSON.stringify((window as any).__kit.solo.value) === '["tone2"]',
    );
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await kit(page, k => k.issues.value), issues);
    await page.click('[data-testid=part-solo]');
    await page.waitForFunction(() => (window as any).__kit.solo.value === null);
    // Out, then an own copy for tone2: an edit inside it leaves the other use alone.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=part-crumbs]', { state: 'detached' });
    await page.click('.vue-flow__node[data-id="tone2"] header');
    await page.click('[data-testid=part-detach]');
    await page.waitForFunction(() => (window as any).__kit.doc.value.nodes.tone2.part !== 'tone');
    assert.equal(await page.locator('[data-testid=part-name]').inputValue(), 'Tone 2');
    assert.equal(await kit(page, k => Object.keys(k.doc.value.parts).length), 2);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('the start screen starts from an empty part, opened from the inside; what was typed is asked there', async t => {
    const fixture = await instrumentSession();
    const withAI = await startHarness({ runtime: fixture.host, localBrowser: true });
    t.after(async () => {
      await withAI.close();
      await fixture.close();
    });
    const { page, errors } = await openKit(withAI, { startScreen: true, start: false });
    await page.waitForFunction(() => (window as any).__kit.llm.ready);
    await page.waitForSelector('[data-testid=start-screen]');
    await page.fill('[data-testid=start-describe]', 'Rain');
    await page.click('[data-card=part]');
    await page.waitForSelector('[data-testid=part-crumbs]');
    assert.equal(await page.locator('[data-testid=part-crumbs] .crumb.here').textContent(), 'Rain');
    assert.deepEqual(await kit(page, k => k.partPath.value), ['part1']);
    assert.deepEqual(await shown(page), ['partOut1']);
    // The request typed on the start screen was asked inside the part.
    await page.waitForFunction(() => (window as any).__kit.requests.history.value.length > 0);
    assert.deepEqual(await kit(page, k => k.requests.history.value[0].where), {
      path: ['part1'],
      part: 'part',
      name: 'Rain',
    });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('the parts palette places another use; a problem inside shows on the use outside and on the module inside', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      const r = k.commit([{ op: 'makePart', ids: ['gain1'], name: 'Level' }]);
      if (!r.ok) throw r.error;
    });
    await page.click('.grid-palette .catgrid button:has-text("Parts")');
    await page.click('.grid-palette .tile[data-type="part:level"]');
    await page.waitForFunction(
      () =>
        Object.values((window as any).__kit.doc.value.nodes).filter((n: any) => n.part === 'level')
          .length === 2,
    );
    // An empty codebox inside: an error on both uses outside, and on the codebox inside.
    await kit(page, k => {
      const r = k.commit([
        { op: 'addNode', node: { id: 'box9', type: 'kit.codebox', inside: 'level', code: '' } },
      ]);
      if (!r.ok) throw r.error;
    });
    await page.waitForSelector('.vue-flow__node[data-id="level1"] .mod.error');
    await page.dblclick('.vue-flow__node[data-id="level1"] header');
    await page.waitForSelector('.vue-flow__node[data-id="box9"] .mod.error');
    assert.equal(await page.locator('.vue-flow__node[data-id="gain1"] .mod.error').count(), 0);
    // Removing the broken codebox clears the error and the part compiles again.
    await page.keyboard.press('Escape');
    await page.waitForSelector('.vue-flow__node[data-id="level1"] .mod.error');
    await kit(page, k => {
      const r = k.commit([{ op: 'removeNode', id: 'box9' }]);
      if (!r.ok) throw r.error;
    });
    assert.equal((await waitCompiled(page)).status, 'ok');
    await page.waitForSelector('.vue-flow__node[data-id="level1"] .mod:not(.error)');
    assert.match(await kit(page, k => k.generated.value.source), /level1_gain1/);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("inside a part the inspector says what runs per voice, and an envelope's gate follows the note", async () => {
    const { page, errors } = await fresh();
    await pick(page, ['osc1', 'filter1', 'vca1', 'aenv1']);
    await page.keyboard.press('Control+KeyG');
    await page.waitForSelector('[data-testid=toast]:has-text("Made a part")');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=part-crumbs]');
    await page.click('.vue-flow__node[data-id="filter1"] header');
    assert.match(
      (await page.locator('[data-testid=inspector] .msub').textContent()) ?? '',
      /filter1 · runs per voice · inside /,
    );
    await page.click('.vue-flow__node[data-id="aenv1"] header');
    const gate = page.locator('[data-testid=inspector] .row', { hasText: /^\s*gate/ }).first();
    assert.match((await gate.textContent()) ?? '', /follows gate/);
    assert.equal(await page.locator('[data-param-toggle="gate"]').count(), 0, 'not a knob to show');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
