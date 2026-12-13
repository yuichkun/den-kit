// Construction number fields show the value kept in the work after an edit.
// The patch inspector shows a module's name as written at its top: a long name
// with no spaces, such as a file's name a Sampler takes, breaks inside the
// inspector instead of running past its edge.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import type { KitSession } from '../../src/editor/session.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** How far each box's content reaches past its own width, in pixels. */
const overflow = (page: Page, selectors: string[]): Promise<number[]> =>
  page.evaluate(
    list =>
      list.map(s => {
        const el = document.querySelector(s)!;
        return el.scrollWidth - el.clientWidth;
      }),
    selectors,
  );

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('long names in the patch inspector', () => {
  it('break inside the inspector, in the heading and in the line saying which part a module is in', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const name = 'Kick_808_Hard_Long_Sustained_Analog_Processed_01_Extra_Wide_Name';
    await kit(page, k => {
      const r = k.commit([{ op: 'setLabel', node: 'osc1', label: 'x'.repeat(80) }]);
      if (!r.ok) throw r.error;
      k.select(['osc1']);
    });
    await page.waitForSelector('[data-testid=inspector] .mname');
    assert.deepEqual(
      await overflow(page, ['[data-testid=inspector] .mname', '[data-testid=inspector]']),
      [0, 0],
    );
    // Inside a part with a long name, the module's line names the part.
    await page.evaluate(n => {
      const k = (window as any).__kit;
      const r = k.commit([{ op: 'makePart', ids: ['filter1'], name: n }]);
      if (!r.ok) throw r.error;
      const part = Object.values<any>(k.doc.value.nodes).find(x => x.type === 'kit.part');
      k.enterPart(part.id);
      k.select(['filter1']);
    }, name);
    await page.waitForSelector('[data-testid=inspector] .msub:has-text("inside")');
    assert.deepEqual(
      await overflow(page, ['[data-testid=inspector] .msub', '[data-testid=inspector]']),
      [0, 0],
    );
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('construction numbers in the patch inspector', () => {
  async function voiceIn() {
    const { page } = await openKit(h, { startScreen: true, start: false });
    await page.locator('[data-card=bass]').click();
    await waitCompiled(page);
    await page.locator('.vue-flow__node[data-id=voice1] header').click();
    const capacity = page
      .getByTestId('inspector')
      .getByRole('spinbutton', { name: 'capacity', exact: true });
    return { page, capacity };
  }

  it('cancels a typed capacity with Escape and saves it with Enter', async () => {
    const { page, capacity } = await voiceIn();
    const saved = () => kit(page, k => k.doc.value.nodes.voice1.config.capacity);
    await capacity.fill('3');
    await capacity.press('Escape');
    assert.equal(await saved(), 1);
    assert.equal(await capacity.inputValue(), '1');

    await capacity.fill('8');
    await capacity.press('Enter');
    assert.equal(await saved(), 8);
    await capacity.fill('3');
    await capacity.press('Escape');
    assert.equal(await saved(), 8);
    assert.equal(await capacity.inputValue(), '8');
    await page.close();
  });

  it('shows the saved capacity and the reason when a number is refused', async () => {
    const { page, capacity } = await voiceIn();
    const saved = await kit(page, k => k.doc.value.nodes.voice1.config.capacity);
    for (const [input, reason] of [
      ['99', 'capacity must be <= 16'],
      ['0', 'capacity must be >= 1'],
      ['2.5', 'capacity must be an integer'],
      ['-3', 'capacity must be >= 1'],
    ] as const) {
      await capacity.fill(input);
      await capacity.press('Tab');
      assert.equal(await page.getByTestId('toast').last().innerText(), reason);
      assert.equal(await kit(page, k => k.doc.value.nodes.voice1.config.capacity), saved);
      assert.equal(await capacity.inputValue(), String(saved));
    }
    await page.close();
  });

  it('saves a valid capacity and leaves empty and incomplete edits unsent', async () => {
    const { page, capacity } = await voiceIn();
    const sent = await page.evaluateHandle(() => {
      const session = (window as unknown as { __kit: KitSession }).__kit;
      const commit = session.commit.bind(session);
      const ops: string[] = [];
      session.commit = (intents, options) => {
        ops.push(...intents.map(i => i.op));
        return commit(intents, options);
      };
      return ops;
    });
    await capacity.fill('8');
    await capacity.press('Tab');
    assert.equal(await kit(page, k => k.doc.value.nodes.voice1.config.capacity), 8);
    assert.equal(await capacity.inputValue(), '8');

    for (const input of ['', '1e']) {
      await capacity.press('ControlOrMeta+a');
      if (input) await capacity.pressSequentially(input);
      else await capacity.press('Backspace');
      await capacity.press('Tab');
      assert.deepEqual(await sent.jsonValue(), ['setConfig']);
      assert.equal(await page.getByTestId('toast').filter({ hasText: 'capacity' }).count(), 0);
      assert.equal(await capacity.inputValue(), '8');
      assert.equal(await kit(page, k => k.doc.value.nodes.voice1.config.capacity), 8);
    }
    await page.close();
  });

  it('clears incomplete input from an unset construction number', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await page.getByTestId('palette-filter').fill('Knob');
    await page.locator('.tile[data-type="ui.knob"]').click();
    const initial = page
      .getByTestId('inspector')
      .getByRole('spinbutton', { name: 'initial', exact: true });
    assert.equal(await initial.inputValue(), '');
    await initial.pressSequentially('1e');
    const badInput = () => initial.evaluate(el => (el as HTMLInputElement).validity.badInput);
    assert.equal(await badInput(), true);
    await initial.press('Tab');
    assert.equal(await badInput(), false);
    assert.equal(await initial.inputValue(), '');
    assert.equal(
      await kit(page, k => k.doc.value.nodes[k.selection.value[0]].config.initial),
      undefined,
    );
    await page.close();
  });

  it('clears a knob’s initial value and resets the plugin knob to its current min', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    await page.locator('[data-card=bass]').click();
    await waitCompiled(page);
    await page.locator('.vue-flow__node[data-id=fenv1] header').click();
    const sustain = () => kit(page, k => k.doc.value.nodes.fenv1.values.sustain);
    const original = await sustain();
    await page.locator('[data-expose=sustain]').click();
    assert.equal(await sustain(), original);
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.knob1.binding), {
      node: 'fenv1',
      port: 'sustain',
    });
    const settings = page.getByTestId('inspector').locator('details[data-control=knob1]');
    await settings.locator('summary').click();
    const initial = settings.getByRole('spinbutton', { name: 'initial', exact: true });
    await initial.fill('0.5');
    await initial.press('Enter');
    assert.equal(await kit(page, k => k.doc.value.nodes.knob1.config.initial), 0.5);

    await initial.press('ControlOrMeta+a');
    await initial.pressSequentially('1e');
    await initial.press('Tab');
    assert.equal(await initial.inputValue(), '0.5');
    await initial.fill('');
    await initial.press('Escape');
    assert.equal(await initial.inputValue(), '0.5');
    await initial.fill('');
    // A label edit redraws the inspector while the person is still clearing the number.
    await kit(page, k => k.commit([{ op: 'setLabel', node: 'knob1', label: 'Sustain' }]));
    assert.equal(await initial.inputValue(), '');
    await initial.press('Tab');
    assert.equal(await initial.inputValue(), '');
    assert.equal(await initial.evaluate(el => el.matches(':placeholder-shown')), true);
    assert.equal(await initial.getAttribute('placeholder'), 'min');
    assert.equal(
      await kit(page, k => Object.hasOwn(k.doc.value.nodes.knob1.config, 'initial')),
      false,
    );

    const min = settings.getByRole('spinbutton', { name: 'min', exact: true });
    await min.fill('0.25');
    await min.press('Enter');
    await page.getByTestId('view-plugin').click();
    const knob = page.locator('[data-widget=knob1] dk-knob');
    await knob.press('End');
    assert.equal(await knob.getAttribute('aria-valuenow'), '1');
    assert.equal(await sustain(), 1);
    await knob.locator('.dial').dblclick();
    assert.equal(await knob.getAttribute('aria-valuenow'), '0.25');
    assert.equal(await sustain(), 0.25);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
