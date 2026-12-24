// The workspace in the browser: the AI panel sits next to the canvas on a wide window
// (never over it), work goes by keyboard (request, stop, undo, back to the canvas),
// playing and editing go on while the AI works, nothing ever asks you to choose, the
// keyboard bar folds and comes back as it was left, the patch keys (⌘A, nudge, duplicate,
// redo, fit, zoom) and zoom buttons, the UI view that scales to its window (Sound ⇄ UI,
// Play ⇄ Edit, full screen), the computer keys (octaves, ⌘. stops every note) and the
// start screen that appears only when asked for. Fake the model only.
import { instrumentSession } from '../fakes/instrument-session.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import {
  openKit,
  outputPeak,
  reloadKit,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;
const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const active = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el
      ? `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ''}`
      : '';
  });
async function settled(page: Page, text: string, timeout = 30000) {
  await page.waitForFunction(
    t => {
      const o = (window as any).__kit.requests.history.value
        .filter((x: any) => x.text === t)
        .at(-1);
      return o && !o.live && o.status !== 'working' && o.status !== 'thinking';
    },
    text,
    { timeout },
  );
  return kit(page, k => k.requests.history.value.at(-1));
}
/** Four knobs on the plugin (one transaction). */
const KNOBS = `k => {
  const knob = (id, label, node, port, min, max, scale, value, x) => [{ op: 'addNode', node: { id, type: 'ui.knob', label, pos: { x: -300, y: x }, panel: { x, y: 120, w: 110, h: 130 }, config: { min, max, scale, unit: '' }, values: { value } } }, { op: 'connect', from: { node: id, port: 'out' }, to: { node, port } }];
  k.commit([...knob('kcut', 'Cutoff', 'cut1', 'hz', 40, 8000, 'log', 300, 40), ...knob('kres', 'Resonance', 'filter1', 'resonance', 0.5, 8, 'linear', 0.707, 180), ...knob('krel', 'Release', 'aenv1', 'release', 0.01, 2, 'log', 0.12, 320), ...knob('kgain', 'Level', 'gain1', 'gain', 0, 0.5, 'linear', 0.12, 460)]);
}`;

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({ runtime: fixture.host, localBrowser: true });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

