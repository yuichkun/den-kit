// The UI inspector reads the same work as the patch, including assets,
// controls added after a readout, and colour references.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { COLOR_TOKENS } from '../../src/work/ui.ts';
import { THEMES } from '../../src/editor/theme.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function edit(page: Page) {
  await page.keyboard.press('Control+Alt+KeyE');
  await page.getByTestId('ui-view').waitFor();
  await page.keyboard.press('Control+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
}

it('marks a dropped WAV as used until its Sampler lets it go', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('sound-view').evaluate(target => {
    // 16 silent samples at 48 kHz.
    const bytes = Uint8Array.from(
      atob(
        'UklGRkQAAABXQVZFZm10IBAAAAABAAEAgLsAAAB3AQACABAAZGF0YSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
      ),
      c => c.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'kick.wav', { type: 'audio/wav' }));
    target.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: 400,
        clientY: 300,
      }),
    );
  });
  await page.waitForFunction(() =>
    Object.values<any>((window as any).__kit.doc.value.nodes).some(
      n => n.config.sound === 'assets/kick.wav',
    ),
  );
  await edit(page);
  await page.getByTestId('assets-tab').click();
  const thumb = page.locator('[data-asset="assets/kick.wav"]');
  await thumb.click();
  assert.match((await thumb.getAttribute('title')) ?? '', /used by .*'s sound/);
  const remove = page.getByTestId('asset-detail').getByRole('button', { name: 'Remove' });
  assert.equal(await remove.isDisabled(), true);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const sampler = Object.values<any>(k.doc.value.nodes).find(
      n => n.config.sound === 'assets/kick.wav',
    );
    k.commit([{ op: 'setConfig', node: sampler.id, key: 'sound', value: '' }]);
  });
  await remove.click();
  await thumb.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await page.close();
});

