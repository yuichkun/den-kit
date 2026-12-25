import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openKit, startHarness, outputPeak, waitCompiled } from './harness.ts';
import { RuntimeHost } from '../../bridge/pi/host.ts';
import { ConversationEngine } from '../../bridge/pi/engine.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { fixtureModel, musicProvider } from '../fakes/music-provider.ts';
import type { Page } from 'playwright';

/** A choice in one of Settings' radio groups (model, thinking), by its value. */
const option = (page: Page, group: string, value: string) =>
  page.getByTestId(group).locator(`[data-value="${value}"]`);
/** The value chosen in a Settings radio group. */
const chosen = (page: Page, group: string) =>
  page.getByTestId(group).locator('[aria-checked=true]').getAttribute('data-value');

test('development Settings saves model, effort and speed as they are chosen and the next request uses the selected model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-editor-ai-'));
  const selected = { ...fixtureModel, id: 'gpt-6.2-astra', reasoning: true };
  const seen: string[] = [];
  const host = new RuntimeHost({
    initial: {
      using: 'openai',
      enabled: {
        openai: {
          catalog: [
            { id: 'studio', name: 'Studio', contextWindow: 32000, images: false },
            { id: selected.id, name: 'Astra', contextWindow: 32000, images: false },
          ],
          settings: { model: 'studio', effort: '', speed: '' },
        },
      },
    },
    engine: () =>
      new ConversationEngine(dir, () =>
        musicProvider(model => {
          seen.push(model.id);
          return [{ type: 'text', text: 'Try lowering the cutoff.' }];
        }, selected),
      ),
    secret: async () => undefined,
    enable: async () => null,
    usage: async () => {},
    save: () => {},
  });
  const h = await startHarness({ runtime: host, localBrowser: true });
  try {
    const { page } = await openKit(h);
    await page.getByTestId('desktop-settings-open').click();
    await option(page, 'desktop-model', selected.id).click();
    assert.equal(await page.getByRole('heading', { name: 'Connected' }).count(), 0);
    await option(page, 'desktop-effort', 'medium').click();
    await page.getByTestId('desktop-speed').check();
    await page.getByText('Saved', { exact: true }).waitFor();
    await page.waitForFunction(
      () => !document.querySelector('[data-testid=desktop-speed]:disabled'),
    );
    assert.deepEqual((await host.settings.info())?.settings, {
      model: selected.id,
      effort: 'medium',
      speed: 'fast',
    });
    await page.getByRole('button', { name: 'Close settings' }).click();
    if (!(await page.getByTestId('ai-input').isVisible()))
      await page.getByTestId('ai-open').click();
    await page.getByTestId('ai-input').fill('How can I soften the tone?');
    await page.getByTestId('ai-input').press('Enter');
    await page.getByText('Try lowering the cutoff.', { exact: true }).waitFor();
    assert.deepEqual(seen, [selected.id]);
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('a host without AI explains the toolbar entry and keeps the manual editor available', async () => {
  const env = { KIT_APP_PAGE: 'https://site.test/#download' };
  const h = await startHarness({ bridge: false, localBrowser: true, env });
  try {
    const { page } = await openKit(h);
    await page.getByTestId('ai-open').click();
    const entrance = page.locator('#ai-entrance');
    await entrance.getByRole('link', { name: 'Get the app' }).waitFor();
    assert.equal(await page.getByTestId('ai-input').count(), 0);
    assert.equal(await page.getByTestId('ai-pen').count(), 0);
    assert.equal(await page.getByTestId('ai-screen').count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await entrance.isVisible(), false);
    await page.keyboard.press('p');
    assert.equal(await page.getByTestId('ink-bar').count(), 0);
    assert.equal(await page.locator('[data-ink]').count(), 0);
  } finally {
    await h.close();
  }
});
test('a stopped worker fails its request and Reconnect AI restores the next request in the same editor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-reconnect-'));
  let signalStart!: () => void;
  const started = new Promise<void>(resolve => {
    signalStart = resolve;
  });
  let first = true;
  let worker: ConversationEngine;
  const host = new RuntimeHost({
    initial: {
      using: 'ollama',
      enabled: {
        ollama: {
          catalog: [{ id: 'studio', name: 'Studio', contextWindow: 32000, images: false }],
          settings: { model: 'studio', effort: '', speed: '' },
        },
      },
    },
    engine: () => {
      worker = new ConversationEngine(dir, () =>
        musicProvider(async (_model, _context, options) => {
          if (first) {
            first = false;
            signalStart();
            await new Promise<void>(resolve =>
              options!.signal!.addEventListener('abort', () => resolve(), { once: true }),
            );
          }
          return [{ type: 'text', text: 'The filter is ready.' }];
        }),
      );
      return worker;
    },
    secret: async () => undefined,
    enable: async () => null,
    usage: async () => {},
    save: () => {},
  });
  const h = await startHarness({ runtime: host, localBrowser: true });
  try {
    const { page } = await openKit(h);
    const input = page.getByTestId('ai-input');
    if (!(await input.isVisible())) await page.getByTestId('ai-open').click();
    await input.fill('Check the filter.');
    await input.press('Enter');
    await started;
    host.crashed();
    await worker!.close();
    await page.waitForFunction(() =>
      (
        window as unknown as { __kit: import('../../src/editor/session.ts').KitSession }
      ).__kit.requests?.history.value.some(
        line => line.text === 'Check the filter.' && line.status === 'failed',
      ),
    );
    await page.getByRole('button', { name: 'Reconnect AI', exact: false }).click();
    await page.waitForFunction(() =>
      document
        .querySelector('[data-testid=ai-status] .chip')
        ?.getAttribute('title')
        ?.includes('Studio'),
    );
    await input.fill('Describe the filter.');
    await input.press('Enter');
    await page.getByText('The filter is ready.', { exact: true }).waitFor();
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('choosing an account keeps its supported preferences and a saved connection can still be used or removed after an error', async () => {
  const studio = { id: 'studio', name: 'Studio', contextWindow: 32000, images: false };
  const alternate = { ...studio, id: 'gpt-6.2-astra', name: 'Astra' };
  const standard = { model: studio.id, effort: '', speed: '' };
  const preferred = { model: alternate.id, effort: 'medium', speed: '' };
  let result: 'both' | 'studio' | 'unavailable' = 'both';
  const host = new RuntimeHost({
    initial: {
      using: 'plan',
      enabled: {
        plan: { catalog: [studio, alternate], settings: preferred },
        ollama: { catalog: [studio], settings: standard },
      },
    },
    enable: async () => {
      if (result === 'unavailable') throw Error('Fixture is unavailable.');
      return {
        catalog: result === 'studio' ? [studio] : [studio, alternate],
        accountLabel: result,
      };
    },
    engine: () => {
      throw Error('This fixture only manages connections.');
    },
    secret: async () => undefined,
    save: () => {},
    usage: async () => {},
  });
  const h = await startHarness({ runtime: host, access: host.access, localBrowser: true });
  try {
    const { page } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, {
        version: '0.2.1',
        update: { state: 'off' },
      }),
    });
    await page.getByTestId('desktop-settings-open').click();
    const plan = page.getByRole('region', { name: 'ChatGPT plan', exact: true });
    const choose = plan.getByRole('button', { name: 'Choose account' });
    await choose.click();
    await page.getByText('Using ChatGPT plan · both', { exact: true }).waitFor();
    assert.deepEqual((await host.settings.info())?.settings, preferred);
    assert.equal(await chosen(page, 'desktop-model'), alternate.id);
    assert.equal(await chosen(page, 'desktop-effort'), preferred.effort);
    result = 'studio';
    await choose.click();
    await page.getByText('Using ChatGPT plan · studio', { exact: true }).waitFor();
    assert.deepEqual((await host.settings.info())?.settings, standard);
    assert.equal(await chosen(page, 'desktop-model'), studio.id);
    result = 'unavailable';
    await choose.click();
    await plan.getByRole('alert').waitFor();
    await page.getByRole('region', { name: 'Ollama' }).getByRole('radio').click();
    await page
      .getByRole('region', { name: 'Ollama' })
      .getByText('In use', { exact: false })
      .waitFor();
    await plan.getByRole('radio').click();
    await plan.getByText('In use', { exact: false }).waitFor();
    await plan.getByRole('button', { name: 'Remove' }).click();
    await plan.getByRole('group').getByRole('button', { name: 'Remove' }).click();
    await plan.getByRole('button', { name: 'Continue with ChatGPT' }).waitFor();
    assert.equal((await host.access.info()).using, null);
    await page.getByRole('region', { name: 'Ollama' }).getByRole('radio').click();
    await page
      .getByRole('region', { name: 'Ollama' })
      .getByText('In use', { exact: false })
      .waitFor();
    assert.equal((await host.access.info()).using, 'ollama');
  } finally {
    await h.close();
  }
});