describe('the AI panel', () => {
  it('sits next to the canvas and never over it on a wide window; ⌘J hides it and the canvas takes the room', async () => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1100, height: 760 },
    ]) {
      const { page, errors } = await openKit(h, { viewport });
      await waitCompiled(page);
      const dock = await box(page, '[data-testid=ai-dock]'),
        canvas = await box(page, '[data-testid=workspace]');
      assert.ok(!overlaps(dock, canvas), `${viewport.width}: ${JSON.stringify({ dock, canvas })}`);
      assert.ok(dock.height > viewport.height * 0.85, 'full height');
      assert.ok(dock.width <= viewport.width * 0.37 + 1, 'gives way on a narrow window');
      // Requests and answers stay inside the panel, in readable type.
      await page.keyboard.press('Control+k');
      await page.keyboard.type('longer release');
      await page.keyboard.press('Enter');
      await page.waitForSelector('[data-testid=ai-result][data-status=applied]');
      const line = await box(page, '[data-testid=ai-result]');
      assert.ok(!overlaps(line, canvas));
      assert.ok(
        (await page.$eval('[data-testid=ai-result] .ask', el =>
          parseFloat(getComputedStyle(el).fontSize),
        )) >= 16,
      );
      assert.ok(
        (await page.$eval('[data-testid=ai-input]', el =>
          parseFloat(getComputedStyle(el).fontSize),
        )) >= 16,
      );
      await page.keyboard.press('Escape'); // leave the prompt
      await page.keyboard.press('Control+j');
      await page.waitForSelector('[data-testid=ai-dock]', { state: 'hidden' });
      assert.ok((await box(page, '[data-testid=workspace]')).width > canvas.width + 250);
      await page.keyboard.press('Control+j');
      await page.waitForSelector('[data-testid=ai-dock]', { state: 'visible' });
      assert.deepEqual(errors, []);
      await page.close();
    }
  });

  it('keyboard only: ask, Esc back to the canvas (its keys work again), ⌘Z takes the request back', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const release = await kit(page, k => k.doc.value.nodes.aenv1.values.release);
    await page.keyboard.press('Enter'); // Enter anywhere jumps to the prompt
    assert.equal(await active(page), 'textarea[ai-input]');
    await page.keyboard.type('longer release');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=ai-result][data-status=applied]');
    assert.equal(await active(page), 'textarea[ai-input]', 'ready for the next request');
    await page.keyboard.press('Escape');
    assert.notEqual(await active(page), 'textarea[ai-input]');
    await page.keyboard.press('Control+a'); // a canvas key, no click needed
    assert.equal(
      await kit(page, k => k.selection.value.length),
      await kit(page, k => Object.keys(k.doc.value.nodes).length),
    );
    await page.keyboard.press('Control+z');
    assert.equal(await kit(page, k => k.doc.value.nodes.aenv1.values.release), release);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('requests go to the LLM without choosing a route; the keys play and hand edits land while it works; Esc stops it; no buttons to pick', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.waitForFunction(
      () => {
        const state = (window as any).__kit.bridge.state.value;
        return state.connection === 'online' && state.runtime.state === 'ok';
      },
      null,
      {
        timeout: 30000,
      },
    );
    await page.keyboard.press('Control+k');
    await page.keyboard.type('make it pop somehow');
    await page.keyboard.press('Enter');
    const line = await settled(page, 'make it pop somehow');
    assert.equal(line.route, 'llm', JSON.stringify(line));
    assert.equal(await page.locator('[data-testid=ai-history] button').count(), 0);
    // A long request: Esc stops it from the keyboard.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('slow please');
    await page.keyboard.press('Shift+Enter');
    await page.waitForSelector('[data-testid=ai-stop]');
    // While it works, the keys still play and a hand edit lands.
    await page.locator('[data-testid=ai-input]').blur();
    await page.keyboard.down('a');
    assert.deepEqual(await kit(page, k => [...k.heldNotes.value]), [48]);
    assert.ok((await outputPeak(page)) > 0.005, 'the note sounds while the AI works');
    await page.keyboard.up('a');
    const x0 = await kit(page, k => k.doc.value.nodes.osc1.pos.x);
    await page.locator('.vue-flow__node[data-id="osc1"] header').click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.pos.x), x0 + 12);
    assert.equal(await kit(page, k => k.requests.history.value.at(-1).live), true);
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Escape');
    assert.equal((await settled(page, 'slow please')).status, 'stopped');
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('the keyboard bar', () => {
  it('folds to a rail and opens again with its button or ⇧⌘K, and the canvas takes the room; the computer keys play on', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const keys = page.locator('[data-testid=keyboard] dk-keyboard');
    const canvas = async () => (await box(page, '[data-testid=workspace]')).height;
    const height = await canvas();
    await page.getByTestId('keyboard-close').click();
    await keys.waitFor({ state: 'hidden' });
    assert.ok((await canvas()) > height + 40, 'the canvas takes the room');
    await page.keyboard.down('a');
    assert.deepEqual(await kit(page, k => [...k.heldNotes.value]), [48]);
    assert.ok((await outputPeak(page)) > 0.005, 'the note sounds');
    await page.keyboard.up('a');
    await page.getByTestId('keyboard-open').click();
    await keys.waitFor({ state: 'visible' });
    assert.equal(await canvas(), height);

    await page.keyboard.press('Control+Shift+KeyK');
    await keys.waitFor({ state: 'hidden' });
    // In the prompt too, which keeps what is typed; there, ⌘K alone is what goes to it.
    assert.notEqual(await active(page), 'textarea[ai-input]');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('longer');
    await page.keyboard.press('Control+Shift+KeyK');
    await keys.waitFor({ state: 'visible' });
    assert.equal(await page.inputValue('[data-testid=ai-input]'), 'longer');
    assert.equal(await active(page), 'textarea[ai-input]');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('comes back from full screen and from a reload as it was left', async () => {
    const { page, errors } = await openKit(h, { clearStorage: false });
    await waitCompiled(page);
    const keys = page.locator('[data-testid=keyboard] dk-keyboard');
    await page.getByTestId('keyboard-close').click();
    await page.keyboard.press('Control+Shift+KeyF');
    await page.getByTestId('leave-focus').waitFor();
    assert.ok(await page.getByTestId('keyboard').isHidden());
    await page.keyboard.press('Control+Shift+KeyK'); // nothing to open here
    await page.keyboard.press('Escape');
    await page.getByTestId('leave-focus').waitFor({ state: 'hidden' });
    assert.ok(await page.getByTestId('keyboard-open').isVisible());
    assert.ok(await keys.isHidden());

    await reloadKit(page);
    await page.getByTestId('keyboard-open').waitFor();
    assert.ok(await keys.isHidden());
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('patch zoom', () => {
  it('zooms the modules with the on-screen buttons and disables each button at its limit', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const controls = page.getByRole('group', { name: 'Patch zoom' });
    await controls.getByText('Zoom', { exact: true }).waitFor();
    const zoomIn = controls.getByRole('button', { name: 'Zoom in', exact: true });
    const zoomOut = controls.getByRole('button', { name: 'Zoom out', exact: true });
    const moduleWidth = async () => (await box(page, '.vue-flow__node[data-id="osc1"]')).width;
    const initial = await moduleWidth();
    await zoomIn.click();
    assert.ok(Math.abs((await moduleWidth()) - initial * 1.2) < 0.1, 'the module grows one step');
    await zoomOut.click();
    assert.ok(Math.abs((await moduleWidth()) - initial) < 0.1, 'the module returns to its size');

    for (const [towardLimit, awayFromLimit] of [
      [zoomOut, zoomIn],
      [zoomIn, zoomOut],
    ] as const) {
      for (let step = 0; step < 20 && (await towardLimit.isEnabled()); step++) {
        await towardLimit.click();
      }
      assert.ok(await towardLimit.isDisabled());
      await awayFromLimit.click();
      assert.ok(await towardLimit.isEnabled());
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('coming back to the patch from another view', () => {
  const pane = (page: Page) => page.locator('.vue-flow__transformationpane');
  /** The patch's pan and zoom. */
  const view = (page: Page) => pane(page).evaluate(el => (el as HTMLElement).style.transform);
  /** The patch zoomed in and moved, as nothing but the person leaves it. */
  async function look(page: Page) {
    const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
    for (let step = 0; step < 3; step++) await zoomIn.click();
    const patch = await box(page, '[data-testid=sound-view]');
    await page.mouse.move(patch.x + patch.width / 2, patch.y + patch.height / 2);
    const zoomed = await view(page);
    await page.mouse.wheel(120, 60);
    await page.waitForFunction(
      was =>
        document.querySelector<HTMLElement>('.vue-flow__transformationpane')!.style.transform !==
        was,
      zoomed,
    );
    return view(page);
  }
  const away = async (page: Page, to = 'ui') => {
    await page.getByTestId(`view-${to}`).click();
    await page.getByTestId('sound-view').waitFor({ state: 'detached' });
  };
  /** Back in the Sound view, once a fit would have moved it. */
  const back = async (page: Page) => {
    await page.getByTestId('view-sound').click();
    await page.locator('.vue-flow__node').first().waitFor();
    await page.waitForTimeout(300);
    return view(page);
  };

  it('keeps the pan and zoom the person left, in the main patch, inside a part and zoomed far out', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const left = await look(page);
    for (const to of ['ui', 'code']) {
      await away(page, to);
      assert.equal(await back(page), left, `back from ${to}`);
    }
    await page.keyboard.press('Control+Shift+KeyF');
    await page.getByTestId('sound-view').waitFor({ state: 'detached' });
    await page.keyboard.press('Control+Shift+KeyF');
    assert.equal(await back(page), left, 'back from full screen');

    await kit(page, k => {
      k.enterPart(k.commit([{ op: 'makePart', ids: ['osc1', 'filter1'] }]).created[0]);
    });
    await page.waitForTimeout(300);
    const inside = await look(page);
    await away(page);
    assert.equal(await back(page), inside, 'inside a part');

    // Zoomed out further than 20%, to see a module far from the others.
    await kit(page, k => {
      k.leavePart();
      k.commit([{ op: 'addNode', node: { type: 'den.lfo', pos: { x: 12000, y: 0 } } }]);
    });
    await page.keyboard.press('Shift+Digit1');
    await page.waitForTimeout(600);
    const far = await view(page);
    assert.ok(Number(/scale\((.+)\)/.exec(far)![1]) < 0.2, far);
    await away(page);
    assert.equal(await back(page), far, 'zoomed far out');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('fits the patch in view when an AI added modules to it, or another work was opened', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const opened = await view(page);
    /** The view is the fitted one: Shift+1 does not move it. */
    const assertFitted = async () => {
      const now = await view(page);
      await page.keyboard.press('Shift+Digit1');
      await page.waitForTimeout(600);
      assert.equal(await view(page), now);
    };
    /** A step of one AI request. */
    const ai = (...ops: object[]) =>
      page.evaluate(
        step =>
          (window as any).__kit.commit(step, {
            author: { kind: 'ai-llm', take: 't1' },
            group: 'request',
          }),
        ops,
      );
    const lfo = (id: string, x: number) => ({
      op: 'addNode',
      node: { id, type: 'den.lfo', pos: { x, y: 600 } },
    });
    await ai(lfo('near', 0));
    await page.waitForTimeout(600);
    const left = await look(page);
    // The request goes on, with nothing new on the patch: a value, and a control on the plugin.
    await away(page);
    await ai(
      { op: 'setValue', node: 'near', port: 'rate', value: 3 },
      {
        op: 'addNode',
        node: { id: 'knob', type: 'ui.knob', binding: { node: 'near', port: 'rate' } },
      },
    );
    assert.equal(await back(page), left);
    await away(page);
    await ai(lfo('far', 3000));
    assert.notEqual(await back(page), left);
    await assertFitted();

    // Leaving as the view starts to move to a module the AI just added.
    await page.evaluate(() => {
      const pane = document.querySelector('.vue-flow__transformationpane')!;
      new MutationObserver((_, moves) => {
        moves.disconnect();
        document.querySelector<HTMLElement>('[data-testid=view-ui]')!.click();
      }).observe(pane, { attributes: true, attributeFilter: ['style'] });
    });
    await ai(lfo('farther', 6000));
    await page.getByTestId('sound-view').waitFor({ state: 'detached' });
    await back(page);
    await assertFitted();

    await look(page);
    await away(page);
    await kit(page, k => k.loadStarter('bass'));
    assert.equal(await back(page), opened);
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('patch keys', () => {
  it('⌘A selects all; arrows nudge (Shift: more) as one undo step; ⌘D duplicates, ⌘Y redoes; ⇧1 fits; ⌘= / ⌘- zoom', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.locator('.vue-flow__node[data-id="osc1"] header').click();
    const x0 = await kit(page, k => k.doc.value.nodes.osc1.pos.x);
    const steps = await kit(page, k => k.history.size);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.pos.x), x0 + 3 * 12 + 48);
    assert.equal(await kit(page, k => k.history.size), steps + 1);
    await page.keyboard.press('Control+z');
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.pos.x), x0);
    // ⌘D duplicates the selection as one undo step, and selects the copy; ⌘Y redoes.
    const count = () => kit(page, k => Object.keys(k.doc.value.nodes).length);
    const n0 = await count();
    await page.keyboard.press('Control+KeyD');
    assert.equal(await count(), n0 + 1);
    assert.deepEqual(
      await kit(page, k => {
        const [id, ...rest] = k.selection.value;
        return [id !== 'osc1', rest.length, k.doc.value.nodes[id].type];
      }),
      [true, 0, await kit(page, k => k.doc.value.nodes.osc1.type)],
    );
    await page.keyboard.press('Control+z');
    assert.equal(await count(), n0);
    await page.keyboard.press('Control+KeyY');
    assert.equal(await count(), n0 + 1);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+a');
    assert.equal(
      await kit(page, k => k.selection.value.length),
      await kit(page, k => Object.keys(k.doc.value.nodes).length),
    );
    const zoom = () =>
      page.evaluate(() =>
        Number(
          /scale\(([\d.]+)\)/.exec(
            (document.querySelector('.vue-flow__transformationpane') as HTMLElement).style
              .transform,
          )?.[1] ?? 1,
        ),
      );
    const waitZoom = (expected: number, tolerance = 0.00001) =>
      page.waitForFunction(
        ({ expected, tolerance }) => {
          const pane = document.querySelector('.vue-flow__transformationpane') as HTMLElement;
          const viewport = document.querySelector('.vue-flow__viewport') as HTMLElement & {
            __transition?: unknown;
          };
          const actual = Number(/scale\(([\d.]+)\)/.exec(pane.style.transform)?.[1] ?? 1);
          // Vue Flow's d3 transition remains on the viewport until the animated
          // zoom finishes. A second key before that can replace the first step.
          return !viewport.__transition && Math.abs(actual - expected) < tolerance;
        },
        { expected, tolerance },
      );
    const z0 = await zoom();
    await page.keyboard.press('Control+Equal');
    await waitZoom(z0 * 1.2);
    assert.ok((await zoom()) > z0);
    await page.keyboard.press('Control+Minus');
    await waitZoom(z0);
    await page.keyboard.press('Control+Minus');
    await waitZoom(z0 / 1.2);
    assert.ok((await zoom()) < z0);
    await page.keyboard.press('Shift+Digit1');
    await waitZoom(z0, 0.05);
    assert.ok(Math.abs((await zoom()) - z0) < 0.05, 'fit brings the whole patch back');
    await page.keyboard.press('Escape');
    assert.equal(await kit(page, k => k.selection.value.length), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('the UI view', () => {
  it('stays in Play on view shortcuts in full screen', async () => {
    const { page, errors } = await openKit(h);
    await page.keyboard.press('Control+Shift+KeyF');
    await page.getByTestId('leave-focus').waitFor();
    for (const shortcut of ['Control+KeyE', 'Control+Alt+KeyE']) {
      await page.keyboard.press(shortcut);
      assert.ok(await page.locator('[data-testid=ui-view] .stage:not(.editing)').isVisible());
      assert.ok(await page.getByTestId('leave-focus').isVisible());
    }
    await page.keyboard.press('Control+Alt+KeyN');
    await page.locator('[data-work=acid]').click();
    await page.getByTestId('start-screen').waitFor({ state: 'detached' });
    assert.ok(await page.locator('[data-testid=ui-view] .stage:not(.editing)').isVisible());
    await page.keyboard.press('Escape');
    await page.getByTestId('sound-view').waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  });

  for (const origin of ['Sound', 'Edit', 'Play']) {
    it(`returns to ${origin} after toggling full screen twice`, async () => {
      const { page } = await openKit(h);
      if (origin !== 'Sound') await page.getByTestId('view-ui').click();
      if (origin === 'Edit') {
        await page.getByTestId('plugin-edit').click();
        await page.getByTestId('ai-close').click();
      }
      const original = page.locator(
        origin === 'Sound'
          ? '[data-testid=sound-view]'
          : `[data-testid=plugin-${origin.toLowerCase()}].active`,
      );
      const ai = page.getByTestId('ai-dock');
      assert.ok(await original.isVisible());
      assert.equal(await ai.isVisible(), origin !== 'Edit');

      await page.keyboard.press('Control+Shift+KeyF');
      await page.getByTestId('leave-focus').waitFor();
      assert.ok(await page.locator('[data-testid=ui-view] .stage:not(.editing)').isVisible());
      assert.ok(await ai.isHidden());
      await page.keyboard.press('Control+Shift+KeyF');
      await page.getByTestId('leave-focus').waitFor({ state: 'hidden' });
      assert.ok(await original.isVisible(), `back in ${origin}`);
      assert.equal(await ai.isVisible(), origin !== 'Edit');
      await page.close();
    });
  }

  for (const exit of ['Leave full screen', 'browser exit']) {
    it(`returns to Code on ${exit}`, async () => {
      const { page } = await openKit(h);
      await page.getByTestId('view-code').click();
      await page.keyboard.press('Control+Shift+KeyF');
      await page.waitForFunction(() => document.fullscreenElement !== null);
      if (exit === 'browser exit') await page.evaluate(() => document.exitFullscreen());
      else await page.getByTestId('leave-focus').click();
      await page.getByTestId('leave-focus').waitFor({ state: 'hidden' });
      assert.ok(await page.getByTestId('code-view').isVisible());
      await page.close();
    });
  }

  it('fills its window and scales the panel; ⌥⌘E and ⌘E switch; edit keys; ⇧⌘F shows only the plugin', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.evaluate(`(${KNOBS})(window.__kit)`);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=ui-view]');
    const win = await box(page, '[data-testid=plugin-window]'),
      panel = await box(page, '[data-testid=panel]');
    assert.ok(
      Number(await page.getAttribute('[data-testid=panel]', 'data-scale')) > 1,
      'scaled up to the window',
    );
    assert.ok(
      Math.abs(panel.width - win.width) < 2 || Math.abs(panel.height - win.height) < 2,
      'fills one side of the window',
    );
    // Edit by keyboard: select, nudge, select all, take off, undo.
    await page.keyboard.press('Control+e');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.click('[data-widget=kres]');
    const x0 = await kit(page, k => k.doc.value.nodes.kres.panel.x);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal(
      await kit(page, k => k.doc.value.nodes.kres.panel.x),
      x0 + 1 + 10,
      'design-tool steps: 1 px, Shift 10 px',
    );
    await page.keyboard.press('Control+a');
    assert.equal(await kit(page, k => k.selection.value.length), 4);
    await page.keyboard.press('Delete');
    assert.equal(await page.locator('[data-widget]').count(), 0);
    await page.keyboard.press('Control+z');
    assert.equal(await page.locator('[data-widget]').count(), 4);
    await page.keyboard.press('Control+e');
    await page.waitForSelector('[data-testid=plugin-play].active');
    // Full screen: only the plugin, scaled to the whole window; Esc comes back.
    await page.keyboard.press('Control+Shift+KeyF');
    await page.waitForSelector('[data-testid=leave-focus]');
    assert.ok(
      !(await page.isVisible('.toolbar')) &&
        !(await page.isVisible('[data-testid=ai-dock]')) &&
        !(await page.isVisible('[data-testid=keyboard]')),
    );
    const full = await box(page, '[data-testid=plugin-window]');
    assert.ok(full.width >= 1430 && full.height >= 890, JSON.stringify(full));
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=leave-focus]', { state: 'detached' });
    assert.ok(await page.isVisible('[data-testid=ai-dock]'), 'the panel comes back as it was');
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=sound-view]');
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('widgets under the mouse', () => {
  it('matches the printed letters to playable MIDI notes at both octave limits', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const keyboard = page.getByTestId('keyboard');
    for (const [key, presses, start] of [
      ['z', 4, 0],
      ['x', 9, 108],
    ] as const) {
      for (let i = 0; i < presses; i++) await page.keyboard.press(key);
      const notes = await keyboard
        .locator('[data-note]')
        .evaluateAll(keys => keys.map(el => Number(el.getAttribute('data-note'))));
      assert.ok(notes.every(n => n >= 0 && n <= 127));
      for (const [offset, letter] of [...'awsedftgyhujk'].entries()) {
        const note = start + offset;
        const label = keyboard.locator(`[data-note="${note}"] .k`);
        assert.equal(await label.textContent(), letter.toUpperCase());
        await page.keyboard.down(letter);
        assert.deepEqual(await kit(page, k => k.heldNotes.value), [note]);
        await page.keyboard.up(letter);
        const bounds = (await label.boundingBox())!;
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        assert.deepEqual(await kit(page, k => k.heldNotes.value), [note]);
        await page.mouse.up();
        assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a knob drag ends on release (two drags are two undo steps); a key played with the mouse stops on release; Z and X move the octave, ⌘. stops every note', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.evaluate(`(${KNOBS})(window.__kit)`);
    await page.keyboard.press('Control+Alt+KeyE');
    const knob = page.locator('[data-widget=kres] dk-knob');
    await knob.waitFor();
    const value = () => kit(page, k => k.doc.value.nodes.kres.values.value);
    const v0 = await value();
    const drag = async (dy: number) => {
      const b = (await knob.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 10);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 10 - dy, { steps: 5 });
      await page.mouse.up();
    };
    await drag(30);
    const v1 = await value();
    await drag(30); // well within the 1.5 s merge window: only an ended gesture keeps it apart
    const v2 = await value();
    assert.ok(v0 < v1 && v1 < v2, `${v0} < ${v1} < ${v2}`);
    await page.keyboard.press('Control+z');
    assert.equal(await value(), v1, 'the second drag is its own undo step');
    // The keyboard at the bottom, played with the mouse: the key stops when released.
    const keys = (await page.locator('[data-testid=keyboard] dk-keyboard').boundingBox())!;
    await page.mouse.move(keys.x + keys.width * 0.3, keys.y + keys.height * 0.85);
    await page.mouse.down();
    await page.waitForFunction(() => (window as any).__kit.heldNotes.value.length === 1);
    await page.mouse.up();
    await page.waitForFunction(() => (window as any).__kit.heldNotes.value.length === 0, null, {
      timeout: 2000,
    });
    // The computer keys: A plays the C the keyboard shows (48), X and Z move it an octave; ⌘. stops every note.
    const held = () => kit(page, k => [...k.heldNotes.value].sort((a: number, b: number) => a - b));
    await page.keyboard.down('a');
    await page.keyboard.press('x');
    await page.keyboard.down('d');
    assert.deepEqual(await held(), [48, 64]);
    await page.keyboard.press('Control+Period');
    assert.deepEqual(await held(), []);
    await page.keyboard.up('d');
    await page.keyboard.up('a');
    await page.keyboard.press('z');
    await page.keyboard.press('z');
    await page.keyboard.down('a');
    assert.deepEqual(await held(), [36]);
    await page.keyboard.up('a');
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('widgets under the fingers', () => {
  it('a key or a button held by one finger stays held while another finger turns a knob', async () => {
    const context = await h.browser.newContext({
      hasTouch: true,
      viewport: { width: 800, height: 600 },
    });
    const page = await context.newPage();
    // The ready-made controls on a page of their own, as a touch screen shows them.
    await page.route(`${h.url}touch.html`, route =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><body style="margin:0">
          <dk-knob id="k" min="0" max="1" value="0.5" label="K" style="position:absolute;left:600px;top:100px;width:84px;height:96px"></dk-knob>
          <dk-toggle id="b" momentary label="Push" style="position:absolute;left:100px;top:100px;width:88px;height:88px"></dk-toggle>
          <dk-keyboard id="kb" style="position:absolute;left:50px;top:350px;width:500px;height:120px;display:block"></dk-keyboard>
          <script type="module">
            import { defineWidgets } from '/src/screen/widgets/widgets.ts';
            defineWidgets();
            window.__notes = [];
            document.querySelector('#kb').addEventListener('note', e => window.__notes.push(e.detail.on));
            window.__ready = true;
          </script></body>`,
      }),
    );
    await page.goto(`${h.url}touch.html`);
    await page.waitForFunction(() => (window as any).__ready === true);
    const fingers = await context.newCDPSession(page);
    type Finger = { x: number; y: number; id: number };
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Finger[]) => {
      await fingers.send('Input.dispatchTouchEvent', { type, touchPoints });
      await page.waitForTimeout(60);
    };
    const knob = { x: 642, y: 130, id: 2 };
    for (const first of [
      { x: 70, y: 450, id: 1 }, // a key of the keyboard
      { x: 144, y: 144, id: 1 }, // the button
    ]) {
      const value = await page.locator('#k').getAttribute('value');
      await touch('touchStart', [first]);
      await touch('touchStart', [first, knob]);
      await touch('touchMove', [first, { ...knob, y: 100 }]);
      const held = await page.evaluate(() => ({
        notes: (window as any).__notes.slice(),
        button: document.querySelector('#b')!.getAttribute('value'),
      }));
      await touch('touchEnd', []);
      assert.notEqual(await page.locator('#k').getAttribute('value'), value, 'the knob turns');
      if (first.y === 450) assert.deepEqual(held.notes, [true], 'the key still sounds');
      else assert.equal(held.button, 'true', 'the button is still on');
    }
    await context.close();
  });
});

describe('the start screen', () => {
  it('on a low window, scrolls to the row the keys move to: the work, the look, the sound', async () => {
    const { page, errors } = await openKit(h, {
      startScreen: true,
      start: false,
      viewport: { width: 1280, height: 720 },
    });
    await page.waitForSelector('[data-testid=start-screen]');
    const inView = (sel: string) =>
      page.evaluate(s => {
        const r = document.querySelector(s)!.getBoundingClientRect();
        // Within a pixel: scrolling into view can leave a fraction of one past the edge.
        return (
          r.top >= -1 && r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1
        );
      }, sel);
    await page.keyboard.press('Tab'); // the works
    await page.keyboard.press('ArrowDown');
    assert.ok(await inView('.work.current'), 'the work chosen shows');
    await page.keyboard.press('Tab'); // the looks
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('ArrowRight');
      assert.ok(await inView('[data-testid=start-looks] .chip.on'), `look ${i + 2} shows`);
    }
    await page.keyboard.press('Tab'); // sound only
    assert.ok(await inView('.row.sounds .chip.on'), 'the sound chosen shows');
    await page.keyboard.press('Shift+Tab'); // back to the looks
    assert.ok(await inView('[data-testid=start-looks] .chip.on'), 'the look shows again');
    assert.deepEqual(errors, []);
    await page.close();
  });
  it('opens on the first launch only; arrows and Enter start a work (and the sound); ⌥⌘N brings it back; Esc keeps the patch', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    await page.waitForSelector('[data-testid=start-screen]');
    assert.equal(await page.$('[data-testid=start-overlay]'), null, 'one screen at a time');
    assert.equal(await active(page), 'input[start-describe]');
    // On the first launch there is no patch of the person's to lose, so it does not say it replaces one.
    assert.equal(await page.$('[data-testid=start-replaces]'), null);
    await page.keyboard.press('ArrowRight'); // from the text to the works
    await page.keyboard.press('ArrowRight'); // the second work
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    assert.equal(await kit(page, k => k.doc.value.name), 'Septet');
    await page.waitForFunction(() => (window as any).__kit.engineState.value === 'running', null, {
      timeout: 30000,
    });
    await waitCompiled(page);
    // Asked for again: Esc leaves the patch as it is.
    const before = await kit(page, k => k.doc.value.revision);
    await page.keyboard.press('Control+Alt+KeyN');
    await page.waitForSelector('[data-testid=start-screen]');
    // den-kit keeps one work: asked for again, it says starting replaces the patch.
    assert.equal(
      (await page.textContent('[data-testid=start-replaces]'))?.trim(),
      'Starting replaces the current patch.',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    assert.equal(await kit(page, k => k.doc.value.revision), before);
    // Described in words: a new patch, and the request goes to the AI.
    await page.keyboard.press('Control+Alt+KeyN');
    await page.locator('[data-work]').first().hover();
    assert.equal(await active(page), 'input[start-describe]');
    const describeMax = await page.$eval(
      '[data-testid=start-describe]',
      e => (e as HTMLInputElement).maxLength,
    );
    // A longer description pasted in stops at the limit, and the screen says so.
    assert.equal(await page.locator('[data-testid=start-limit]').count(), 0);
    await page.keyboard.insertText('a warm bass '.repeat(Math.ceil(describeMax / 10)));
    assert.equal((await page.inputValue('[data-testid=start-describe]')).length, describeMax);
    assert.ok(await page.isVisible('[data-testid=start-limit]'));
    await page.fill('[data-testid=start-describe]', '');
    assert.equal(await page.locator('[data-testid=start-limit]').count(), 0);
    const requestsBefore = fixture.requests.length;
    await page.keyboard.type('build a bass');
    await page.keyboard.press('Enter');
    const line = await settled(page, 'build a bass');
    assert.equal(line.route, 'llm');
    assert.equal(fixture.requests.length, requestsBefore + 1);
    assert.equal(line.status, 'applied', JSON.stringify(line));
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.nodes).some((n: any) => n.type === 'kit.voiceIn'),
      ),
    );
    assert.ok(await page.isVisible('[data-testid=ai-dock]'));
    // Both prompt fields hold no more than a request carries: nothing is cut unseen.
    assert.ok(describeMax > 0);
    assert.equal(
      describeMax,
      await page.$eval('[data-testid=ai-input]', e => (e as HTMLTextAreaElement).maxLength),
    );
    await page.focus('[data-testid=ai-input]');
    await page.keyboard.insertText('more warmth '.repeat(Math.ceil(describeMax / 10)));
    assert.equal((await page.inputValue('[data-testid=ai-input]')).length, describeMax);
    assert.ok(await page.isVisible('[data-testid=ai-limit]'));
    await page.fill('[data-testid=ai-input]', '');
    assert.equal(await page.locator('[data-testid=ai-limit]').count(), 0);
    // A later launch with a saved patch does not show it.
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await kit(page, k => k.saveNow());
    await reloadKit(page);
    await page.waitForFunction(() => (window as any).__kit !== undefined);
    await page.waitForSelector('[data-testid=start-overlay]');
    assert.equal(await page.$('[data-testid=start-screen]'), null);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('has the keys while open: the work underneath does not hear them', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    // The patch underneath: a selected module, the arrows, Backspace and a note key.
    await kit(page, k => k.select(['osc1']));
    const pos = await kit(page, k => JSON.stringify(k.doc.value.nodes.osc1.pos));
    await page.keyboard.press('Control+Alt+KeyN');
    await page.waitForSelector('[data-testid=start-screen]');
    await page.keyboard.press('ArrowDown'); // off the text field, into the works
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Backspace');
    await page.keyboard.down('a');
    await page.waitForTimeout(100);
    assert.deepEqual(await kit(page, k => k.heldNotes.value), [], 'a note key played the work');
    await page.keyboard.up('a');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    assert.equal(await kit(page, k => JSON.stringify(k.doc.value.nodes.osc1?.pos)), pos);
    // The plugin's Edit underneath: Enter starts a work, and does not open the selected canvas's code.
    await page.keyboard.press('Control+Alt+KeyE');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('canvas');
    await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-element=canvas1] canvas');
    await page.keyboard.press('Control+Alt+KeyN');
    await page.waitForSelector('[data-testid=start-screen]');
    // A work with a canvas1 of its own, where that code would open.
    const at = await page.evaluate(() =>
      [...document.querySelectorAll('[data-work]')].findIndex(w =>
        w.querySelector('[data-element=canvas1]'),
      ),
    );
    assert.ok(at >= 0);
    await page.keyboard.press('ArrowDown');
    for (let i = 0; i < at; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid=canvas-editor]').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
