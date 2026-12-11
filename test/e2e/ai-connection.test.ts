import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openKit, startHarness, outputPeak, waitCompiled } from './harness.ts';
import { RuntimeHost } from '../../bridge/pi/host.ts';
import { ConversationEngine } from '../../bridge/pi/engine.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { musicProvider } from '../fakes/music-provider.ts';

test('send a request in the editor and read the reply from its local model fixture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-editor-ai-'));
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
    engine: () =>
      new ConversationEngine(dir, () =>
        musicProvider(() => [{ type: 'text', text: 'Try lowering the cutoff.' }]),
      ),
    secret: async () => undefined,
    enable: async () => null,
    usage: async () => {},
    save: () => {},
  });
  const h = await startHarness({ runtime: host, localBrowser: true });
  try {
    const { page } = await openKit(h);
    if (!(await page.getByTestId('ai-input').isVisible()))
      await page.getByTestId('ai-open').click();
    await page.getByTestId('ai-input').fill('How can I soften the tone?');
    await page.getByTestId('ai-input').press('Enter');
    await page.getByText('Try lowering the cutoff.', { exact: true }).waitFor();
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('a host without AI explains the toolbar entry and keeps the manual editor available', async () => {
  const h = await startHarness({ bridge: false, localBrowser: true });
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
  } finally {
    await h.close();
  }
});
test('connect and select all four ways from desktop Settings and send a request on each', async () => {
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
        podConfigured: false,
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
      if (id !== 'plan') await row.getByRole('button', { name: 'Use', exact: true }).click();
      await row.getByText('In use', { exact: false }).waitFor();
      if (id === 'plan') {
        const model = page.getByTestId('desktop-model');
        const save = page.getByTestId('desktop-settings-save');
        await model.selectOption('studio-small');
        await save.click();
        await page.getByText('Saved. Your next AI request will use these settings.').waitFor();
        await page.getByRole('button', { name: 'Close settings' }).click();
        await page.getByTestId('desktop-settings-open').click();
        await page.waitForFunction(
          () =>
            document.querySelector<HTMLSelectElement>('[data-testid=desktop-model]')?.value ===
            'studio-small',
        );
        await model.selectOption('');
        await save.click();
        await page.getByText('Saved. Your next AI request will use these settings.').waitFor();
        await page.waitForFunction(
          () =>
            document.querySelector<HTMLSelectElement>('[data-testid=desktop-model]')?.value ===
            'studio',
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
      finishMusic!();
      finishMusic = undefined;
      await page.getByTestId('ai-stop').waitFor({ state: 'detached' });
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
