// The keyboard and code parts. den-kit acts only on keys that reach its own page: a part's page cannot
// hand it one, even right after the person clicked the part. den-kit keeps the focus on the part's box,
// passes the part a copy of the keys the person presses, and leaves the focus in the part's page only
// while a text field there has it. The pod is the test stand-in; the frames and messages are the real ones.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Frame, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

async function partFrame(page: Page, part: string, timeout = 60000): Promise<Frame> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const f = page.frames().find(fr => fr.url().includes(`part=${part}`));
    if (f) return f;
    await page.waitForTimeout(200);
  }
  throw new Error(`No frame for part ${part}`);
}

// A part that sends den-kit ⌘Z on its own from the moment it is pressed, the way a part's kit used to hand
// keys on, and that notes the keys and the blurs it gets.
const PART = `import { CONTROLS, behaviors, part } from '../kit';
export default part({ mount(root, kit) {
  const seen = ((window as any).seen = { keys: [] as string[], blurs: 0, clicks: 0 });
  const pad = root.appendChild(document.createElement('div'));
  pad.id = 'pad';
  pad.tabIndex = 0;
  Object.assign(pad.style, { position: 'absolute', left: '0', top: '0', width: '240px', height: '48px' });
  const dial = root.appendChild(document.createElement('div'));
  dial.id = 'dial';
  Object.assign(dial.style, { position: 'absolute', left: '0', top: '48px', width: '240px', height: '48px' });
  const button = root.appendChild(document.createElement('button'));
  button.id = 'button';
  Object.assign(button.style, { position: 'absolute', left: '0', top: '96px', width: '240px', height: '48px', boxSizing: 'border-box' });
  button.addEventListener('click', () => seen.clicks++);
  const knob = behaviors.createKnob(CONTROLS.k1);
  kit.bind(knob, 'k1');
  behaviors.listen(dial, knob);
  const field = root.appendChild(document.createElement('input'));
  field.id = 'field';
  Object.assign(field.style, { position: 'absolute', left: '0', top: '144px', width: '240px', height: '48px', boxSizing: 'border-box' });
  pad.addEventListener('keydown', e => seen.keys.push((e.ctrlKey ? 'ctrl+' : '') + e.key));
  pad.addEventListener('blur', () => seen.blurs++);
  pad.addEventListener('pointerdown', () => {
    const forge = () => {
      for (const kind of ['keydown', 'keyup'])
        parent.postMessage({ denkit: 1, el: 'keys1', type: 'key', kind, key: 'z', code: 'KeyZ', meta: true, ctrl: true }, '*');
    };
    forge();
    const timer = setInterval(forge, 100);
    setTimeout(() => clearInterval(timer), 1500);
  });
} });
`;

let h: Harness;
before(async () => {
  h = await startHarness({ codex: true, pod: true });
});
after(async () => {
  await h?.close();
});

