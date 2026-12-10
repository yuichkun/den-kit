// A code part displays its declared settings when placed and when the musician changes them.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { openKit, savedRecord, startHarness, waitCompiled } from './harness.ts';

const part = `import { part } from '../kit';
export default part({
  props: {
    n: { type: 'number', label: 'Speed', default: 1, min: 0, max: 4 },
    pick: { type: 'select', label: 'Preset', default: 'a', options: ['a', 'b'] },
  },
  mount(root, kit) {
    const display = root.appendChild(document.createElement('output'));
    display.style.font = '24px var(--dk-font)';
    display.style.color = 'var(--dk-fg)';
    const show = (props: typeof kit.props) => {
      display.textContent = 'Speed ' + props.n + ' · Preset ' + props.pick;
    };
    show(kit.props);
    return kit.onProps(show);
  },
});`;

it(
  'a code part receives its number range and select options without rewriting the work',
  { timeout: 300000 },
  async t => {
    const h = await startHarness({ pod: true });
    t.after(() => h.close());
    const { page, errors } = await openKit(h, { clearStorage: false });
    await waitCompiled(page);
    const initial = { n: 10, pick: 'zzz' };
    const placed = await page.evaluate(
      ({ part, initial }) => {
        const k = (window as any).__kit;
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]: [string]) => p !== 'src/kit/controls.ts' && !p.startsWith('src/kit/behaviors/'),
          ),
        );
        return k.commit([
          { op: 'setProjectFiles', files: { ...files, 'src/parts/readout.ts': part } },
          {
            op: 'addElement',
            element: {
              id: 'readout',
              kind: 'code',
              part: 'readout',
              rect: { x: 20, y: 20, w: 300, h: 55 },
              props: initial,
            },
          },
        ]).ok;
      },
      { part, initial },
    );
    assert.equal(placed, true);
    await page.getByTestId('view-plugin').click();
    const cell = page.locator('[data-element=readout] [data-code-state=ready] iframe');
    await cell.waitFor({ timeout: 120000 });
    const display = cell.contentFrame().locator('output');
    assert.equal(await display.innerText(), 'Speed 4 · Preset a');

    const saved = await savedRecord(page, 'den-kit:editor:work', 'src/parts/readout.ts');
    assert.deepEqual(JSON.parse(JSON.parse(saved).text).ui.elements.readout.props, initial);

    for (const [props, expected] of [
      [{ n: -3 }, 'Speed 0 · Preset a'],
      [{ n: 2.5, pick: 'b' }, 'Speed 2.5 · Preset b'],
      [{ n: 'fast', pick: 'other' }, 'Speed 1 · Preset a'],
    ] as const) {
      const updated = await page.evaluate(
        props =>
          (window as any).__kit.commit([{ op: 'updateElement', id: 'readout', set: { props } }]).ok,
        props,
      );
      assert.equal(updated, true);
      await display.filter({ hasText: expected }).waitFor();
      assert.deepEqual(
        await page.evaluate(() => (window as any).__kit.doc.value.ui.elements.readout.props),
        props,
      );
    }
    assert.deepEqual(errors, []);
  },
);