it('binds a readout added before a knob and preserves custom text', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await edit(page);
  for (const key of ['Value readout', 'Knob']) {
    await page.keyboard.press('Shift+Space');
    await page.getByTestId('insert-menu').waitFor();
    await page.keyboard.type(key);
    await page.keyboard.press('Enter');
    await page.getByTestId('insert-menu').waitFor({ state: 'detached' });
  }
  await page.evaluate(() => (window as any).__kit.select(['text1']));
  await page.getByLabel('Shows', { exact: true }).selectOption('knob1');
  const readout = page.locator('[data-element=text1]');
  assert.equal(await readout.innerText(), '0');
  await page.evaluate(() =>
    (window as any).__kit.commit([{ op: 'setValue', node: 'knob1', port: 'value', value: 0.5 }]),
  );
  assert.equal(await readout.innerText(), '0.500');
  const text = page.locator('textarea[data-field=text]');
  for (const [label, expected] of [
    ['Gain', 'Gain 0.500'],
    ['{value} dB', '0.500 dB'],
  ] as const) {
    await text.fill(label);
    await text.blur();
    assert.equal(await readout.innerText(), expected);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

it('offers colour references that leave the look free of cycles', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await edit(page);
  const field = (name: string) => page.getByRole('combobox', { name, exact: true });
  const choices = (name: string) =>
    field(name).evaluate((el: HTMLInputElement) => [...el.list!.options].map(o => o.value));
  assert.equal((await choices('Foreground')).includes('fg'), false);
  assert.ok((await choices('Foreground')).includes('accent'));
  await field('Foreground').fill('accent');
  await field('Foreground').blur();
  assert.equal((await choices('Accent')).includes('fg'), false);
  assert.ok((await choices('Accent')).includes('bg'));
  await field('Foreground').fill('fg');
  await field('Foreground').blur();
  await page.getByTestId('toast').filter({ hasText: 'refers to itself' }).waitFor();
  assert.equal(await field('Foreground').inputValue(), 'accent');
  assert.deepEqual(errors, []);
  await page.close();
});

it('previews palette references without selecting or changing the work', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await edit(page);
  const before = await page.evaluate(() => {
    const k = (window as any).__kit;
    const result = k.commit([
      { op: 'setLook', look: { tokens: { accent: 'muted', muted: '#8a8a8a' } } },
      {
        op: 'addElement',
        element: {
          id: 'art',
          kind: 'canvas',
          code: 'export default function draw() {}',
          rect: { x: 90, y: 10, w: 70, h: 30 },
        },
      },
      {
        op: 'addElement',
        element: {
          id: 'title',
          kind: 'text',
          text: 'Echo',
          rect: { x: 10, y: 10, w: 70, h: 30 },
          textStyle: { color: 'accent' },
        },
      },
      ...['a', 'b'].map((id, i) => ({
        op: 'addNode',
        node: {
          id,
          type: 'ui.knob',
          pos: { x: 250 * i, y: 800 },
          panel: { x: 30 + i * 100, y: 80, w: 80, h: 100 },
          values: { value: 0.5 },
          style: i ? { tokens: { accent: '#8a8a8a' } } : {},
        },
      })),
      {
        op: 'addNode',
        node: {
          id: 'fader',
          type: 'ui.slider',
          panel: { x: 230, y: 80, w: 110, h: 60 },
          style: { skin: { name: 'fader' }, tokens: { knob: 'pointer', pointer: 'glow' } },
        },
      },
      {
        op: 'addNode',
        node: {
          id: 'key',
          type: 'ui.button',
          values: { value: true },
          panel: { x: 350, y: 80, w: 64, h: 40 },
          style: { tokens: { accent: '#ffaa88' } },
        },
      },
    ]);
    if (!result.ok) throw new Error(result.error.message);
    k.select([]);
    return [k.doc.value.revision, k.history.size, k.selection.value];
  });
  const colours = () =>
    page.getByTestId('panel').evaluate(panel => {
      const shadow = (id: string, part: string) =>
        getComputedStyle(
          panel
            .querySelector(`[data-widget="${id}"] > :is(dk-knob, dk-toggle, dk-slider)`)!
            .shadowRoot!.querySelector(part)!,
        );
      const style = (selector: string) => getComputedStyle(panel.querySelector(selector)!);
      return {
        pointerA: shadow('a', '.rot line').stroke,
        pointerB: shadow('b', '.rot line').stroke,
        capA: shadow('a', 'circle').fill,
        capB: shadow('b', 'circle').fill,
        arcA: shadow('a', '.arc').stroke,
        arcB: shadow('b', '.arc').stroke,
        track: shadow('a', 'path:not(.arc)').stroke,
        label: shadow('a', '.label').color,
        value: shadow('a', '.value').color,
        ticks: shadow('fader', '.ticks i').backgroundColor,
        thumb: shadow('fader', '.thumb').backgroundImage,
        line: shadow('fader', '.thumb b').backgroundColor,
        key: shadow('key', '.plain').color,
        title: style('[data-element=title] .text').color,
        bg: getComputedStyle(panel).backgroundColor,
        outer: getComputedStyle(panel.parentElement!).backgroundColor,
        outline: style('[data-shield=a]').outline,
        canvas: style('.canvas-box canvas').getPropertyValue('--dk-muted'),
      };
    });
  const initial = await colours();
  assert.equal(initial.arcA, initial.arcB);
  const row = (token: string) => page.locator(`[data-look-color=${token}]`);
  async function check(token: string, parts: (keyof typeof initial)[]) {
    await row(token).hover();
    const current = await colours();
    const changed = (Object.keys(initial) as (keyof typeof initial)[]).filter(
      key => initial[key] !== current[key],
    );
    assert.deepEqual(changed.sort(), parts.sort(), token);
  }
  await check('muted', ['arcA', 'ticks', 'title']);
  await check('accent', ['arcA', 'title']);
  await check('glow', ['line', 'thumb']);
  await check('pointer', ['pointerA', 'pointerB']);
  await check('bg', ['bg', 'key']);
  await check('knob', ['capA', 'capB']);
  await check('track', ['track']);
  await check('fg', ['label', 'value']);
  await page.getByTestId('look-theme').hover();
  assert.deepEqual(await colours(), initial);
  await check('pointer', ['pointerA', 'pointerB']);
  await row('pointer').locator('input[type=text]').click();
  assert.deepEqual(await colours(), initial);
  assert.deepEqual(
    await page.evaluate(() => {
      const k = (window as any).__kit;
      return [k.doc.value.revision, k.history.size, k.selection.value];
    }),
    before,
  );
  await row('pointer').locator('input[type=text]').blur();
  await page.getByTestId('look-theme').hover();
  await page.evaluate(() => {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--selection').trim();
    (window as any).__kit.commit([{ op: 'setLook', look: { tokens: { pointer: color } } }]);
  });
  const matching = await colours();
  await row('pointer').hover();
  assert.notEqual((await colours()).pointerA, matching.pointerA);
  await page.keyboard.press('Control+KeyE');
  assert.equal(
    await page.locator('[data-widget=a] .rot line').evaluate(el => getComputedStyle(el).stroke),
    matching.pointerA,
  );
  assert.deepEqual(errors, []);
  await page.close();
});

