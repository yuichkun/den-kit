// Keyboard navigation and AI requests from the start screen.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationEngine } from '../../bridge/pi/engine.ts';
import { RuntimeHost } from '../../bridge/pi/host.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { musicProvider } from '../fakes/music-provider.ts';
import { openKit, startHarness } from './harness.ts';

it('keeps the twelve-node Bass and the draft while choosing an account or failing to start a request', async t => {
  const settings = { model: 'studio', effort: '', speed: '' };
  const host = new RuntimeHost({
    initial: {
      using: 'plan',
      enabled: {
        plan: {
          catalog: [{ id: 'studio', name: 'Studio', images: true, contextWindow: 32000 }],
          settings,
        },
      },
    },
    enable: async (_id, signal) =>
      new Promise<null>(resolve => {
        signal.addEventListener('abort', () => resolve(null));
      }),
    engine: () => {
      throw Error('No request should reach the model.');
    },
    secret: async () => {
      throw Error('Fixture unavailable.');
    },
    save: () => {},
    usage: async () => {},
  });
  const h = await startHarness({ runtime: host, access: host.access, localBrowser: true });
  t.after(() => h.close());
  const { page, errors } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, {
      version: '0.2.1',
      update: { state: 'off' },
    }),
  });
  await page.evaluate(() => (window as any).__kit.loadStarter('bass'));
  const snapshot = () => page.evaluate(() => (window as any).__kit.doc.value);
  const bass = await snapshot();
  assert.equal(Object.keys(bass.nodes).length, 12);
  await page.getByTestId('desktop-settings-open').click();
  await page.getByRole('button', { name: 'Choose account' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
  assert.ok(await page.getByTestId('desktop-model').isDisabled());
  assert.ok(await page.getByTestId('desktop-settings-save').isDisabled());
  assert.equal((await host.access.info()).aiBusy, true);
  await assert.rejects(host.settings.save(settings), /cancel/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Alt+KeyN');
  const input = page.getByTestId('start-describe');
  const reason = page.locator('#start-request-reason');
  await input.fill('new electric piano');
  await reason.waitFor();
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'new electric piano');
  assert.deepEqual(await snapshot(), bass);
  await host.access.cancel('plan');
  await reason.waitFor({ state: 'detached' });
  await input.press('Enter');
  await page.waitForFunction(() => {
    const k = (window as any).__kit;
    return !k.llm.running && document.getElementById('start-request-reason')?.textContent?.trim();
  });
  assert.deepEqual(await snapshot(), bass);
  assert.equal(await input.inputValue(), 'new electric piano');
  assert.deepEqual(errors, []);
});

