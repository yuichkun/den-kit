// The plugin screen with the AI: the (fake) model builds the plugin screen with den-kit's
// tools in this page — reads it, writes a design brief, edits, looks at it
// (the real off-screen picture and checks), fixes what the look found, looks
// again — and the person sees it land on the plugin; one ⌘Z takes it all back.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { instrumentSession } from '../fakes/instrument-session.ts';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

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

describe('the LLM builds the plugin screen', () => {
  it(
    'reads, writes a brief, edits, looks, fixes what it found, looks again; the plugin shows it; one ⌘Z undoes it',
    { timeout: 180000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const s = (window as any).__kit.bridge.state.value;
          return s.connection === 'online' && s.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      const before = await kit(page, k =>
        JSON.stringify({
          ui: k.doc.value.ui,
          nodes: Object.keys(k.doc.value.nodes).sort(),
          panel: k.doc.value.panel,
        }),
      );
      await page.keyboard.press('Control+k');
      await page.keyboard.type('design the screen');
      await page.keyboard.press('Shift+Enter');
      await page.waitForFunction(
        () => {
          const o = (window as any).__kit.requests.history.value.at(-1);
          return o && o.text === 'design the screen' && !o.live && o.status !== 'thinking';
        },
        null,
        { timeout: 120000 },
      );
      const line = await kit(page, k => {
        const o = k.requests.history.value.at(-1);
        return { status: o.status, label: o.label, steps: o.steps, screen: o.screen };
      });
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(line.label, 'Built a night-drive screen (fixed 2 issues found by the checks)');
      assert.equal(line.steps.filter((s: string) => s.startsWith('listened (')).length, 1);
      assert.equal(line.screen, true);
      assert.ok(
        line.steps.some((s: string) => /^looked at the screen \(\d+ to fix\)$/.test(s)),
        line.steps.join(' | '),
      );
      assert.ok(line.steps.includes('looked at the screen (fine)'), line.steps.join(' | '));
      // What landed: the brief, the look, the texts, three wired knobs, the fixes.
      const doc = await kit(page, k => k.doc.value);
      assert.match(doc.ui.brief, /^Night-drive bass/);
      assert.equal(doc.ui.look.tokens.accent, '#3ad1ff');
      assert.equal(doc.ui.elements.text1.text, 'NIGHT BASS');
      assert.equal(doc.ui.elements.text2.textStyle.color, 'muted');
      assert.equal(doc.nodes.knob2.panel.x, 136);
      for (const [knob, target] of [
        ['knob1', 'cut1.hz'],
        ['knob2', 'filter1.resonance'],
        ['knob3', 'aenv1.release'],
      ])
        assert.ok(
          Object.values<any>(doc.edges).some(
            e => e.from.node === knob && `${e.to.node}.${e.to.port}` === target,
          ),
          `${knob} → ${target}`,
        );
      // The model saw the problems, and a picture of the screen.
      const looks = fixture.looks.filter(c => /Looked at the plugin/.test(c.text));
      assert.equal(looks.length, 2);
      assert.match(looks[0]!.text, /overlap/);
      assert.match(looks[0]!.text, /text2 .*hard to read/);
      assert.match(looks[1]!.text, /found nothing to fix/);
      assert.deepEqual(looks[0]!.types, ['text', 'image']);
      assert.equal(looks[0]!.mime, 'image/png');
      assert.match(looks[0]!.prefix!, /^iVBORw0KGgo/);
      // The panel offers to show the plugin; it shows the new screen.
      await page.click('[data-testid=ai-show-plugin]');
      await page.waitForSelector('[data-testid=plugin-view] [data-element=text1]');
      assert.equal(await page.locator('[data-element=text1]').innerText(), 'NIGHT BASS');
      await page.waitForSelector('[data-widget=knob3] dk-knob');
      // One ⌘Z: the whole request goes.
      await page.locator('[data-testid=ai-input]').blur();
      await page.keyboard.press('Control+z');
      assert.equal(
        await kit(page, k =>
          JSON.stringify({
            ui: k.doc.value.ui,
            nodes: Object.keys(k.doc.value.nodes).sort(),
            panel: k.doc.value.panel,
          }),
        ),
        before,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(fixture.errors, []);
      await page.close();
    },
  );

  it(
    'screen edit requests use the LLM; one ⌘Z undoes each edit and the sound stays unchanged',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const ask = async (text: string) => {
        await page.keyboard.press('Control+k');
        await page.keyboard.type(text);
        await page.keyboard.press('Enter');
        await page.waitForFunction(t => {
          const o = (window as any).__kit.requests.history.value.at(-1);
          return o && o.text === t && !o.live && o.status !== 'working' && o.status !== 'thinking';
        }, text);
        return kit(page, k => {
          const o = k.requests.history.value.at(-1);
          return { status: o.status, route: o.route, label: o.label, screen: o.screen };
        });
      };
      const red = await ask('make the accent red');
      assert.deepEqual(red, {
        status: 'applied',
        route: 'llm',
        label: 'accent colour → red',
        screen: true,
      });
      assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.accent), '#ff4d4d');
      await page.click('[data-testid=ai-show-plugin]');
      await page.waitForSelector('[data-testid=plugin-view]');
      // Editing the plugin: "darker" darkens the screen, the sound stays.
      await page.keyboard.press('Control+KeyE');
      await page.waitForSelector('[data-testid=plugin-edit].active');
      const cutoff = await kit(page, k => k.doc.value.nodes.cut1.values.hz);
      const bg = await kit(page, k => k.doc.value.ui.look.tokens.bg);
      const dark = await ask('make it a little darker');
      assert.equal(dark.label, 'darker screen');
      assert.notEqual(await kit(page, k => k.doc.value.ui.look.tokens.bg), bg);
      assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), cutoff);
      await page.locator('[data-testid=ai-input]').blur();
      await page.keyboard.press('Control+z');
      assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.bg), bg);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'a large plugin with a photo behind it: kit_look still sends its picture, small enough for the bridge',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const s = (window as any).__kit.bridge.state.value;
          return s.connection === 'online' && s.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      const from = fixture.looks.length;
      await page.keyboard.press('Control+k');
      await page.keyboard.type('make a photo screen');
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        () => {
          const o = (window as any).__kit.requests.history.value.at(-1);
          return o && o.text === 'make a photo screen' && !o.live && o.status !== 'thinking';
        },
        null,
        { timeout: 90000 },
      );
      const look = fixture.looks.slice(from).at(-1);
      assert.ok(look, 'kit_look was called');
      assert.match(look.text, /^Looked at the plugin \(1200×1200\)\. The picture is attached\./);
      assert.doesNotMatch(look.text, /too large/);
      assert.deepEqual(look.types, ['text', 'image'], look.text);
      assert.equal(look.mime, 'image/png');
      // At its full 1200 px the PNG of this photo is too large for the bridge (2,000,000 characters).
      const full = await kit(page, async k => (await k.look({ picture: true })).png.length);
      assert.ok(Math.ceil(full / 3) * 4 > 2_000_000, `${full} bytes`);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