it('draws the same text effects on a control label and its value', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await edit(page);
  await page.getByTestId('plugin-add').click();
  await page.locator('[data-insert=knob]').click();
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const textStyle = {
      shadows: [{ x: 0, y: 0, blur: 10, color: 'glow' }],
      stroke: { color: 'accent', width: 1.5 },
    };
    k.commit([{ op: 'setStyle', node: k.selection.value[0], style: { textStyle } }]);
    k.select([]);
  });
  const effects = () =>
    page.locator('dk-knob .label, dk-knob .value').evaluateAll(els =>
      els.map(el => {
        const style = getComputedStyle(el);
        return {
          width: style.webkitTextStrokeWidth,
          colour: style.webkitTextStrokeColor,
          shadow: style.textShadow,
        };
      }),
    );
  const [label, value] = await effects();
  assert.equal(label!.width, '1.5px');
  assert.notEqual(label!.shadow, 'none');
  assert.deepEqual(value, label);
  await page.locator('[data-look-color=glow]').hover();
  const [glow, glowValue] = await effects();
  assert.notEqual(glow!.shadow, label!.shadow);
  assert.equal(glow!.colour, label!.colour);
  assert.deepEqual(glowValue, glow);
  await page.locator('[data-look-color=accent]').hover();
  const [stroke, strokeValue] = await effects();
  assert.equal(stroke!.shadow, label!.shadow);
  assert.notEqual(stroke!.colour, label!.colour);
  assert.deepEqual(strokeValue, stroke);
  assert.deepEqual(errors, []);
  await page.close();
});