test('connect all four ways from desktop Settings, each becoming the one in use, and send a request on each', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-desktop-ai-'));
  const names = {
    plan: 'ChatGPT plan',
    openai: 'OpenAI API key',
    anthropic: 'Anthropic API key',
    ollama: 'Ollama',
  };
  let finishMusic: (() => void) | undefined;
  const host = new RuntimeHost({
    initial: { using: null, enabled: {} },
    enable: async id => ({
      catalog: [
        { id: 'studio', name: 'Studio ' + id, images: false, contextWindow: 32000 },
        { id: 'studio-small', name: 'Studio Small', images: false, contextWindow: 16000 },
        ...(id === 'openai'
          ? [{ id: 'gpt-6.2-astra', name: 'Astra', images: false, contextWindow: 32000 }]
          : []),
      ],
      sealed: 'opaque fixture',
    }),
    engine: () =>
      new ConversationEngine(dir, connection => {
        let first = true;
        return musicProvider(async () => {
          if (first) {
            first = false;
            return [
              {
                type: 'toolCall',
                id: 'tone-' + connection.route,
                name: 'kit_apply_ops',
                arguments: {
                  ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }],
                },
              },
            ];
          }
          await new Promise<void>(resolve => {
            finishMusic = resolve;
          });
          return [{ type: 'text', text: 'Reply from ' + connection.route }];
        });
      }),
    secret: async () => undefined,
    usage: async () => {},
    save: () => {},
  });
  const h = await startHarness({ runtime: host, access: host.access, localBrowser: true });
  try {
    const { page } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, {
        version: '0.2.1',
        update: { state: 'off' },
      }),
    });
    for (const [id, name] of Object.entries(names)) {
      await page.getByTestId('desktop-settings-open').click();
      const row = page.getByRole('region', { name, exact: true });
      await row
        .getByRole('button', {
          name: id === 'plan' ? 'Continue with ChatGPT' : 'Turn on',
          exact: true,
        })
        .click();
      await row.getByRole('button', { name: 'Remove', exact: true }).waitFor();
      await row.getByText('In use', { exact: false }).waitFor();
      if (id === 'plan' || id === 'openai') {
        const alternate = id === 'plan' ? 'studio-small' : 'gpt-6.2-astra';
        await option(page, 'desktop-model', alternate).click();
        const speed = page.getByTestId('desktop-speed');
        if (id === 'openai') {
          await speed.check();
          await page.getByText('Lower latency at a higher API rate.', { exact: false }).waitFor();
        }
        await page.getByText('Saved', { exact: true }).waitFor();
        await page.waitForFunction(
          () => !document.querySelector('[data-testid=desktop-model] :disabled'),
        );
        await page.getByRole('button', { name: 'Close settings' }).click();
        await page.getByTestId('desktop-settings-open').click();
        await page.waitForFunction(
          selected =>
            document
              .querySelector('[data-testid=desktop-model] [aria-checked=true]')
              ?.getAttribute('data-value') === selected,
          alternate,
        );
        if (id === 'openai') assert.equal(await speed.isChecked(), true);
        await option(page, 'desktop-model', 'studio').click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-testid=desktop-model] [aria-checked=true]')
              ?.getAttribute('data-value') === 'studio',
        );
        await page.waitForFunction(
          () => !document.querySelector('[data-testid=desktop-model] :disabled'),
        );
      }
      await page.getByRole('button', { name: 'Close settings' }).click();
      if (!(await page.getByTestId('ai-input').isVisible()))
        await page.getByTestId('ai-open').click();
      const resonance = () =>
        page.evaluate(
          () =>
            (window as unknown as { __kit: import('../../src/editor/session.ts').KitSession }).__kit
              .doc.value.nodes.filter1!.values.resonance,
        );
      const before = await resonance();
      await page.getByTestId('ai-input').fill('Set filter resonance to 2 using ' + name);
      await page.getByTestId('ai-input').press('Enter');
      await page.waitForFunction(
        () =>
          (window as unknown as { __kit: import('../../src/editor/session.ts').KitSession }).__kit
            .doc.value.nodes.filter1!.values.resonance === 2,
      );
      assert.equal((await waitCompiled(page)).status, 'ok');
      const key = page.getByTestId('keyboard').locator('[data-note="60"]');
      const box = await key.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.8);
      await page.mouse.down();
      try {
        const peak = await outputPeak(page, 600);
        assert.ok(
          peak > 0.001,
          'The instrument plays during the request (output peak ' + peak + ').',
        );
      } finally {
        await page.mouse.up();
      }
      const patchName = page.getByRole('textbox', { name: 'Patch name' });
      const originalName = await patchName.inputValue();
      const manualName = originalName + ' rehearsal';
      await patchName.fill(manualName);
      await patchName.blur();
      assert.equal(await resonance(), 2);
      if (id === 'openai') {
        // The native shell has staged an update while this musical request is running.
        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              __desktopTest: { info: import('../../desktop/page/api.ts').DesktopInfo };
            }
          ).__desktopTest;
          fixture.info.update = { state: 'ready', version: '0.2.2' };
          window.dispatchEvent(new Event('den-kit:update'));
        });
        // The native update can arrive before the bridge reports AI activity.
        const read = host.access.info;
        let release!: () => void;
        const delayed = new Promise<void>(resolve => {
          release = resolve;
        });
        host.access.info = async () => {
          await delayed;
          return read();
        };
        try {
          await page.getByTestId('desktop-update-ready').click();
          await page.getByTestId('desktop-update-install').waitFor();
          assert.equal(await page.getByTestId('desktop-update-install').isDisabled(), true);
        } finally {
          host.access.info = read;
          release();
        }
        assert.equal(await page.getByTestId('desktop-update-install').isDisabled(), true);
        // A model chosen during the request applies from the next one, so it stays open.
        await page.getByTestId('settings-ai').click();
        await page.getByText('AI is working on a request.', { exact: false }).waitFor();
        assert.equal(await option(page, 'desktop-model', 'studio').isDisabled(), false);
      }
      finishMusic!();
      finishMusic = undefined;
      await page.getByTestId('ai-stop').waitFor({ state: 'detached' });
      if (id === 'openai') {
        await page.getByTestId('settings-updates').click();
        await page.waitForFunction(
          () =>
            !document.querySelector<HTMLButtonElement>('[data-testid=desktop-update-install]')
              ?.disabled,
        );
        await page.getByRole('button', { name: 'Close settings' }).click();
      }
      assert.equal(await patchName.inputValue(), manualName);
      const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
      await page.keyboard.press(undo);
      await page.waitForFunction(
        previous =>
          document.querySelector<HTMLInputElement>('[data-testid=patch-name]')?.value === previous,
        originalName,
      );
      assert.equal(await resonance(), 2);
      await page.keyboard.press(undo);
      await page.waitForFunction(
        previous =>
          (window as unknown as { __kit: import('../../src/editor/session.ts').KitSession }).__kit
            .doc.value.nodes.filter1!.values.resonance === previous,
        before,
      );
    }
  } finally {
    finishMusic?.();
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});
