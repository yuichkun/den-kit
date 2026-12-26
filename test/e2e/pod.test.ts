// The AI's free environment. The (fake) model works in the pod like in any
// web project — reads the guide, writes a code part with bash, runs TypeScript
// and ESLint on it — and the part shows on the plugin from the work’s build,
// reads and moves a knob, and undoes with the request. The pod here is the test
// stand-in (this machine's bash, git, Node and npm behind BrowserPod's interface);
// the code parts' frames, the page's cross-origin isolation and the message
// protocol are the real ones.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Frame, Page } from 'playwright';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { checkDelay } from './delay.ts';
import { kitRoot, openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const snapshot = (page: Page) =>
  kit(page, k =>
    JSON.stringify({
      ui: k.doc.value.ui,
      nodes: Object.keys(k.doc.value.nodes).sort(),
      edges: Object.keys(k.doc.value.edges).sort(),
      files: k.doc.value.files,
    }),
  );

// Poll from Node so each asynchronous pod read finishes before checking its result.
async function waitForPodFile(
  page: Page,
  path: string,
  expected: string | null,
  { timeout = 20000, interval = 500 } = {},
) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const actual: string | null = await page.evaluate(
      path => (window as any).__kit.pod.readFile(path),
      path,
    );
    if (actual === expected || Date.now() >= deadline) {
      assert.equal(
        actual,
        expected,
        `Pod file ${path} did not reach the expected contents within ${timeout} ms`,
      );
      return;
    }
    await new Promise(resolve => setTimeout(resolve, interval));
  }
}

async function ask(page: Page, text: string, timeout = 300000) {
  await page.waitForFunction(() => (window as any).__kit.llm.ready);
  await page.keyboard.press('Control+k');
  await page.keyboard.type(text);
  await page.keyboard.press('Shift+Enter');
  await page.waitForFunction(
    t => {
      const o = (window as any).__kit.requests.history.value.at(-1);
      return o && o.text === t && !o.live && o.status !== 'thinking';
    },
    text,
    { timeout },
  );
  assert.deepEqual(fixture.errors, []);
  return kit(page, k => {
    const o = k.requests.history.value.at(-1);
    return { status: o.status, label: o.label, steps: o.steps, message: o.message };
  });
}
/** Wait until a code part on the plugin is ready; when it is not in time, say what it and the pod were doing. */
async function partReady(page: Page, element: string, timeout: number) {
  try {
    await page.waitForSelector(`[data-element=${element}] [data-code-state=ready]`, { timeout });
  } catch (error) {
    const seen = await page
      .evaluate(id => {
        const k = (window as any).__kit;
        const box = document.querySelector(`[data-element=${id}] [data-code-part]`);
        return {
          part: box?.getAttribute('data-code-state'),
          error: box?.getAttribute('data-code-error'),
          status: document.querySelector(`[data-element=${id}] [data-testid=code-status]`)
            ?.textContent,
          pod: `${k.pod.status.value.is}: ${k.pod.status.value.message ?? ''}`,
          build: k.codeParts.built.value?.from,
          log: k.pod.log.value
            .slice(-6)
            .map(
              (e: any) =>
                `${e.who} ${e.command.slice(0, 60)} → ${e.running ? 'running' : e.exitCode} (${e.ms} ms)`,
            ),
          // What the part's page told den-kit (its console lines included), and what the code tools printed.
          report: k.pod.parts.value[id] ?? null,
          builder: k.pod.builderOutput.value.slice(-1500),
        };
      }, element)
      .catch(() => null);
    // How far the part's page got: its frame's address and the files it has loaded.
    const frames = await Promise.all(
      page
        .frames()
        .filter(f => f.url().includes(`el=${element}`))
        .map(async f => ({
          url: f.url(),
          page: await f
            .evaluate(() => ({
              readyState: document.readyState,
              loaded: performance
                .getEntriesByType('resource')
                .map(e => e.name.replace(location.origin, ''))
                .slice(-12),
            }))
            .catch((e: Error) => e.message),
        })),
    );
    throw new Error(
      `${(error as Error).message.split('\n')[0]}\n${JSON.stringify({ ...seen, frames }, null, 1)}`,
    );
  }
}

async function partFrame(page: Page, part: string, timeout = 60000): Promise<Frame> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const f = page.frames().find(fr => fr.url().includes(`part=${part}`));
    if (f) return f;
    await page.waitForTimeout(200);
  }
  throw new Error(`No frame for part ${part}`);
}

/** Wait for a part's canvas to have the physical pixels occupied by its frame. */
async function canvasPixels(page: Page, element: string, frame: Frame) {
  const shown = await page.locator(`[data-element=${element}] iframe`).evaluate(el => {
    const { width, height } = el.getBoundingClientRect();
    return [Math.round(width * devicePixelRatio), Math.round(height * devicePixelRatio)];
  });
  await frame.waitForFunction(
    ([w, h]) => {
      const canvas = document.querySelector('canvas');
      return canvas?.width === w && canvas.height === h;
    },
    shown,
    { timeout: 5000 },
  );
  return shown;
}

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({ runtime: fixture.host, pod: true });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

