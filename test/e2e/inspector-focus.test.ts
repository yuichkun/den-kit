// Keyboard focus and editing shortcuts in the Sound and UI inspectors.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const waveform = '[data-testid=inspector] select[data-config=waveform]';
const focused = (page: Page, selector: string) =>
  page.locator(selector).evaluate(el => document.activeElement === el);

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function patch() {
  const result = await openKit(h);
  assert.equal((await waitCompiled(result.page)).status, 'ok');
  await result.page.locator('.vue-flow__node[data-id=osc1] header').click();
  return result;
}

async function choose(page: Page, selector: string, value: string) {
  // selectOption fires input/change but does not focus: model the focus a mouse
  // selection leaves on a native select before committing the choice.
  await page.locator(selector).focus();
  await page.selectOption(selector, value);
}

async function plugin(page: Page) {
  await page.keyboard.press('ControlOrMeta+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
  await kit(page, k =>
    k.commit([
      {
        op: 'addElement',
        element: { kind: 'shape', shape: 'rect', rect: { x: 100, y: 100, w: 100, h: 80 } },
      },
    ]),
  );
  await page.click('[data-shield=shape1]');
}

describe('keys after choosing an inspector value', () => {
  it('resets module settings when switching modules and keeps parameters in view', async () => {
    const { page, errors } = await patch();
    try {
      const settings = page.getByTestId('module-settings');
      const summary = settings.locator(':scope > summary');
      const label = settings.getByLabel('Label', { exact: true });
      assert.ok(await page.locator(waveform).isVisible());
      await summary.click();
      assert.ok(await page.locator(waveform).isHidden());
      await page.locator('.vue-flow__node[data-id=voice1] header').click();
      assert.ok(await settings.locator('[data-config=heldCapacity]').isVisible());
      await page.locator('.vue-flow__node[data-id=fenv1] header').click();
      assert.ok(await label.isHidden());
      assert.ok(await page.locator('[data-glide=attack]').isVisible());
      await summary.press('Space');
      assert.ok(await label.isVisible());
      await page.locator('.vue-flow__node[data-id=filter1] header').click();
      assert.ok(await label.isHidden());
      assert.ok(await page.locator('[data-glide=resonance]').isVisible());
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('plays S without changing the chosen waveform', async () => {
    const { page, errors } = await patch();
    await choose(page, waveform, 'sine');
    assert.equal((await waitCompiled(page)).status, 'ok');
    const inView = await focused(page, '[data-testid=sound-view]');
    await page.keyboard.down('s');
    const state = await kit(page, k => ({
      waveform: k.doc.value.nodes.osc1.config.waveform,
      notes: k.heldNotes.value.length,
    }));
    await page.keyboard.up('s');
    assert.deepEqual({ inView, ...state }, { inView: true, waveform: 'sine', notes: 1 });
    assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('moves the patch selection with ArrowRight after choosing a waveform', async () => {
    const { page, errors } = await patch();
    const before = await kit(page, k => k.doc.value.nodes.osc1.pos);
    await choose(page, waveform, 'sine');
    await page.keyboard.press('ArrowRight');
    const after = await kit(page, k => k.doc.value.nodes.osc1.pos);
    assert.ok(after.x > before.x, 'the selected oscillator moved right');
    assert.equal(after.y, before.y);
    assert.equal(await page.inputValue(waveform), 'sine');
    assert.ok(await focused(page, '[data-testid=sound-view]'));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('moves the plugin selection with ArrowRight after choosing the toolbar theme', async () => {
    const { page, errors } = await patch();
    await plugin(page);
    await choose(page, '[data-testid=plugin-theme]', 'paper');
    await page.keyboard.press('ArrowRight');
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.rect.x), 101);
    assert.equal(await kit(page, k => k.doc.value.panel.theme), 'paper');
    assert.ok(await focused(page, '[data-testid=ui-view]'));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps text and number entry in the inspector fields', async () => {
    const { page, errors } = await patch();
    const label = '[data-testid=inspector] .row:has(label:text-is("Label")) input';
    const before = await kit(page, k => k.doc.value.nodes.osc1.pos);
    await page.fill(label, 'Bas');
    await page.keyboard.press('s');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Enter');
    assert.equal(await page.inputValue(label), 'Bas');
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.label), 'Bas');
    assert.ok(await focused(page, label));
    assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.osc1.pos), before);
    await page.keyboard.press('Escape');
    await plugin(page);
    const x = '[data-testid=plugin-inspector] input[aria-label=X]';
    await page.fill(x, '123');
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.inputValue(x), '124');
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.rect.x), 124);
    assert.ok(await focused(page, x));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows the saved label after Enter even when the edit only changes whitespace', async () => {
    const { page, errors } = await patch();
    const label = page
      .getByTestId('inspector')
      .getByRole('textbox', { name: 'Label', exact: true });
    const title = page.locator('.vue-flow__node[data-id=osc1] header .title');
    for (const [input, saved] of [
      ['   ', ''],
      ['  Bass  ', 'Bass'],
      [' Bass ', 'Bass'],
      ['   ', ''],
    ] as const) {
      await label.fill(input);
      await label.press('Enter');
      assert.equal(await label.inputValue(), saved);
      assert.equal(await title.innerText(), saved || 'Oscillator');
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('returns the patch keys after a checkbox change, and leaves numeric configuration focused', async () => {
    const { page, errors } = await patch();
    await page.locator('.vue-flow__node[data-id=voice1] header').click();
    const legato = '[data-testid=inspector] input[data-config=legato]';
    const checked = await page.isChecked(legato);
    await page.setChecked(legato, !checked);
    assert.equal(await kit(page, k => k.doc.value.nodes.voice1.config.legato), !checked);
    assert.ok(await focused(page, '[data-testid=sound-view]'));
    const capacity = '[data-testid=inspector] input[data-config=heldCapacity]';
    await page.fill(capacity, '24');
    await page.keyboard.press('Enter');
    assert.equal(await kit(page, k => k.doc.value.nodes.voice1.config.heldCapacity), 24);
    assert.ok(await focused(page, capacity));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('returns the plugin keys after select, checkbox and completed range changes', async () => {
    const { page, errors } = await patch();
    await plugin(page);
    const inspector = page.getByTestId('plugin-inspector');
    await choose(
      page,
      '[data-testid=plugin-inspector] .row:has(label:text-is("Shape")) select',
      'ellipse',
    );
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.shape), 'ellipse');
    await page.keyboard.press('ArrowRight');
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.rect.x), 101);
    await inspector.getByLabel('hidden', { exact: true }).check();
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.hidden), true);
    assert.ok(await focused(page, '[data-testid=ui-view]'));
    await page.keyboard.press('ControlOrMeta+KeyZ');
    assert.ok(!(await kit(page, k => k.doc.value.ui.elements.shape1.hidden)));
    const opacity = inspector.getByLabel('Opacity', { exact: true });
    const box = (await opacity.boundingBox())!;
    await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    assert.ok(
      await opacity.evaluate(el => document.activeElement === el),
      'input keeps the drag focused',
    );
    await page.mouse.up();
    const value = await kit(page, k => k.doc.value.ui.elements.shape1.style.opacity);
    assert.ok(value > 0 && value < 1, 'the range saved its value');
    assert.ok(await focused(page, '[data-testid=ui-view]'));
    await page.keyboard.press('ArrowRight');
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.rect.x), 102);
    assert.equal(await kit(page, k => k.doc.value.ui.elements.shape1.style.opacity), value);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('duplicates and deletes the patch selection after choosing a waveform', async () => {
    const { page, errors } = await patch();
    await choose(page, waveform, 'sine');
    const count = await kit(page, k => Object.keys(k.doc.value.nodes).length);
    await page.keyboard.press('ControlOrMeta+KeyD');
    assert.equal(await kit(page, k => Object.keys(k.doc.value.nodes).length), count + 1);
    await page.keyboard.press('Delete');
    assert.equal(await kit(page, k => Object.keys(k.doc.value.nodes).length), count);
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.config.waveform), 'sine');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('leaves a toolbar select focused in UI Play mode and plays S without changing it', async () => {
    const { page, errors } = await patch();
    await page.keyboard.press('ControlOrMeta+Alt+KeyE');
    async function playAfterChoice(selector: string, value: string) {
      await choose(page, selector, value);
      assert.ok(await focused(page, selector));
      const revision = await kit(page, k => k.doc.value.revision);
      await page.keyboard.down('s');
      assert.deepEqual(await kit(page, k => k.heldNotes.value), [50]);
      await page.keyboard.up('s');
      assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
      assert.equal(await page.inputValue(selector), value);
      assert.equal(await kit(page, k => k.doc.value.revision), revision);
    }
    await playAfterChoice('[data-testid=plugin-theme]', 'paper');
    assert.equal(await kit(page, k => k.doc.value.panel.theme), 'paper');
    await page.keyboard.press('ControlOrMeta+Alt+KeyN');
    await page.locator('[data-work=tapeecho]').click();
    await page.getByTestId('start-screen').waitFor({ state: 'detached' });
    await page.keyboard.press('ControlOrMeta+Alt+KeyE');
    await playAfterChoice('[data-testid=test-signal]', 'drums');
    assert.equal(await kit(page, k => k.input.value), 'drums');
    // On macOS ArrowUp opens the native menu. Type the first letter to change the choice.
    const mac = process.platform === 'darwin';
    await page.keyboard.press(mac ? 'c' : 'ArrowUp');
    assert.equal(await kit(page, k => k.input.value), 'chords');
    if (mac) {
      await page.keyboard.press('ArrowUp');
      await page.locator('[data-testid=test-signal]:open').waitFor();
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('navigation from inspector controls', () => {
  async function bass(host = h) {
    const { page } = await openKit(host, { startScreen: true, start: false });
    await page.locator('[data-card=bass]').click();
    assert.equal((await waitCompiled(page)).status, 'ok');
    return page;
  }

  const filterEnv = '.vue-flow__node[data-id=fenv1] header';
  const position = (page: Page) => kit(page, k => k.doc.value.nodes.fenv1.pos);
  const glide = '[data-testid=inspector] [data-glide=attack]';
  const expose = '[data-testid=inspector] [data-expose=attack]';
  const decayHelp = '[data-testid=inspector] [data-help=decay]';

  async function editAttack(page: Page) {
    await page.locator(filterEnv).click();
    const inspector = page.getByTestId('inspector');
    await inspector.locator('.value-field[title^="attack:"]').dblclick();
    await inspector.locator('.value-input').fill('0.01');
    await page.keyboard.press('Tab');
    assert.equal(await kit(page, k => k.doc.value.nodes.fenv1.values.attack), 0.01);
    assert.ok(await focused(page, glide));
  }

  it('keeps the filter envelope in place on an arrow after editing attack', async () => {
    const page = await bass();
    await editAttack(page);
    const before = await position(page);
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await position(page), before);
    assert.ok(await focused(page, glide));
    await page.close();
  });

  it('tabs through the Sound inspector in both directions', async () => {
    const page = await bass();
    await editAttack(page);
    await page.keyboard.press('Tab');
    assert.equal(await page.getByTestId('palette-search').count(), 0);
    assert.ok(await focused(page, expose));
    const before = await position(page);
    await page.keyboard.press('Shift+ArrowDown');
    assert.deepEqual(await position(page), before);
    await page.keyboard.press('Tab');
    assert.ok(await focused(page, decayHelp));
    await page.keyboard.press('Tab');
    assert.ok(await focused(page, '[data-testid=inspector] [data-glide=decay]'));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(page, decayHelp));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(page, expose));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(page, glide));
    assert.equal(await page.getByTestId('palette-search').count(), 0);
    await page.close();
  });

  it('tabs between inspector buttons with the sketch pen selected', async t => {
    // Sketching is available on hosts that offer requests, even before setup.
    const host = await startHarness({ localBrowser: true });
    t.after(() => host.close());
    const page = await bass(host);
    await editAttack(page);
    await page.keyboard.press('p');
    await page.getByTestId('ink-bar').waitFor();
    await page.keyboard.press('Tab');
    assert.ok(await focused(page, expose));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(page, glide));
    await page.close();
  });

  it('moves and searches on the patch, and deletes from an inspector button', async () => {
    const page = await bass();
    await page.locator(filterEnv).click();
    await page.getByTestId('module-settings').locator(':scope > summary').click();
    await page.getByTestId('inspector').getByLabel('Label', { exact: true }).click();
    await page.keyboard.press('Escape');
    assert.ok(await focused(page, '[data-testid=sound-view]'));
    const before = await position(page);
    await page.keyboard.press('ArrowRight');
    assert.ok((await position(page)).x > before.x);
    await page.keyboard.press('Tab');
    await page.getByTestId('palette-search').waitFor();
    await page.keyboard.press('Escape');
    await editAttack(page);
    await page.keyboard.press('Delete');
    assert.equal(await kit(page, k => 'fenv1' in k.doc.value.nodes), false);
    await page.close();
  });

  it('keeps tab and arrow keys in the UI inspector while editing a canvas', async () => {
    const page = await bass();
    await page.keyboard.press('ControlOrMeta+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Shift+Space');
    await page.getByTestId('insert-search').fill('canvas');
    await page.locator('[data-insert=canvas]').click();
    const inspector = page.getByTestId('plugin-inspector');
    await inspector.getByLabel('Height', { exact: true }).click();
    await page.keyboard.press('Tab');
    assert.ok(await focused(page, '[data-testid=edit-canvas]'));
    const rect = () => kit(page, k => k.doc.value.ui.elements.canvas1.rect);
    const before = await rect();
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await rect(), before);
    await page.keyboard.press('Alt+ArrowDown');
    assert.deepEqual(await rect(), before);
    await page.keyboard.press('Tab');
    assert.ok(await inspector.getByLabel('Settings').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(page, '[data-testid=edit-canvas]'));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(page, '[data-testid=plugin-inspector] [aria-label=Height]'));
    assert.deepEqual(await kit(page, k => k.selection.value), ['canvas1']);
    await page.close();
  });
});