for (const field of ['Border', 'Fill colour', 'Colour', 'Accent']) {
  it(`keeps ${field} edits separate when clicking another item closes the picker`, async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await edit(page);
    await page.evaluate(field => {
      const k = (window as any).__kit;
      const pair = ['left', 'right'].map((id, i) => {
        const rect = { x: 20 + i * 120, y: 20, w: 90, h: 90 };
        if (field === 'Accent')
          return { op: 'addNode', node: { id, type: 'ui.knob', panel: rect } };
        const item =
          field === 'Colour'
            ? { kind: 'text', text: id }
            : {
                kind: 'shape',
                shape: 'rect',
                style: { fill: [{ kind: 'color', color: 'accent' }] },
              };
        return { op: 'addElement', element: { id, rect, ...item } };
      });
      const result = k.commit(pair);
      if (!result.ok) throw result.error;
    }, field);
    const colours = () =>
      page.evaluate(field => {
        const k = (window as any).__kit;
        const { nodes, ui } = k.doc.value;
        const read = (id: string) => {
          if (field === 'Accent') return nodes[id].style?.tokens?.accent;
          const el = ui.elements[id];
          if (field === 'Colour') return el.textStyle?.color;
          return field === 'Border' ? el.style.stroke?.color : el.style.fill[0].color;
        };
        return { left: read('left'), right: read('right'), steps: k.history.size };
      }, field);
    const original = await colours();
    const swatch = page
      .getByTestId('plugin-inspector')
      .getByLabel(field, { exact: true })
      .and(page.locator('input[type=color]'));
    const pick = (value: string) =>
      swatch.evaluate((input: HTMLInputElement, colour) => {
        input.value = colour;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
    await page.click('[data-shield=left]');
    // Chromium queues change on the original input when a press closes the picker.
    const picker = await swatch.elementHandle();
    await pick('#123456');
    await pick('#234567');
    await page.click('[data-shield=right]');
    await picker.dispatchEvent('change');
    const first = { ...original, left: '#234567', steps: original.steps + 1 };
    assert.deepEqual(await colours(), first);

    await pick('#345678');
    await swatch.dispatchEvent('change');
    assert.deepEqual(await colours(), { ...first, right: '#345678', steps: first.steps + 1 });
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await colours(), first);
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await colours(), original);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

async function narrowInspector() {
  const { page, errors } = await openKit(h, {
    clearStorage: false,
    initScript: "localStorage.setItem('den-kit:inspector-width', '270')",
  });
  await waitCompiled(page);
  await edit(page);
  const inspector = page.getByTestId('plugin-inspector');
  await inspector.waitFor();
  assert.equal((await page.getByTestId('inspector-dock').boundingBox())!.width, 270);
  return { page, errors, inspector };
}

describe('UI inspector at minimum width', () => {
  it('edits one background and undoes a picture import with its change of mode', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const bg = inspector.getByTestId('plugin-background');
    const mode = (name: string) => bg.getByRole('button', { name, exact: true });
    const look = () => page.evaluate(() => (window as any).__kit.doc.value.ui.look);
    assert.equal(await inspector.locator('[data-look-color=bg]').count(), 1);
    const colour = bg.locator('input[type=text]');
    await colour.fill('#123456');
    await colour.press('Enter');
    assert.equal((await look()).tokens.bg, '#123456');
    await mode('Gradient').click();
    assert.equal(await inspector.locator('[data-look-color=bg]').count(), 1);
    const base = bg.locator('[data-look-color=bg] input[type=text]');
    await base.fill('#223344');
    await base.press('Enter');
    assert.equal((await look()).tokens.bg, '#223344');
    assert.equal((await look()).background[0].kind, 'linear');
    await bg.getByLabel('Type', { exact: true }).selectOption('radial');
    const radial = await look();
    assert.equal(radial.background[0].kind, 'radial');
    assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));

    const picker = page.waitForEvent('filechooser');
    await mode('Picture').click();
    assert.deepEqual(await look(), radial);
    const chooser = await picker;
    await chooser.setFiles({
      name: 'dot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    const fit = bg.getByLabel('Fit', { exact: true });
    await fit.waitFor();
    const picture = [{ kind: 'image', asset: 'assets/dot.png', fit: 'cover' }];
    assert.deepEqual((await look()).background, picture);
    await page.getByTestId('assets-tab').click();
    const thumb = page.locator('[data-asset="assets/dot.png"]');
    await thumb.waitFor();
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await look(), radial);
    assert.equal(await thumb.count(), 0);
    await page.keyboard.press('Control+Shift+KeyZ');
    assert.deepEqual((await look()).background, picture);
    await page.getByTestId('inspector-tab').click();
    await fit.selectOption('tile');
    assert.equal(await bg.getByLabel('Tile size').inputValue(), '256');
    assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));
    await mode('Solid').click();
    assert.equal((await look()).background, undefined);
    assert.equal(await colour.inputValue(), '#223344');
    await mode('Picture').click();
    assert.deepEqual((await look()).background, picture);
    await page.getByTestId('assets-tab').click();
    await thumb.click();
    assert.equal(
      await page.getByTestId('asset-panel').getByRole('button', { name: 'Reference' }).count(),
      0,
    );
    assert.equal(await inspector.getByRole('button', { name: 'Reference' }).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('preserves layered backgrounds and a distinct base colour used by controls', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const bg = inspector.getByTestId('plugin-background');
    const look = () => page.evaluate(() => (window as any).__kit.doc.value.ui.look);
    const layers = [
      { kind: 'color', color: '#223344', opacity: 0.5 },
      { kind: 'color', color: 'accent' },
    ];
    await page.evaluate(
      background =>
        (window as any).__kit.commit([
          { op: 'setLook', look: { tokens: { bg: '#112233' }, background } },
        ]),
      layers,
    );
    assert.deepEqual((await look()).background, layers);
    assert.equal(await bg.locator('[data-fill]').count(), 2);
    await bg.getByRole('button', { name: 'Add background layer' }).click();
    assert.equal((await look()).background.length, 3);
    await bg.getByTitle('Remove this layer').last().click();
    assert.deepEqual((await look()).background, layers);
    await bg.getByTitle('Remove this layer').last().click();
    const colour = bg.locator('[data-fill] input[type=text]');
    await colour.fill('#445566');
    await colour.press('Enter');
    assert.deepEqual((await look()).background, [{ ...layers[0], color: '#445566' }]);
    assert.equal((await look()).tokens.bg, '#112233');
    assert.equal(await bg.getByLabel('Opacity').inputValue(), '0.5');
    await bg.getByTitle('Remove this layer').click();
    assert.equal((await look()).background, undefined);
    assert.equal(await bg.locator('input[type=text]').inputValue(), '#112233');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('edits a solid background that repeats the base swatch only once', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const bg = inspector.getByTestId('plugin-background');
    const look = () => page.evaluate(() => (window as any).__kit.doc.value.ui.look);
    await page.evaluate(() =>
      (window as any).__kit.commit([
        {
          op: 'setLook',
          look: { tokens: { bg: '#123456' }, background: [{ kind: 'color', color: '#123456' }] },
        },
      ]),
    );
    const before = await look();
    assert.equal(before.background.length, 1);
    const colour = bg.locator('input[type=text]');
    assert.equal(await colour.count(), 1);
    const layer = page.getByTestId('panel').locator(':scope > .fill');
    assert.equal(await layer.count(), 1);
    await colour.hover();
    assert.equal(await layer.count(), 0);
    await colour.click();
    assert.equal(await layer.count(), 1);
    await colour.fill('#121212');
    await colour.press('Enter');
    assert.equal((await look()).tokens.bg, '#121212');
    assert.equal((await look()).background, undefined);
    await bg.getByRole('button', { name: 'Solid' }).focus();
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await look(), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps all eight colour fields aligned when editing and clearing an override', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const rows = inspector.locator('[data-look-color]');
    assert.deepEqual(
      await rows.evaluateAll(all => all.map(r => r.getAttribute('data-look-color'))),
      COLOR_TOKENS,
    );
    const glow = inspector.locator('[data-look-color=glow]');
    const input = glow.locator('input[type=text]');
    await input.fill('#ffaa00');
    await input.press('Enter');
    assert.equal(await glow.locator('input[type=color]').inputValue(), '#ffaa00');
    for (const { id } of THEMES) {
      await page.evaluate(t => (document.documentElement.dataset.theme = t), id);
      await page.evaluate(() => document.fonts.ready);
      const boxes = await rows.locator('input[type=text]').evaluateAll(fields =>
        fields.map(field => {
          const { x, width } = field.getBoundingClientRect();
          return { x, width };
        }),
      );
      assert.equal(boxes.length, COLOR_TOKENS.length);
      for (const box of boxes) assert.deepEqual(box, boxes[0], id);
      assert.ok(await input.evaluate(el => el.scrollWidth <= el.clientWidth), id);
      assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth), id);
    }
    await glow.getByTitle('Back to the default').click();
    assert.equal(await input.inputValue(), '');
    assert.equal(await inspector.getByTestId('design-brief').count(), 0);
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=knob]').click();
    await page.evaluate(() => (window as any).__kit.select([]));
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('pairs X with Y and width with height in the same place for controls and shapes', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const fields = async () => {
      const [x, y, w, h] = await Promise.all(
        ['X', 'Y', 'Width', 'Height'].map(
          async name => (await inspector.getByLabel(name, { exact: true }).first().boundingBox())!,
        ),
      );
      assert.equal(x.y, y.y);
      assert.equal(w.y, h.y);
      assert.ok(w.y > x.y && y.x > x.x);
      assert.equal(x.x, w.x);
      assert.equal(y.x, h.x);
      for (const box of [y, w, h]) assert.equal(box.width, x.width);
      return [x, y, w, h];
    };
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=knob]').click();
    const knob = await fields();
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=rect]').click();
    assert.deepEqual(await fields(), knob);
    assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows inherited colours, follows local references and restores the inherited swatch', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const row = (name: string) =>
      inspector.locator('.row').filter({ has: page.getByRole('combobox', { name, exact: true }) });
    const set = async (name: string, value: string) => {
      const input = row(name).locator('input[type=text]');
      await input.fill(value);
      await input.press('Enter');
    };
    const swatch = row('Accent').locator('input[type=color]');
    await set('Accent', '#abbccd');
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=knob]').click();
    const input = row('Accent').locator('input[type=text]');
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.getAttribute('placeholder'), '#abbccd');
    assert.equal(await swatch.inputValue(), '#abbccd');
    await set('Accent', 'track');
    await set('Track', '#123456');
    assert.equal(await swatch.inputValue(), '#123456');
    await row('Accent').getByTitle('Back to the default').click();
    assert.equal(await swatch.inputValue(), '#abbccd');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
