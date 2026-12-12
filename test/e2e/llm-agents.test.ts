// Parallel musical tasks claim separate sections of the instrument. Their edits
// are attributed in the editor and share the original request's undo step.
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

describe("an LLM request with the runtime's sub-agents", () => {
  it(
    'two sub-agents build sound and screen at once, each in its scope; lanes and outlines show who works where; one ⌘Z undoes all',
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
          edges: Object.keys(k.doc.value.edges).length,
        }),
      );
      await page.keyboard.press('Control+k');
      await page.keyboard.type('acid team please');
      await page.keyboard.press('Shift+Enter');
      // Both lanes, working at the same time, named as the sub-agents named themselves.
      const lane = (name: string) =>
        page.locator('[data-testid=ai-lanes] .lane', {
          has: page.locator('.lane-name', { hasText: name }),
        });
      await lane('Sound').locator('xpath=self::*[@data-status="working"]').waitFor({
        timeout: 30000,
      });
      await lane('Screen').waitFor({ timeout: 30000 });
      // Each lane shows the scope its sub-agent claims (a moment after the lane starts working).
      await lane('Sound').locator('.lane-scope', { hasText: /sound/ }).waitFor({ timeout: 30000 });
      await lane('Screen')
        .locator('.lane-scope', { hasText: /screen/ })
        .waitFor({ timeout: 30000 });
      // What a sub-agent just changed is outlined with its name.
      await page.waitForSelector('[data-touched-by=Sound]', { timeout: 30000 });
      // Its colour and the name drawn on it come from the theme's tokens.
      const tag = await page.evaluate(() => {
        const el = document.querySelector('.mod[data-touched-by=Sound] .touch-tag');
        if (!el) return null;
        const probe = document.createElement('span');
        document.body.append(probe);
        const resolve = (value: string) => {
          probe.style.color = value;
          return getComputedStyle(probe).color;
        };
        const lanes = [1, 2, 3, 4].map(n => resolve(`var(--lane-${n})`));
        const ink = resolve('var(--text-on-lane)');
        probe.remove();
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, color: style.color, lanes, ink };
      });
      assert.ok(tag, 'the name is drawn on what Sound just changed');
      assert.ok(tag.lanes.includes(tag.background), JSON.stringify(tag));
      assert.equal(tag.color, tag.ink);
      await page.waitForFunction(
        () => {
          const o = (window as any).__kit.requests.history.value.at(-1);
          return o && o.text === 'acid team please' && !o.live && o.status !== 'thinking';
        },
        null,
        { timeout: 120000 },
      );
      const line = await kit(page, k => {
        const o = k.requests.history.value.at(-1);
        return {
          status: o.status,
          label: o.label,
          steps: o.steps,
          agents: o.agents,
          tokens: o.tokens,
        };
      });
      assert.equal(line.status, 'applied', JSON.stringify(line));
      assert.equal(line.label, 'Built an acid bass and a neon screen');
      assert.equal(line.steps.filter((s: string) => s.startsWith('listened (')).length, 1);
      assert.equal(
        line.steps.filter((s: string) => s.startsWith('looked at the screen')).length,
        1,
      );
      assert.deepEqual(
        line.agents.map((a: any) => [a.name, a.status]),
        [
          ['Sound', 'done'],
          ['Screen', 'done'],
        ],
      );
      assert.equal(line.tokens, fixture.calls() * 16);
      for (const lane of line.agents) {
        assert.equal(lane.message, 'Finished my section.');
        assert.equal(lane.tokens, 3 * 16); // Claim, edit and completion.
      }
      assert.ok(
        line.steps.includes('started sound') && line.steps.includes('started screen'),
        line.steps.join(' | '),
      );
      // Each task changes its own section of the instrument.
      const doc = await kit(page, k => k.doc.value);
      assert.equal(doc.nodes.filter1.values.resonance, 3);
      assert.ok(doc.nodes.lfo2);
      assert.equal(doc.ui.look.tokens.accent, '#39ff14');
      assert.ok(Object.values<any>(doc.ui.elements).some(e => e.text === 'ACID'));
      assert.equal(new Set(line.agents.map((a: { id: string }) => a.id)).size, 2);
      assert.equal(fixture.requests.filter(text => text.endsWith('acid team please')).length, 1);
      // One ⌘Z: the request's and both sub-agents' edits go together.
      await page.locator('[data-testid=ai-input]').blur();
      await page.keyboard.press('Control+z');
      assert.equal(
        await kit(page, k =>
          JSON.stringify({
            ui: k.doc.value.ui,
            nodes: Object.keys(k.doc.value.nodes).sort(),
            edges: Object.keys(k.doc.value.edges).length,
          }),
        ),
        before,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(fixture.errors, []);
      await page.close();
    },
  );
});
