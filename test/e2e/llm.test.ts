import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { instrumentSession } from '../fakes/instrument-session.ts';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const lines = (page: Page) =>
  kit(page, k =>
    k.requests.history.value.map((o: any) => ({
      id: o.id,
      text: o.text,
      status: o.status,
      route: o.route,
      label: o.label,
      message: o.message,
      note: o.note,
      steps: o.steps,
      reply: o.reply,
      undone: o.undone,
      fix: o.fix,
    })),
  );
const lineFor = async (page: Page, text: string) =>
  (await lines(page)).filter((l: { text: string }) => l.text === text).at(-1);

async function ready(page: Page) {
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
}
/** Type into the prompt; Enter and Shift+Enter both send to the LLM. */
async function prompt(page: Page, text: string, toLlm = false) {
  await page.keyboard.press('Control+k');
  await page.keyboard.type(text);
  await page.keyboard.press(toLlm ? 'Shift+Enter' : 'Enter');
}
async function settled(page: Page, text: string, timeout = 90000) {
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
  return lineFor(page, text);
}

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

describe('musical requests through the editor', () => {
  it(
    'Shift+Enter: the LLM edits the live patch while it works, listens (spectrogram); one ⌘Z undoes the request',
    { timeout: 180000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      assert.match((await page.textContent('[data-testid=ai-status]')) ?? '', /● Studio$/);
      const before = await kit(page, k => JSON.stringify(Object.keys(k.doc.value.nodes).sort()));
      // Record, for every LLM step that lands, whether its request was still running.
      await kit(page, k => {
        (window as any).__landedLive = [];
        k.onTransaction((tx: any) => {
          if (tx.author.kind === 'ai-llm')
            (window as any).__landedLive.push(
              k.requests.history.value.find((o: any) => o.id === tx.author.take)?.live,
            );
        });
      });
      await prompt(page, 'wobble the cutoff', true);
      await page.waitForSelector('[data-route=llm] [data-testid=ai-activity]', { timeout: 15000 });
      const line = await settled(page, 'wobble the cutoff');
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(line.label, 'Added an LFO that wobbles the cutoff (checked by listening).');
      assert.ok(
        line.steps.some((s: string) => /\+ lfo2.* ✓$/.test(s)),
        line.steps.join(' | '),
      ); // landed: checked and compiled
      assert.ok(
        line.steps.some((s: string) => /listened \(-?\d/.test(s)),
        line.steps.join(' | '),
      );
      assert.equal(await kit(page, k => k.history.peek().author.kind), 'ai-llm');
      assert.ok(await kit(page, k => !!k.doc.value.nodes.lfo2 && !!k.doc.value.nodes.sum2));
      assert.deepEqual(
        await page.evaluate(() => (window as any).__landedLive),
        [true],
        'the edit landed while the request was still running',
      );
      assert.equal((await waitCompiled(page)).status, 'ok');
      // The render ran in the browser worker: real metrics and a PNG went back to the model.
      const listen = fixture.spectra.at(-1)!;
      assert.deepEqual(listen.types, ['text', 'image']);
      assert.equal(listen.mime, 'image/png');
      assert.match(listen.prefix, /^iVBORw0KGgo/);
      // ⌘Z right after sending, with the focus still in the (empty) prompt, takes the whole LLM edit back.
      const nodes = () => kit(page, k => JSON.stringify(Object.keys(k.doc.value.nodes).sort()));
      const after = await nodes();
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
        'ai-input',
      );
      // While something is typed, ⌘Z belongs to the text.
      await page.keyboard.type('more');
      await page.keyboard.press('Control+z');
      assert.equal(await nodes(), after, 'typing in the prompt keeps its own undo');
      await page.locator('[data-testid=ai-input]').fill('');
      await page.keyboard.press('Control+z');
      assert.equal(await nodes(), before);
      assert.equal((await lineFor(page, 'wobble the cutoff')).undone, true);
      // ⇧⌘Z puts it back, and ⌘Y works the same way.
      await page.keyboard.press('Control+Shift+z');
      assert.equal(await nodes(), after);
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+y');
      assert.equal(await nodes(), after);
      await page.keyboard.press('Control+z');
      assert.equal(await nodes(), before);
      assert.deepEqual(errors, []);
      assert.deepEqual(fixture.errors, []);
      await page.close();
    },
  );

  it(
    'a codebox request goes to the LLM by itself; its compile error comes back with the line; the fixed code plays',
    { timeout: 180000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      await prompt(page, 'write a bitcrusher');
      const line = await settled(page, 'write a bitcrusher');
      assert.equal(line.route, 'llm');
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.deepEqual(fixture.errors, []);
      const broken = fixture.toolResults.find(c => c.name === 'kit_write_codebox' && c.error);
      assert.ok(broken, 'the compile error went back to the model');
      assert.match(broken.text, /crush1/);
      assert.match(broken.text, /would not compile/);
      assert.equal(await kit(page, k => k.doc.value.nodes.crush1.values.bits), 4);
      assert.match(broken.text, /Nothing was applied/);
      assert.match(await kit(page, k => k.doc.value.nodes.crush1.code), /floor\(\)/);
      assert.equal((await waitCompiled(page)).status, 'ok');
      await kit(page, k => k.noteOn(45, 100));
      assert.ok((await outputPeak(page, 400)) > 0.001, 'the crushed bass sounds');
      await kit(page, k => k.noteOff(45));
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it('adds a stereo reverb from the AI panel example', { timeout: 120000 }, async () => {
    const { page, errors } = await openKit(h);
    await ready(page);
    await prompt(page, 'add reverb');
    const line = await settled(page, 'add reverb');
    assert.deepEqual(fixture.errors, []);
    assert.equal(line.status, 'applied', JSON.stringify(line));
    assert.equal(line.label, 'Added stereo reverb.');
    assert.equal(await kit(page, k => k.doc.value.nodes.verb1.type), 'den.algorithmicReverb');
    assert.equal((await waitCompiled(page)).status, 'ok');
    await kit(page, k => k.noteOn(45, 100));
    assert.ok((await outputPeak(page, 400)) > 0.001);
    await kit(page, k => k.noteOff(45));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('merges an immediate follow-up and undoes both edits together', async () => {
    const { page, errors } = await openKit(h);
    await ready(page);
    const values = () =>
      kit(page, k => [
        k.doc.value.nodes.filter1.values.resonance,
        k.doc.value.nodes.aenv1.values.release,
      ]);
    const before = await values();
    // Send both in one frame, before opening the conversation can finish.
    await kit(page, k => {
      k.requests.run('more resonance');
      k.requests.run('longer release');
    });
    const main = await settled(page, 'more resonance');
    const addition = await settled(page, 'longer release');
    assert.equal(main.status, 'applied', JSON.stringify(main));
    assert.equal(addition.status, 'merged', JSON.stringify(addition));
    assert.deepEqual(await values(), [3, 0.6]);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await values(), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'Esc stops a running request; nothing had landed, so nothing changed',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      const before = await kit(page, k => k.doc.value.revision);
      await prompt(page, 'slow please', true);
      await page.waitForFunction(
        () =>
          /thinking/.test(
            document.querySelector('[data-route=llm] [data-testid=ai-activity]')?.textContent ?? '',
          ),
        null,
        { timeout: 15000 },
      );
      await page.keyboard.press('Escape');
      const line = await settled(page, 'slow please', 20000);
      assert.equal(line.status, 'stopped');
      assert.equal(await kit(page, k => k.doc.value.revision), before);
      assert.equal(await kit(page, k => k.llm.busy.value), false);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it('the hidden AI panel shows a running request until it finishes', async () => {
    const { page, errors } = await openKit(h);
    await ready(page);
    await prompt(page, 'slow please');
    await page.getByTestId('ai-activity').waitFor();
    await page.keyboard.press('Control+j');
    const open = page.getByTestId('ai-open');
    await open.waitFor();
    const spinner = open.locator('.ai-spinner');
    assert.ok(await spinner.isVisible(), 'the button shows the running request');
    assert.match((await open.getAttribute('title')) ?? '', /AI is working/);
    assert.equal((await settled(page, 'slow please', 30000)).status, 'applied');
    assert.ok(await open.isVisible());
    assert.equal(await spinner.count(), 0);
    assert.doesNotMatch((await open.getAttribute('title')) ?? '', /working/i);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Esc clears the patch selection while the AI panel is hidden and the request finishes', async () => {
    const { page, errors } = await openKit(h);
    await ready(page);
    await prompt(page, 'slow please');
    await page.getByTestId('ai-activity').waitFor();
    await page.keyboard.press('Control+j');
    await page.getByTestId('ai-open').waitFor();
    await page.locator('.vue-flow__node[data-id="osc1"] header').click();
    assert.deepEqual(await kit(page, k => k.selection.value), ['osc1']);
    await page.keyboard.press('Escape');
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    assert.equal(await kit(page, k => k.llm.busy.value), true);
    assert.equal((await settled(page, 'slow please', 30000)).status, 'applied');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'a short edit typed with Enter while the LLM works is added to it',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      await prompt(page, 'slow please', true);
      await page.waitForFunction(
        () =>
          /thinking/.test(
            document.querySelector('[data-route=llm] [data-testid=ai-activity]')?.textContent ?? '',
          ),
        null,
        { timeout: 15000 },
      );
      await prompt(page, 'brighter');
      const merged = await settled(page, 'brighter', 20000);
      assert.equal(merged.route, 'llm');
      assert.equal(merged.status, 'merged');
      const line = await settled(page, 'slow please', 30000);
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), 2400);
      // The request it went into stays the latest line, with what it did.
      assert.equal(await page.locator('[data-testid=ai-result] .ask').textContent(), 'slow please');
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'your edit made while it works stays yours: ⌘Z takes back yours, then the request',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      const hz = await kit(page, k => k.doc.value.nodes.cut1.values.hz);
      await prompt(page, 'add delay and open the filter', true);
      // The LLM's step lands first (cutoff 1500, level 0.2); then the user turns the cutoff.
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.cut1.values.hz === 1500,
        null,
        { timeout: 15000 },
      );
      await kit(page, k => k.commit([{ op: 'setValue', node: 'cut1', port: 'hz', value: 444 }]));
      const line = await settled(page, 'add delay and open the filter', 30000);
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(
        await kit(page, k => k.doc.value.nodes.cut1.values.hz),
        444,
        'the user’s value stays',
      );
      assert.equal(
        await kit(page, k => k.doc.value.nodes.gain1.values.gain),
        0.2,
        'the LLM edit landed',
      );
      await page.locator('[data-testid=ai-input]').blur();
      await page.keyboard.press('Control+z');
      assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), 1500);
      await page.keyboard.press('Control+z');
      assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), hz);
      assert.notEqual(await kit(page, k => k.doc.value.nodes.gain1.values.gain), 0.2);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'your edit made while it works, then more of the request: ⌘Z all the way gives back the work before it',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      const values = () =>
        kit(page, k => ({
          hz: k.doc.value.nodes.cut1.values.hz,
          gain: k.doc.value.nodes.gain1.values.gain,
          steps: k.history.size,
        }));
      const start = await values();
      await prompt(page, 'open the filter, then raise the level', true);
      await page.waitForFunction(
        () => (window as any).__kit.doc.value.nodes.cut1.values.hz === 1500,
        null,
        { timeout: 15000 },
      );
      await kit(page, k => k.commit([{ op: 'setValue', node: 'cut1', port: 'hz', value: 444 }]));
      const line = await settled(page, 'open the filter, then raise the level', 30000);
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.deepEqual(await values(), { hz: 444, gain: 0.2, steps: start.steps + 2 });
      await page.locator('[data-testid=ai-input]').blur();
      await page.keyboard.press('Control+z');
      assert.deepEqual(await values(), { hz: 444, gain: start.gain, steps: start.steps + 1 });
      await page.keyboard.press('Control+z');
      assert.deepEqual(await values(), start);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'a request’s running time counts from when it was sent, however long the panel sat idle',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await ready(page);
      await page.waitForTimeout(4000);
      await prompt(page, 'silent model', true);
      // Read the running time while the 1.5 s request is still going.
      const shown: string[] = [];
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(100);
        const live = await kit(page, k => k.requests.history.value.at(-1)?.live);
        if (!live) break;
        shown.push((await page.textContent('[data-testid=ai-time]')) ?? '');
      }
      await settled(page, 'silent model', 30000);
      const seconds = shown
        .map(t => /([\d.]+) (m?s)/.exec(t))
        .filter(m => m !== null)
        .map(m => (m[2] === 's' ? Number(m[1]) : Number(m[1]) / 1000));
      assert.ok(seconds.length > 0, `no running time was shown: ${JSON.stringify(shown)}`);
      assert.ok(Math.max(...seconds) < 3, `the running time started late: ${shown.join(', ')}`);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