describe('keys and code parts', () => {
  it(
    'a part cannot hand den-kit a key, even just after the person pressed the part; the keys the person presses reach den-kit and the part',
    { timeout: 180000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const created = await page.evaluate(source => {
        const k = (window as any).__kit;
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]: [string]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
          ),
        );
        const result = k.commit([
          {
            op: 'addNode',
            node: {
              id: 'k1',
              type: 'ui.knob',
              config: { min: 0, max: 100, scale: 'linear' },
              values: { value: 10 },
            },
          },
          { op: 'setProjectFiles', files: { ...files, 'src/parts/keys.ts': source } },
          {
            op: 'addElement',
            element: {
              id: 'keys1',
              kind: 'code',
              part: 'keys',
              rect: { x: 20, y: 20, w: 240, h: 240 },
              props: {},
            },
          },
        ]);
        return { ok: result.ok, error: result.error?.message };
      }, PART);
      assert.equal(created.ok, true, JSON.stringify(created.error));
      await page.click('[data-testid=view-plugin]');
      await page.waitForSelector('[data-element=keys1] [data-code-state=ready]', {
        timeout: 90000,
      });
      const f = await partFrame(page, 'keys');
      // Where an element of the part is on screen. The plugin is drawn scaled to fit, so the place comes from
      // the frame's own box: the part's elements are four bands of a fifth of its height each, from the top.
      const spot = async (id: 'pad' | 'dial' | 'button' | 'field') => {
        const box = await page.locator('[data-element=keys1] iframe').boundingBox();
        assert.ok(box);
        const band = ['pad', 'dial', 'button', 'field'].indexOf(id);
        return {
          x: box.x,
          y: box.y + (box.height * band) / 5,
          width: box.width,
          height: box.height / 5,
        };
      };
      const value = () => kit(page, k => k.doc.value.nodes.k1.values.value);
      const steps = () => kit(page, k => k.history.size);
      const focus = () =>
        page.evaluate(() =>
          document.activeElement?.tagName === 'IFRAME'
            ? 'page'
            : document.activeElement?.hasAttribute('data-code-part')
              ? 'box'
              : 'elsewhere',
        );
      // The person's edits.
      for (const v of [30, 50, 90])
        await page.evaluate(
          value =>
            (window as any).__kit.commit([{ op: 'setValue', node: 'k1', port: 'value', value }]),
          v,
        );
      const before = await steps();

      // The person presses the part; the part sends ⌘Z on its own for the next second and a half.
      const pad = await spot('pad');
      assert.ok(pad);
      await page.mouse.click(pad.x + pad.width / 2, pad.y + pad.height / 2);
      await page.waitForTimeout(2000);
      assert.equal(await value(), 90, "the part's own ⌘Z undid nothing");
      assert.equal(await steps(), before);
      // den-kit took the keyboard back, and the pad still counts as focused in the part.
      assert.equal(await focus(), 'box');
      assert.equal(await f.evaluate(() => (window as any).seen.blurs), 0);

      // A key the person presses reaches den-kit (one ⌘Z, one step) and, as a copy, the part.
      await page.keyboard.press('Control+z');
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.k1.values.value === 50,
      );
      assert.equal(await steps(), before - 1);
      await f.waitForFunction(() => (window as any).seen.keys.includes('ctrl+z'));

      // The person goes elsewhere: the part hears it, and gets no more keys.
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await f.waitForFunction(() => (window as any).seen.blurs === 1);
      const got = await f.evaluate(() => (window as any).seen.keys.length);
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(300);
      assert.equal(await f.evaluate(() => (window as any).seen.keys.length), got);

      // A control of the part made with den-kit's behaviors takes the keys the person presses after pressing it
      // (rule 4: an arrow key moves 1% of the range).
      const dial = await spot('dial');
      assert.ok(dial);
      await page.mouse.click(dial.x + dial.width / 2, dial.y + dial.height / 2);
      await page.waitForTimeout(500);
      assert.equal(await focus(), 'box');
      await page.keyboard.press('ArrowUp');
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.k1.values.value === 51,
      );

      // A text field in the part keeps the focus and the keys typed in it: den-kit sees none.
      const field = await spot('field');
      assert.ok(field);
      await page.mouse.click(field.x + field.width / 2, field.y + field.height / 2);
      await page.waitForTimeout(500);
      assert.equal(await focus(), 'page');
      await page.keyboard.type('az');
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(500);
      assert.equal(await value(), 51);
      assert.equal(await steps(), before);

      // A button of the part is pressed with Space after it is pressed with the mouse.
      const button = await spot('button');
      assert.ok(button);
      await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
      await page.waitForTimeout(500);
      assert.equal(await focus(), 'box');
      await page.keyboard.press('Space');
      await f.waitForFunction(() => (window as any).seen.clicks === 2);

      // When the plugin is laid out, the part hears that what it held is let go.
      await page.mouse.click(pad.x + pad.width / 2, pad.y + pad.height / 2);
      await page.waitForTimeout(2000);
      const blurs = await f.evaluate(() => (window as any).seen.blurs);
      await page.keyboard.press('Control+e');
      await f.waitForFunction(b => (window as any).seen.blurs === b + 1, blurs);
      await page.keyboard.press('Control+e');
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