it(
  'can cancel a new work during the first response and retry on a fresh patch',
  { timeout: 120_000 },
  async t => {
    const directory = await mkdtemp(join(tmpdir(), 'kit-start-retry-'));
    let reached!: () => void;
    const waiting = new Promise<void>(resolve => {
      reached = resolve;
    });
    let first = true;
    let inspected = '';
    const host = new RuntimeHost({
      initial: {
        using: 'ollama',
        enabled: {
          ollama: {
            catalog: [{ id: 'studio', name: 'Studio', images: true, contextWindow: 32000 }],
            settings: { model: 'studio', effort: '', speed: '' },
          },
        },
      },
      engine: () =>
        new ConversationEngine(directory, () =>
          musicProvider(async (_model, context, options) => {
            if (first) {
              first = false;
              reached();
              await new Promise<void>(resolve =>
                options!.signal!.addEventListener('abort', () => resolve()),
              );
              throw Error('Cancelled.');
            }
            const last = context.messages.at(-1);
            if (last?.role === 'user')
              return [{ type: 'toolCall', name: 'kit_get_patch', arguments: {}, id: 'first-read' }];
            if (last?.role === 'toolResult' && !last.isError)
              inspected = JSON.stringify(last.content);
            return [{ type: 'text', text: 'Ready.' }];
          }),
        ),
      secret: async () => undefined,
      enable: async () => null,
      save: () => {},
      usage: async () => {},
    });
    const h = await startHarness({ runtime: host, localBrowser: true });
    t.after(async () => {
      await h.close();
      await rm(directory, { recursive: true, force: true });
    });
    const { page, errors } = await openKit(h);
    await page.waitForFunction(() => (window as any).__kit.llm.ready);
    const snapshot = () => page.evaluate(() => (window as any).__kit.doc.value);
    const bass = await snapshot();
    assert.equal(Object.keys(bass.nodes).length, 12);
    await page.keyboard.press('Control+Alt+KeyN');
    const input = page.getByTestId('start-describe');
    const request = 'soft electric piano';
    await input.fill(request);
    await input.press('Enter');
    await waiting;
    assert.match(await page.locator('#start-request-reason').innerText(), /Esc to cancel/);
    assert.equal(await input.isEditable(), false);
    assert.deepEqual(await snapshot(), bass);
    await input.press('Escape');
    await page.waitForFunction(() => !(window as any).__kit.llm.running);
    assert.deepEqual(await snapshot(), bass);
    assert.equal(await input.inputValue(), request);
    assert.equal(await input.isEditable(), true);
    assert.deepEqual(await readdir(directory), []);
    await input.press('Enter');
    await page.getByTestId('start-screen').waitFor({ state: 'detached' });
    await page.waitForFunction(() => !(window as any).__kit.llm.running);
    assert.equal((await snapshot()).name, request);
    assert.match(inspected, /soft electric piano/);
    assert.doesNotMatch(inspected, /cut1|aenv1/);
    assert.deepEqual(await readdir(directory), [
      await page.evaluate(() => (window as any).__kit.conversation.value),
    ]);
    assert.deepEqual(errors, []);
  },
);

it('starts on the works and skips the request field when the session has no AI', async t => {
  const h = await startHarness({ bridge: false, localBrowser: true });
  t.after(() => h.close());
  const { page, errors } = await openKit(h);
  await page.keyboard.press('Control+Alt+KeyN');
  await page.getByTestId('start-screen').waitFor();
  assert.equal(await page.getByTestId('start-describe').count(), 0);
  assert.ok(await page.locator('.work.current').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.locator('.sounds.current').isVisible());
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  assert.ok(await page.locator('.work.current').evaluate(el => el === document.activeElement));
  const name = await page.locator('.work.current .title').innerText();
  await page.keyboard.press('Enter');
  await page.getByTestId('start-screen').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => (window as any).__kit.doc.value.name), name);
  assert.deepEqual(errors, []);
});

it('keeps a description while the local connection is being set up and sends it once when ready', async t => {
  const fixture = await instrumentSession();
  await fixture.host.access.remove('ollama');
  const h = await startHarness({ runtime: fixture.host, localBrowser: true });
  t.after(async () => {
    await h.close();
    await fixture.close();
  });
  const { page, errors } = await openKit(h, { startScreen: true, start: false });
  await page.waitForFunction(
    () => (window as any).__kit.bridge.state.value.runtime?.state === 'setup',
  );
  const input = page.getByTestId('start-describe');
  const reason = page.locator('#start-request-reason');
  const snapshot = () => page.evaluate(() => (window as any).__kit.doc.value);
  const before = await snapshot();
  const request = 'a soft electric piano';
  await input.fill(request);
  await input.press('Enter');
  assert.ok(await page.getByTestId('start-screen').isVisible());
  assert.equal(await input.inputValue(), request);
  assert.deepEqual(await snapshot(), before);
  assert.equal(
    await reason.innerText(),
    await page.evaluate(() => (window as any).__kit.llm.reason()),
  );
  await page.locator('[data-card=part]').click();
  assert.equal(await input.inputValue(), request);
  assert.equal(fixture.requests.length, 0);
  await fixture.host.access.turnOn('ollama');
  await reason.waitFor({ state: 'detached' });
  await input.press('Enter');
  await page.getByTestId('start-screen').waitFor({ state: 'detached' });
  await page.waitForFunction(
    () => (window as any).__kit.requests.history.value.at(-1)?.live === false,
  );
  assert.equal((await snapshot()).name, request);
  assert.equal(fixture.requests.length, 1);
  assert.ok(fixture.requests[0]!.endsWith(request));
  assert.deepEqual(errors, []);
});