describe('the pod: a free environment for the AI', () => {
  beforeEach(() => {
    fixture.errors.length = 0;
    fixture.toolResults.length = 0;
  });

  it('shows the missing part and its path on the plugin and in the part report', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      const placed = await kit(
        page,
        k =>
          k.commit([
            {
              op: 'addElement',
              element: {
                id: 'readout',
                kind: 'code',
                part: 'pad',
                rect: { x: 20, y: 20, w: 320, h: 60 },
              },
            },
          ]).ok,
      );
      assert.equal(placed, true);
      await page.getByTestId('view-ui').click();
      const box = page.locator('[data-element=readout] [data-code-state=missing]');
      await box.waitFor({ timeout: 120000 });
      const message = 'No part "pad" (src/parts/pad.ts).';
      assert.equal(await box.getByTestId('code-status').innerText(), message);
      assert.equal(await box.getAttribute('data-code-error'), message);
      assert.equal(await kit(page, k => k.pod.parts.value.readout.error), message);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it(
    'the AI writes a code part with bash, checks it with tsc and ESLint, puts it on the plugin; it reads and moves the knob; one ⌘Z takes it all back',
    { timeout: 420000 },
    async () => {
      // This context is fresh. Creating a part's frame must not delete the editor's open database.
      const { page, errors } = await openKit(h, { clearStorage: false });
      await waitCompiled(page);
      const before = await snapshot(page);
      const line = await ask(page, 'make a code part');
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(
        line.label,
        'Created a meter code part and placed it on the plugin',
        JSON.stringify(line),
      );
      assert.ok(
        line.steps.some((s: string) => /^ran `npm run check && npm run lint`$/.test(s)),
        line.steps.join(' | '),
      );
      // What the command changed is said once: the files kept in the work.
      assert.ok(
        line.steps.some((s: string) =>
          /^ran `mkdir -p src\/parts && cat > src\/parts\/meter\.ts …` · kept \d+ files in the work ✓$/.test(
            s,
          ),
        ),
        line.steps.join(' | '),
      );
      // The work keeps the project (the template, the part); node_modules and dist stay in the pod.
      const doc = await kit(page, k => k.doc.value);
      assert.match(doc.files['src/parts/meter.ts'].text, /kit\.norm\('knob1'\)/);
      assert.ok(
        doc.files['package.json'] && doc.files['AGENTS.md'] && doc.files['src/kit/index.ts'],
      );
      assert.ok(
        !Object.keys(doc.files).some(
          (p: string) => /^(node_modules|dist|\.git)\//.test(p) || p === 'src/kit/controls.ts',
        ),
      );
      assert.deepEqual(
        { kind: doc.ui.elements.meter1.kind, part: doc.ui.elements.meter1.part },
        { kind: 'code', part: 'meter' },
      );
      // What the model got back: the guide, real tool output with exit statuses, the look with the part drawn.
      const replies = fixture.toolResults.map(c => c.text);
      assert.ok(replies.some(r => /## Code parts/.test(r)));
      assert.ok(replies.some(r => /\[exit 0/.test(r)));
      assert.ok(replies.some(r => /Looked at the plugin/.test(r)));
      assert.ok(!replies.some(r => /code part meter1[^"]*(fails|is not showing)/.test(r)));
      // The pod's git has the request as a commit.
      await page.waitForFunction(() => (window as any).__kit.pod.log.value.length > 0);
      const gitLog = await kit(
        page,
        async k => (await k.pod.bash('git log --oneline', { who: 'den-kit' })).output,
      );
      assert.match(gitLog, /den-kit AI: Created a meter code part and placed it on the plugin/);

      // On the plugin: the part's page from the work’s build, drawing the knob.
      await page.click('[data-testid=ai-show-ui]');
      await partReady(page, 'meter1', 60000);
      const frame = await partFrame(page, 'meter');
      const height = () => frame.evaluate(() => document.getElementById('meter-bar')!.style.height);
      const norm = () =>
        kit(page, k => {
          const n = k.doc.value.nodes.knob1;
          const v = n.values.value,
            min = n.config.min,
            max = n.config.max;
          return Math.log(v / min) / Math.log(max / min);
        });
      const initialHeight = `${Math.round((await norm()) * 100)}%`;
      // The ready message precedes the first animation frame that draws the controls.
      await frame.waitForFunction(
        h => document.getElementById('meter-bar')?.style.height === h,
        initialHeight,
      );
      assert.equal(await height(), initialHeight);
      // The knob moves (the person turns it): the part follows.
      const initialValue = await kit(page, k => k.doc.value.nodes.knob1.values.value);
      await kit(page, k =>
        k.commit([{ op: 'setValue', node: 'knob1', port: 'value', value: 200 }], { label: 'turn' }),
      );
      await frame.waitForFunction(
        h => document.getElementById('meter-bar')!.style.height === h,
        `${Math.round((await norm()) * 100)}%`,
      );
      // A click on the part sets the knob (near the top: near the top of its range), as one undo step.
      const valueBefore = await kit(page, k => k.doc.value.nodes.knob1.values.value);
      await frame.click('#root', { position: { x: 30, y: 8 } });
      await page.waitForFunction(
        v => (window as any).__kit.doc.value.nodes.knob1.values.value !== v,
        valueBefore,
        { timeout: 10000 },
      );
      assert.ok((await norm()) > 0.9, `norm ${await norm()}`);
      // ⌘Z pressed while the part has the focus reaches den-kit: the click is undone.
      const meter = page.locator('[data-element=meter1] iframe');
      assert.ok(await meter.evaluate(el => document.activeElement === el));
      await page.keyboard.press('Control+z');
      await page.waitForFunction(
        v => (window as any).__kit.doc.value.nodes.knob1.values.value === v,
        valueBefore,
        { timeout: 10000 },
      );
      // Tab moves focus out before the kit passes the key on. Only the browser handles that Tab.
      const tab = await meter.evaluateHandle(iframe => {
        const result = { reported: false, forwarded: false };
        iframe.parentElement!.addEventListener(
          'keydown',
          e => {
            if (e.key === 'Tab') result.forwarded = true;
          },
          { once: true },
        );
        function report(e: MessageEvent) {
          if (e.source !== (iframe as HTMLIFrameElement).contentWindow) return;
          if (e.data?.type !== 'key' || e.data.kind !== 'keydown' || e.data.key !== 'Tab') return;
          result.reported = true;
          window.removeEventListener('message', report);
        }
        window.addEventListener('message', report);
        return result;
      });
      await page.keyboard.press('Tab');
      await page.waitForFunction(result => result.reported, tab);
      assert.ok(await meter.evaluate(el => document.activeElement !== el));
      assert.equal(await tab.evaluate(result => result.forwarded), false);
      // Click outside the part. The next undo goes through the editor and undoes only the turn.
      const uiTab = page.getByTestId('view-ui');
      await uiTab.click();
      assert.ok(await uiTab.evaluate(el => document.activeElement === el));
      await page.keyboard.press('Control+z');
      await page.waitForFunction(
        v => (window as any).__kit.doc.value.nodes.knob1.values.value === v,
        initialValue,
      );
      // Undo the whole AI request: the project, the part and the knob go.
      await page.keyboard.press('Control+z');
      assert.equal(await snapshot(page), before);
      // The pod follows the work: the part's file is gone from it too.
      await waitForPodFile(page, 'src/parts/meter.ts', null);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'a code part notifies its subscribers for external moves, its own set and setNorm, without repeating the host acknowledgment',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const created = await kit(page, k => {
        // den-kit's own files (the controls list, the kit's behaviors) are not kept in the work.
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
          ),
        );
        const result = k.commit([
          {
            op: 'addNode',
            node: {
              id: 'watchknob',
              type: 'ui.knob',
              config: { min: 0, max: 100, scale: 'linear' },
              values: { value: 10 },
            },
          },
          {
            op: 'setProjectFiles',
            files: {
              ...files,
              'src/parts/subscribed.ts': `import { part } from '../kit';
export default part({ mount(root, kit) {
  const display = root.appendChild(document.createElement('output'));
  display.id = 'subscribed-value';
  let calls = 0;
  const update = () => { display.textContent = String(kit.value('watchknob')); display.dataset.norm = String(kit.norm('watchknob')); display.dataset.calls = String(++calls); };
  update();
  const stop = kit.on('watchknob', update);
  const set = root.appendChild(document.createElement('button')); set.id = 'self-set'; set.textContent = 'set'; set.onclick = () => kit.set('watchknob', 120);
  const norm = root.appendChild(document.createElement('button')); norm.id = 'self-norm'; norm.textContent = 'norm'; norm.onclick = () => kit.setNorm('watchknob', 0.5);
  return stop;
} });\n`,
            },
          },
          {
            op: 'addElement',
            element: {
              id: 'subscribe1',
              kind: 'code',
              part: 'subscribed',
              rect: { x: 20, y: 20, w: 240, h: 100 },
              props: {},
            },
          },
        ]);
        return { ok: result.ok, error: result.error?.message };
      });
      assert.equal(created.ok, true, JSON.stringify(created.error));
      await page.click('[data-testid=view-ui]');
      await partReady(page, 'subscribe1', 60000);
      const f = await partFrame(page, 'subscribed');
      const displayed = async (value: number, norm: number, calls: number) => {
        await f.waitForFunction(
          v => document.getElementById('subscribed-value')?.textContent === String(v),
          value,
          { timeout: 5000 },
        );
        assert.equal(await f.locator('#subscribed-value').getAttribute('data-norm'), String(norm));
        assert.equal(
          await f.locator('#subscribed-value').getAttribute('data-calls'),
          String(calls),
        );
      };
      await displayed(10, 0.1, 1);
      await kit(page, k =>
        k.commit([{ op: 'setValue', node: 'watchknob', port: 'value', value: 30 }]),
      );
      await displayed(30, 0.3, 2);
      await f.click('#self-set');
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.watchknob.values.value === 100,
      );
      await displayed(100, 1, 3);
      await f.click('#self-set');
      await page.waitForTimeout(300);
      await displayed(100, 1, 3);
      await f.click('#self-norm');
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.watchknob.values.value === 50,
      );
      await displayed(50, 0.5, 4);
      await page.waitForTimeout(300);
      await displayed(50, 0.5, 4);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it('a code part sets and plays a knob whose values decrease as it turns up', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const created = await kit(page, k => {
      const files = Object.fromEntries(
        [...k.pod.wanted()].filter(
          ([p]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
        ),
      );
      return k.commit([
        {
          op: 'addNode',
          node: { id: 'depth', type: 'ui.knob', config: { min: 10, max: 0, initial: 3 } },
        },
        {
          op: 'setProjectFiles',
          files: {
            ...files,
            'src/parts/depth.ts': `import { behaviors, CONTROLS, part } from '../kit';
export default part({ mount(root, kit) {
  const knob = behaviors.createKnob(CONTROLS.depth);
  const unbind = kit.bind(knob, 'depth');
  const stop = behaviors.listen(root, knob);
  root.onkeydown = e => {
    if (e.key === '1') kit.set('depth', 6);
    if (e.key === '2') kit.setNorm('depth', 0.25);
    if (e.key === '3') kit.set('depth', 12);
    if (e.key === '4') kit.set('depth', -1);
  };
  return () => { unbind(); stop(); };
} });`,
          },
        },
        {
          op: 'addElement',
          element: {
            id: 'dial',
            kind: 'code',
            part: 'depth',
            rect: { x: 20, y: 20, w: 100, h: 100 },
            props: {},
          },
        },
      ]).ok;
    });
    assert.ok(created);
    await page.getByTestId('view-ui').click();
    await partReady(page, 'dial', 60000);
    const part = await partFrame(page, 'depth');
    for (const [key, value] of [
      ['1', 6],
      ['2', 7.5],
      ['PageUp', 6.5],
      ['3', 10],
      ['4', 0],
    ] as const) {
      await part.press('#root', key);
      await page.waitForFunction(
        v => (window as any).__kit.doc.value.nodes.depth.values.value === v,
        value,
        { timeout: 5000 },
      );
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    "a code part's own knob uses den-kit's knob behavior: same drag and keys, one drag one undo step; messages from anywhere but its frame are ignored",
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const created = await kit(page, k => {
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
          ),
        );
        const result = k.commit([
          {
            op: 'addNode',
            node: {
              id: 'ownknob',
              type: 'ui.knob',
              config: { min: 0, max: 100, scale: 'linear' },
              values: { value: 50 },
            },
          },
          {
            op: 'setProjectFiles',
            files: {
              ...files,
              'src/parts/own.ts': `import { CONTROLS, behaviors, part } from '../kit';
export default part({ mount(root, kit) {
  const pad = root.appendChild(document.createElement('div'));
  pad.id = 'own-knob';
  Object.assign(pad.style, { position: 'absolute', inset: '0' });
  const knob = behaviors.createKnob(CONTROLS.ownknob);
  const unbind = kit.bind(knob, 'ownknob');
  const unlisten = behaviors.listen(pad, knob);
  return () => { unbind(); unlisten(); };
} });\n`,
            },
          },
          {
            op: 'addElement',
            element: {
              id: 'own1',
              kind: 'code',
              part: 'own',
              rect: { x: 20, y: 20, w: 240, h: 240 },
              props: {},
            },
          },
        ]);
        return { ok: result.ok, error: result.error?.message };
      });
      assert.equal(created.ok, true, JSON.stringify(created.error));
      // The kit the part imports carries den-kit's behaviors, and the part type-checks against it.
      const check = await kit(page, k => k.pod.bash('npm run check', { who: 'ai' }));
      assert.equal(check.exitCode, 0, check.output);
      await page.click('[data-testid=view-ui]');
      await partReady(page, 'own1', 60000);
      const f = await partFrame(page, 'own');
      const value = () => kit(page, k => k.doc.value.nodes.ownknob.values.value);
      const steps = () => kit(page, k => k.history.size);
      const before = await steps();
      // Rule 1: 200 px of drag is the whole range, so 40 px up is 20 of 0–100, wherever it was grabbed.
      // The pad fills the frame. Measure its scaled bounds in the plugin, since
      // the cross-origin frame reports its own unscaled CSS pixels.
      await f.locator('#own-knob').waitFor();
      const pad = await page.locator('[data-element=own1] iframe').boundingBox();
      assert.ok(pad);
      const scale = pad.height / 240;
      const x = pad.x + pad.width / 2,
        y = pad.y + pad.height * 0.7;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (const dy of [10, 20, 30, 40]) await page.mouse.move(x, y - dy * scale);
      await page.mouse.up();
      const near = (v: number) =>
        page.waitForFunction(
          v => Math.abs((window as any).__kit.doc.value.nodes.ownknob.values.value - v) < 0.5,
          v,
        );
      await near(70);
      assert.equal(await steps(), before + 1, 'one drag is one undo step');
      // The code part made that move: it is the step's author.
      assert.deepEqual(await kit(page, k => k.history.peek()?.author), {
        kind: 'part',
        element: 'own1',
      });
      // Rule 4: the arrow keys move 1% of the range.
      await f.focus('#own-knob');
      await page.keyboard.press('ArrowUp');
      await near(71);
      // Rule 2: a double-click returns it to the control's default, as den-kit's own knob does
      // (a knob with no initial value starts from its min).
      await f.dblclick('#own-knob');
      await near(0);
      await kit(page, k => k.undo());
      await kit(page, k => k.undo());
      await kit(page, k => k.undo());
      assert.equal(await value(), 50);
      // A message that does not come from the part's frame, or not from its origin, is ignored.
      await page.evaluate(() => {
        const forged = { denkit: 1, type: 'set', id: 'ownknob', value: 5, gesture: 'forged' };
        window.postMessage(forged, '*');
        const other = document.body.appendChild(document.createElement('iframe'));
        other.srcdoc = `<script>parent.postMessage(${JSON.stringify(forged)}, '*')</script>`;
      });
      await page.waitForTimeout(500);
      assert.equal(await value(), 50);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it('a code part can listen along a rotated slider, including a press on its thumb', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    const ok = await kit(
      page,
      k =>
        k.commit([
          {
            op: 'addNode',
            node: {
              id: 'level',
              type: 'ui.slider',
              config: { min: 0, max: 1 },
              values: { value: 0.25 },
            },
          },
          {
            op: 'setProjectFiles',
            files: {
              ...Object.fromEntries(
                [...k.pod.wanted()].filter(
                  ([path]) =>
                    !path.startsWith('src/kit/behaviors/') && path !== 'src/kit/controls.ts',
                ),
              ),
              'src/parts/fader.ts': `import { behaviors, CONTROLS, part } from '../kit';
export default part({ mount(root, kit) {
  const track = root.appendChild(document.createElement('div'));
  track.id = 'track';
  track.style.cssText = 'position:absolute;top:80px;left:20px;width:160px;height:40px;rotate:90deg';
  const thumb = track.appendChild(document.createElement('div'));
  thumb.id = 'thumb';
  thumb.style.cssText = 'position:absolute;left:32px;top:8px;width:16px;height:24px';
  const slider = behaviors.createSlider(CONTROLS.level, { orientation: 'horizontal', length: 1 });
  const unbind = kit.bind(slider, 'level');
  const stop = behaviors.listen(track, slider, { coordinates: 'local' });
  return () => { stop(); unbind(); };
} });`,
            },
          },
          {
            op: 'addElement',
            element: {
              id: 'fader1',
              kind: 'code',
              part: 'fader',
              rect: { x: 20, y: 20, w: 200, h: 200 },
              props: {},
            },
          },
        ]).ok,
    );
    assert.ok(ok);
    await page.getByTestId('view-ui').click();
    await partReady(page, 'fader1', 60000);
    const frame = await partFrame(page, 'fader');
    const surface = (await page.locator('[data-element=fader1] iframe').boundingBox())!;
    const thumb = await frame.locator('#thumb').evaluate(el => {
      const r = el.getBoundingClientRect();
      return { x: (r.x + r.width / 2) / innerWidth, y: (r.y + r.height / 2) / innerHeight };
    });
    const x = surface.x + surface.width * thumb.x,
      y = surface.y + surface.height * thumb.y;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // One quarter of the 160 px track in the 200 px frame.
    await page.mouse.move(x, y + surface.height * (40 / 200), { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(
      () => Math.abs((window as any).__kit.doc.value.nodes.level.values.value - 0.5) < 0.02,
    );
    await page.close();
  });

  it(
    'a broken part: the plugin shows its error, the AI sees it in kit_look, fixes the file, and the part runs',
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const line = await ask(page, 'fix the broken part');
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(line.label, 'Fixed the broken part', JSON.stringify(line));
      const looks = fixture.toolResults
        .filter(c => /Looked at the plugin/.test(c.text))
        .map(c => c.text);
      assert.match(
        looks.at(-2)!,
        /The code part oops1 fails: mount: Error: oops: the canvas is missing/,
      );
      assert.doesNotMatch(looks.at(-1)!, /oops1 fails/);
      await page.click('[data-testid=ai-show-ui]');
      await partReady(page, 'oops1', 60000);
      const frame = await partFrame(page, 'oops');
      assert.equal(
        await frame.evaluate(() => document.getElementById('root')!.textContent),
        'fixed',
      );
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'creates a delay, adds Three.js, and keeps the sound across undo and reload',
    { timeout: 600000 },
    async () => {
      const { page, errors } = await openKit(h, { clearStorage: false });
      try {
        await waitCompiled(page);
        await page.keyboard.press('Control+Alt+KeyN');
        await page.locator('[data-card=empty]').click();
        await checkDelay(page);
        assert.deepEqual(fixture.errors, []);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    },
  );

  it('shows the last built part when code tools stop', { timeout: 180000 }, async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const created = await kit(page, k => {
      const files = Object.fromEntries(
        [...k.pod.wanted()].filter(
          ([p]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
        ),
      );
      const result = k.commit([
        {
          op: 'setProjectFiles',
          files: {
            ...files,
            'src/parts/again.ts': `import { part } from '../kit';\nexport default part({ mount(root) { root.textContent = 'again'; } });\n`,
          },
        },
        {
          op: 'addElement',
          element: {
            id: 'again1',
            kind: 'code',
            part: 'again',
            rect: { x: 20, y: 20, w: 200, h: 80 },
            props: {},
          },
        },
      ]);
      return { ok: result.ok, error: result.error?.message };
    });
    assert.equal(created.ok, true, JSON.stringify(created.error));
    await page.click('[data-testid=view-ui]');
    await partReady(page, 'again1', 60000);
    const frame = page.locator('[data-element=again1] iframe');
    const served = await frame.getAttribute('src');
    await kit(page, k => k.pod.dispose());
    await page.getByTestId('view-code').click();
    await page.getByTestId('view-ui').click();
    await partReady(page, 'again1', 30000);
    assert.equal(await frame.getAttribute('src'), served);
    assert.equal(await frame.contentFrame().getByText('again', { exact: true }).count(), 1);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'by hand: Insert ▸ Code part shows the starter from the pod; its settings come from the part; the terminal runs commands into the work',
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.click('[data-testid=view-ui]');
      await page.waitForSelector('[data-testid=ui-view]');
      await page.keyboard.press('Control+KeyE');
      await page.waitForSelector('[data-testid=plugin-edit].active');
      await page.keyboard.press('Shift+Space');
      await page.waitForSelector('[data-testid=insert-menu]');
      await page.keyboard.type('code part');
      await page.keyboard.press('Enter');
      const id = await kit(
        page,
        k => Object.values<any>(k.doc.value.ui.elements).find(e => e.kind === 'code')?.id,
      );
      assert.ok(id);
      assert.equal(
        await kit(page, k => typeof k.doc.value.files['src/parts/wave.ts']?.text),
        'string',
      );
      await partReady(page, id, 120000);
      await canvasPixels(page, id, await partFrame(page, 'wave'));
      // The inspector shows the setting the part declares (its colour).
      await page.waitForSelector('[data-testid=code-part-state]');
      await page.waitForSelector('[data-prop=color]', { timeout: 20000 });
      // The person's own command: what it changes lands as their undo step.
      const r = await kit(page, async k => {
        const out = await k.pod.runForYou(
          "sed 's/Colour/Color/' src/parts/wave.ts > src/parts/wave.ts.tmp && mv src/parts/wave.ts.tmp src/parts/wave.ts && grep -c Color src/parts/wave.ts",
        );
        return { exit: out.result.exitCode, output: out.result.output, changed: out.changed };
      });
      assert.deepEqual(r, { exit: 0, output: '1', changed: ['src/parts/wave.ts'] });
      assert.match(
        await kit(page, k => k.doc.value.files['src/parts/wave.ts'].text),
        /label: 'Color'/,
      );
      assert.equal(
        await kit(page, k => k.history.peek()?.label),
        "Terminal: sed 's/Colour/Color/' src/parts/wave.ts > src/parts/wave.ts.tmp && mv src/parts/wave.ts.tmp src/parts/wave.ts && grep -c Color src/parts/wave.ts".slice(
          0,
          70,
        ),
      );
      // ⌘Z: the edit goes, then the part and its project.
      await kit(page, k => {
        k.undo();
        k.undo();
      });
      assert.deepEqual(await kit(page, k => k.doc.value.files), {});
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    "the guide's code part example type-checks, draws in its Colour and follows its size, plugin scale and display density",
    { timeout: 120000 },
    async () => {
      // The example the AI copies, as the guide shows it.
      const guide = readFileSync(join(kitRoot, 'pod-template/AGENTS.md'), 'utf8');
      const example = /```ts\n([\s\S]*?)```/.exec(guide)?.[1];
      assert.ok(example, 'the guide shows a ts example');
      // Leave 768 px for the 640 px plugin between the two panels to test a 1.2× scale.
      const { page, errors } = await openKit(h, { viewport: { width: 1480, height: 900 } });
      await waitCompiled(page);
      const created = await page.evaluate(example => {
        const k = (window as any).__kit;
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
          ),
        );
        const result = k.commit([
          {
            op: 'addNode',
            node: {
              id: 'kcut',
              type: 'ui.knob',
              config: { min: 20, max: 20000, scale: 'log' },
              values: { value: 1000 },
            },
          },
          { op: 'setProjectFiles', files: { ...files, 'src/parts/example.ts': example } },
          {
            op: 'addElement',
            element: {
              id: 'example1',
              kind: 'code',
              part: 'example',
              rect: { x: 0, y: 0, w: 240, h: 120 },
              props: {},
            },
          },
        ]);
        return { ok: result.ok, error: result.error?.message };
      }, example);
      assert.equal(created.ok, true, JSON.stringify(created.error));
      const check = await kit(page, k => k.pod.bash('npm run check', { who: 'ai' }));
      assert.equal(check.exitCode, 0, check.output);
      await page.click('[data-testid=view-ui]');
      await partReady(page, 'example1', 60000);
      const f = await partFrame(page, 'example');
      const pixels = () => canvasPixels(page, 'example1', f);
      const placed = await pixels();
      assert.deepEqual(placed, [288, 144]);
      assert.equal(
        await kit(
          page,
          k =>
            k.commit([
              {
                op: 'updateElement',
                id: 'example1',
                set: { rect: { x: 0, y: 0, w: 240, h: 240 } },
              },
            ]).ok,
        ),
        true,
      );
      assert.deepEqual(await pixels(), [placed[0], placed[0]]);
      await page.setViewportSize({ width: 1900, height: 1200 });
      await page.waitForFunction(
        () =>
          document.querySelector('[data-element=example1] iframe')!.getBoundingClientRect().width >
          320,
      );
      const larger = await pixels();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1900,
        height: 1200,
        deviceScaleFactor: 2,
        mobile: false,
      });
      // Ask Chromium to re-evaluate its resolution media queries on the emulated display.
      await cdp.send('Emulation.setEmulatedMedia', { media: 'screen' });
      const denser = await pixels();
      assert.ok(Math.abs(denser[0]! - 2 * larger[0]!) <= 1);

      // The arc takes the part's Colour: a look token or any CSS colour.
      for (const [color, css] of [
        ['fg', 'var(--dk-fg)'],
        ['#ff0000', '#ff0000'],
      ]) {
        const set = await page.evaluate(
          color =>
            (window as any).__kit.commit([
              { op: 'updateElement', id: 'example1', set: { props: { color } } },
            ]).ok,
          color,
        );
        assert.equal(set, true);
        // Some of the canvas's pixels are that colour, as the part's page resolves it.
        const drawn = await f
          .waitForFunction(
            css => {
              const probe = document.body.appendChild(document.createElement('i'));
              probe.style.color = css;
              const one = document.createElement('canvas').getContext('2d')!;
              one.fillStyle = getComputedStyle(probe).color;
              probe.remove();
              one.fillRect(0, 0, 1, 1);
              const want = one.getImageData(0, 0, 1, 1).data;
              const c = document.querySelector('canvas')!;
              const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
              for (let i = 0; i < d.length; i += 4)
                if ([0, 1, 2, 3].every(j => d[i + j] === want[j])) return true;
              return false;
            },
            css,
            { timeout: 5000 },
          )
          .then(
            () => true,
            () => false,
          );
        assert.ok(drawn, `the arc is drawn in ${color}`);
      }
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});

describe('the Code view', () => {
  it('shows startup and sync failures, then retries without losing a kept edit', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      await page.getByTestId('view-code').click();
      await page.evaluate(() => {
        const tools = window.__kit.pod!.tools;
        if (tools.is !== 'available') throw Error('Expected code tools.');
        const create = tools.workspace.create;
        tools.workspace.create = async () => {
          tools.workspace.create = create;
          throw Error('The project took too long to start.');
        };
      });
      await page.getByRole('button', { name: 'Start code tools' }).click();
      const code = page.getByTestId('view-code');
      const dot = code.locator('.pod-dot.failed');
      await dot.waitFor();
      await page.getByTestId('pod-message').filter({ hasText: 'too long' }).waitFor();
      const retry = page.getByRole('button', { name: 'Retry code tools' });
      await retry.click();
      const ready = page.getByTestId('pod-state').filter({ hasText: 'Ready' });
      await ready.waitFor({ timeout: 180000 });
      await page.evaluate(async () => {
        const host = await window.__kit.pod!.ensure();
        const write = host.writeFile.bind(host);
        host.writeFile = async (path, body) => {
          if (!path.endsWith('/src/main.ts')) return write(path, body);
          host.writeFile = write;
          throw Error('Write failed.');
        };
      });
      await page.locator('[data-file="src/main.ts"]').click();
      const file = page.getByTestId('file-text');
      const text = (await file.inputValue()) + '\n// A kept edit';
      await file.fill(text);
      await page.getByTestId('file-keep').click();
      await dot.waitFor();
      await page.getByTestId('pod-message').filter({ hasText: 'could not update' }).waitFor();
      assert.match(await page.getByTestId('pod-fix').innerText(), /retry code tools/i);
      assert.equal(await file.inputValue(), text);
      await retry.click();
      await ready.waitFor();
      assert.equal(await dot.count(), 0);
      assert.equal(await file.inputValue(), text);
      await waitForPodFile(page, 'src/main.ts', text);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it(
    "starts the pod, runs the person's commands into the work, keeps an edited file with ⌘S, and the pod check passes every step",
    { timeout: 420000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.click('[data-testid=view-code]');
      await page.waitForSelector('[data-testid=code-view]');
      // It takes the whole workspace (the module sidebar steps aside).
      const box = (await page.locator('[data-testid=code-view]').boundingBox())!;
      assert.ok(box.width > 900, `width ${box.width}`);
      // A new page: its pod starts when asked (or when the work needs it).
      const dot = page.getByTestId('view-code').locator('.pod-dot');
      assert.equal(await dot.count(), 0);
      await page.click('[data-testid=pod-start]');
      await page.waitForFunction(
        () => (window as any).__kit.pod.status.value.is === 'ready',
        null,
        {
          timeout: 180000,
        },
      );
      assert.equal(await dot.count(), 0);
      assert.equal(await page.getByTestId('pod-state').innerText(), 'Ready');
      await page.fill('[data-testid=pod-command]', 'echo hello > note.txt && cat note.txt');
      await page.press('[data-testid=pod-command]', 'Enter');
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.files['note.txt']?.text === 'hello\n',
        null,
        { timeout: 30000 },
      );
      const entry = await kit(page, k => {
        const e = k.pod.log.value.filter((x: any) => x.who === 'you').at(-1);
        return { command: e.command, exitCode: e.exitCode, output: e.output };
      });
      assert.deepEqual(entry, {
        command: 'echo hello > note.txt && cat note.txt',
        exitCode: 0,
        output: 'hello',
      });
      assert.ok(
        await kit(page, k => !!k.doc.value.files['package.json']),
        "the template became the work's",
      );
      // Edit the file in den-kit: ⌘S keeps it in the work, and the pod gets it.
      await page.click('[data-file="note.txt"]');
      await page.fill('[data-testid=file-text]', 'hello again\n');
      await page.press('[data-testid=file-text]', 'Control+s');
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.files['note.txt']?.text === 'hello again\n',
      );
      await waitForPodFile(page, 'note.txt', 'hello again\n', { interval: 300 });
      // Code is coloured by its kind of file (a text file is not).
      assert.equal(await page.locator('[data-testid=code-view] .paint span').count(), 0);
      await page.click('[data-file="src/main.ts"]');
      await page.waitForSelector('[data-testid=code-view] .paint .hljs-keyword');
      // Diagnostics stay out of the ordinary workspace; expand them to run every check.
      assert.equal(await page.locator('[data-testid=code-diagnostics]').getAttribute('open'), null);
      assert.equal(await page.locator('[data-testid=pod-check]').isVisible(), false);
      await page.locator('[data-testid=code-diagnostics] summary').click();
      const before = await snapshot(page);
      const beforeCheck = await kit(page, k => k.doc.value.files);
      const run = page.getByTestId('pod-check');
      const panel = page.getByTestId('pod-check-panel');
      await run.click();
      // The summary appears on completion even if a step failed. Report the results immediately.
      await panel.getByRole('button', { name: 'Copy' }).waitFor({ timeout: 300000 });
      assert.equal(await run.isEnabled(), true);
      const steps = await panel
        .locator('.step')
        .evaluateAll(els =>
          els.map(e => `${(e as HTMLElement).dataset.step}:${e.className.replace('step ', '')}`),
        );
      assert.deepEqual(
        steps,
        [
          'boot:ok',
          'tools:ok',
          'check:ok',
          'lint:ok',
          'install:ok',
          'offline:ok',
          'build:ok',
          'git:ok',
          'part:ok',
          'edit:ok',
        ],
        await panel.innerText(),
      );
      // Temporary previews never replace the current work's build, nor do they remain on disk.
      assert.equal(
        page.frames().some(f => f.url().includes('_den-kit-check')),
        false,
      );
      assert.equal(
        await kit(page, k =>
          Object.keys(k.codeParts.built.value.files).some(path => path.includes('_den-kit-check')),
        ),
        false,
      );
      const remaining = await kit(page, k =>
        k.pod.bash(
          'find src/parts -name "_den-kit-check-*.ts" && find "$HOME/.den-kit" -name "check-install.*"',
          { who: 'den-kit' },
        ),
      );
      assert.equal(remaining.exitCode, 0);
      assert.equal(remaining.output, '');
      assert.deepEqual(await kit(page, k => k.doc.value.files), beforeCheck);
      assert.equal(await snapshot(page), before);
      assert.equal(await kit(page, k => k.pod.readFile('note.txt')), 'hello again\n');
      assert.equal(
        await kit(page, k =>
          Object.keys(k.doc.value.files).some((p: string) => p.includes('_den-kit-check')),
        ),
        false,
      );
      assert.equal(
        await kit(page, async k => await k.pod.readFile('src/parts/_den-kit-check.ts')),
        null,
      );
      await checkCodeTools(page);
      assert.equal(await snapshot(page), before);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  // Exercise the operations that would change a real project separately from its diagnostics.
  async function checkCodeTools(page: Page) {
    const command = (script: string) =>
      page.evaluate(script => (window as any).__kit.pod.bash(script, { who: 'den-kit' }), script);
    const installed = await kit(page, k => k.pod.installPackages('is-number@7.0.0'));
    assert.equal(installed.exitCode, 0, installed.output);
    const version = await command(`node -p "require('is-number/package.json').version"`);
    assert.equal(version.exitCode, 0, version.output);
    assert.equal(version.output, '7.0.0');

    // The fake pod closes access after install with a loopback proxy. Check that both
    // clients hit it, using a reserved name so a DNS failure cannot count as success.
    const curl = await command('curl -sS -m 5 -o /dev/null https://pod-check.invalid/');
    assert.equal(curl.exitCode, 7, curl.output);
    assert.match(curl.output, /127\.0\.0\.1/);
    const node = await command(
      `node -e "fetch('https://pod-check.invalid/', {signal: AbortSignal.timeout(5000)}).then(() => process.exit(1), e => console.log(e.cause?.code, e.cause?.address))"`,
    );
    assert.equal(node.exitCode, 0, node.output);
    assert.equal(node.output, 'ECONNREFUSED 127.0.0.1');
    const git = await command('git status --short -- note.txt && git log -1 --format=%s');
    assert.equal(git.exitCode, 0, git.output);
    assert.equal(git.output, '?? note.txt\nden-kit: start');

    // Load a part in the work's published build, then save an edit through Code.
    const part = (word: string) =>
      `import { part } from '../kit';\nexport default part({ mount(root) { root.textContent = '${word}'; } });\n`;
    const created = await page.evaluate(source => {
      const k = (window as any).__kit;
      const result = k.commit([
        { op: 'setProjectFiles', files: { 'src/parts/probe.ts': source } },
        {
          op: 'addElement',
          element: {
            id: 'probe1',
            kind: 'code',
            part: 'probe',
            rect: { x: 20, y: 20, w: 200, h: 80 },
            props: {},
          },
        },
      ]);
      return { ok: result.ok, error: result.error?.message };
    }, part('first'));
    assert.equal(created.ok, true, created.error);
    const show = async (word: string) => {
      await page.getByTestId('view-ui').click();
      await partReady(page, 'probe1', 60000);
      const frame = page.locator('[data-element=probe1] iframe');
      await frame.contentFrame().getByText(word, { exact: true }).waitFor({ timeout: 60000 });
      const src = await frame.getAttribute('src');
      assert.ok(src);
      assert.equal(
        new URL(src).origin,
        await kit(page, k => k.host.sandbox.origin(k.doc.value.id)),
      );
      return kit(page, k => k.codeParts.built.value.from);
    };
    const first = await show('first');
    await page.getByTestId('view-code').click();
    // A long terminal log must leave the project files accessible above the two panels.
    const files = await page.getByTestId('code-files').boundingBox();
    const log = await page.getByTestId('pod-log').boundingBox();
    assert.ok(files && log && files.height > log.height, JSON.stringify({ files, log }));
    await page.click('[data-file="src/parts/probe.ts"]');
    await page.getByTestId('file-text').fill(part('second'));
    await page.getByTestId('file-text').press('Control+s');
    await waitForPodFile(page, 'src/parts/probe.ts', part('second'));
    assert.notEqual(await show('second'), first);
    await kit(page, k => {
      k.undo();
      k.undo();
    });
    await waitForPodFile(page, 'src/parts/probe.ts', null);
  }
});

describe('with code tools disabled', () => {
  let bare: Harness;
  before(async () => {
    bare = await startHarness({ bridge: false });
  });
  after(async () => {
    await bare?.close();
  });
  it(
    'a code part says the pod is off and how to turn it on; nothing else breaks',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(bare);
      await waitCompiled(page);
      assert.equal(await kit(page, k => k.pod.status.value.is), 'unavailable');
      assert.match(await kit(page, k => k.pod.status.value.fix), /code tools enabled/i);
      await kit(page, k =>
        k.commit(
          [
            { op: 'setProjectFiles', files: { 'src/parts/x.ts': 'export default 1;' } },
            {
              op: 'addElement',
              element: {
                id: 'code1',
                kind: 'code',
                part: 'x',
                rect: { x: 10, y: 10, w: 200, h: 100 },
                props: {},
              },
            },
          ],
          { label: 'add' },
        ),
      );
      await page.click('[data-testid=view-ui]');
      await page.waitForSelector('[data-element=code1] [data-code-state=off]');
      assert.match(
        await page.locator('[data-element=code1] [data-testid=code-status]').innerText(),
        /Code part "x": no pod .*Code tools are off/,
      );
      // Browser developers get setup instructions in Code.
      await page.click('[data-testid=view-code]');
      assert.match(await page.locator('[data-testid=pod-fix]').innerText(), /code tools enabled/i);
      assert.equal((await waitCompiled(page)).status, 'ok');
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
