// Exercise the desktop renderer with a native API stand-in and the real Vue UI.
// No Electron instance, external account, or BrowserPod service is used here.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DesktopInfo } from '../../desktop/page/api.ts';
import { UUID, recordProblem, type UsageRecord } from '../../src/host/usage-batch.ts';
import { openKit, startAudio, startHarness, waitCompiled, type Harness } from './harness.ts';

const info = (overrides: Partial<DesktopInfo> = {}): DesktopInfo => ({
  version: '0.1.0',
  settings: { model: '', effort: '' },
  models: [
    {
      id: 'gpt-6.1-sol',
      name: 'GPT-6.1-Codex',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
    },
    { id: 'gpt-6-luna', name: 'GPT-6-Luna', isDefault: false, efforts: ['low', 'medium'] },
  ],
  codex: { state: 'login', detail: 'Codex is not signed in.', fix: 'Run vp run codex:login.' },
  podConfigured: true,
  login: 'idle',
  aiBusy: false,
  chatGPTSignedIn: false,
  update: { state: 'off' },
  ...overrides,
});

/** The data a build may send (desktop/analytics.ts), or null for a build that sends none. */
type AnalyticsConfig = { kinds: string[]; contact: string } | null;
/** A usage record as the page handed it over. */
type Handed = { run: string; record: UsageRecord; open: boolean };
/** The IDs the stand-in gives an install, one for each time usage data is allowed. */
const INSTALL_IDS = [
  '3f2c8f8e-5b7a-4c1e-9d2a-6b0e4f1a7c55',
  '9d4e1b7a-2c3f-4a5b-8c6d-7e8f9a0b1c2d',
];

function nativeAPI(token: string, initial: DesktopInfo, analytics: AnalyticsConfig = null): string {
  return `(() => {
    const fixture = window.__desktopTest = { info: ${JSON.stringify(initial)}, saved: [], calls: [], captures: [], holdCapture: false, finishCapture: null, captureResult: null, choice: {}, installId: null, installIds: ${JSON.stringify(INSTALL_IDS)}, chosen: [], records: [] };
    window.denKitShell = {
      runtime: { token: ${JSON.stringify(token)}, apiKey: null, analytics: ${JSON.stringify(analytics)} },
      // The main process's answers, install ID and usage records (desktop/analytics.ts), kept in the page here.
      analytics: async r => {
        switch (r.op) {
          case 'choice': return { ...fixture.choice };
          case 'choose':
            fixture.chosen.push(structuredClone(r.choice));
            Object.assign(fixture.choice, r.choice);
            if (r.choice.usage === false) fixture.installId = null;
            if (r.choice.usage && !fixture.installId) fixture.installId = fixture.installIds.shift();
            return;
          case 'installId': return fixture.installId;
          case 'record': fixture.records.push(structuredClone({ run: r.run, record: r.record, open: r.open })); return;
          case 'dropped': return 0;
        }
      },
      info: async () => structuredClone(fixture.info),
      saveSettings: async settings => {
        fixture.saved.push(structuredClone(settings));
        fixture.info.settings = structuredClone(settings);
        return structuredClone(fixture.info);
      },
      signIn: async () => { fixture.calls.push('signIn'); fixture.info.login = 'waiting'; },
      cancelSignIn: async () => { fixture.calls.push('cancelSignIn'); fixture.info.login = 'idle'; },
      signOut: async () => { fixture.calls.push('signOut'); fixture.info.codex = { state: 'login' }; fixture.info.chatGPTSignedIn = false; },
      reconnectAI: async () => {
        fixture.calls.push('reconnectAI');
        fixture.info.codex = { state: 'ok', model: 'GPT-6.1-Sol' };
        return structuredClone(fixture.info);
      },
      openUsage: async () => { fixture.calls.push('openUsage'); },
      checkForUpdates: async () => {
        fixture.calls.push('checkForUpdates');
        fixture.info.update = { state: 'current' };
        return structuredClone(fixture.info);
      },
      installUpdate: async () => { fixture.calls.push('installUpdate'); },
      // The app's storage, its works' sandbox origins and files from URLs, kept in the page here.
      storage: (() => {
        const records = new Map(), contents = new Map();
        return async r => {
          switch (r.op) {
            case 'read': return records.get(r.key) ?? null;
            case 'write': records.set(r.key, r.value); return;
            case 'remove': records.delete(r.key); return;
            case 'keys': return [...records.keys()].filter(k => k.startsWith(r.prefix));
            case 'readContent': return contents.get(r.hash) ?? null;
            case 'writeContent': contents.set(r.hash, r.bytes); return;
          }
        };
      })(),
      sandbox: async r => { (fixture.sandbox ??= []).push(r.op); },
      onSandboxRefused: () => () => {},
      fetch: async () => { throw new Error('No network in this test.'); },
      capturePage: async rect => {
        fixture.captures.push(structuredClone(rect));
        const canvas = document.createElement('canvas');
        canvas.width = rect.width; canvas.height = rect.height;
        const context = canvas.getContext('2d');
        context.fillStyle = '#202830'; context.fillRect(0, 0, canvas.width, canvas.height);
        const image = canvas.toDataURL('image/png');
        if (fixture.holdCapture) return new Promise(resolve => { fixture.finishCapture = () => resolve(image); });
        return image;
      },
    };
  })();`;
}

describe('desktop interface', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ codex: { signedIn: false } });
  });
  after(async () => {
    await h?.close();
  });

  it('asks what data it may send before anything else, and sends nothing the person did not choose', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      start: false,
      initScript: nativeAPI(h.bridge!.token, info(), {
        kinds: ['usage'],
        contact: 'privacy@example.com',
      }),
    });
    const test = () => page.evaluate(() => (window as any).__desktopTest);
    try {
      const consent = page.locator('[data-testid=data-consent]');
      await consent.waitFor();
      assert.equal(await page.locator('[data-testid=start-overlay]').count(), 0);
      assert.equal(
        await consent.innerText(),
        [
          'Help improve den-kit',
          'Choose what den-kit may send to Escentier.',
          'Usage data — What you do in den-kit and when, such as starting a work, adding a module or asking the AI, and how long it takes, with random IDs for this install, each launch and each work. Never your works, code, sounds, images, AI conversations, files or sign-in details.',
          'You can change this, see your ID, and ask us to delete your data anytime in Settings.',
          'Continue',
        ].join('\n\n'),
      );
      assert.equal(await page.locator('[data-testid=data-consent-usage]').isChecked(), false);
      // Settings from the app menu and the editor's keys wait until the person answers.
      await page.evaluate(() => window.dispatchEvent(new Event('den-kit:show-settings')));
      await page.keyboard.press('Meta+J');
      assert.equal(await page.locator('[data-testid=desktop-settings]').count(), 0);
      assert.equal(await page.locator('[data-testid=ai-dock]').isVisible(), true);

      await page.click('[data-testid=data-consent-continue]');
      await consent.waitFor({ state: 'detached' });
      assert.deepEqual((await test()).chosen, [{ usage: false }]);
      await startAudio(page);
      await page.evaluate(() => (window as any).__kit.commit([{ op: 'setName', name: 'Mine' }]));
      assert.deepEqual((await test()).records, []);

      // Settings changes the answer, shows the install's ID and where to ask about the data.
      await page.click('[data-testid=desktop-settings-open]');
      const usage = page.locator('[data-testid=settings-data-usage]');
      await usage.waitFor();
      assert.equal(await usage.isChecked(), false);
      assert.equal(await page.locator('[data-testid=settings-install-id]').count(), 0);
      assert.doesNotMatch(
        await page.locator('[data-testid=desktop-settings]').innerText(),
        /Escentier/,
      );
      await usage.check();
      const installId = page.locator('[data-testid=settings-install-id]');
      await installId.waitFor();
      assert.equal(await installId.innerText(), INSTALL_IDS[0]);
      assert.match(
        await page.locator('[data-testid=settings-data]').innerText(),
        /To see or delete the usage data sent with this ID, email privacy@example\.com with the ID\./,
      );
      await page.context().grantPermissions(['clipboard-write']);
      await page.click('[data-testid=settings-copy-id]');
      const copied = page.locator('[data-testid=settings-data] [role=status]');
      await copied.waitFor();
      await page.getByRole('button', { name: 'Close settings' }).click();
      await page.evaluate(() => (window as any).__kit.commit([{ op: 'setName', name: 'Again' }]));
      await page.evaluate(() => (window as any).__kit.commit([{ op: 'setName', name: 'Once' }]));
      const edits = (records: Handed[]) => records.filter(r => r.record.name === 'edit');
      await page.waitForFunction(
        () =>
          (window as any).__desktopTest.records.filter((r: any) => r.record.name === 'edit')
            .length === 2,
      );
      // Recording begins with the yes: what happened before it is in no record.
      const first: Handed[] = (await test()).records;
      assert.deepEqual(
        [first[0]!.record.seq, first[0]!.record.name, first[0]!.open],
        [0, 'app.start', false],
      );
      assert.deepEqual(
        edits(first).map(r => r.record.props),
        Array(2).fill({ by: 'person', set_doc: 1 }),
      );
      // A record holds nothing the person typed.
      assert.doesNotMatch(JSON.stringify(first), /Mine|Again|Once/);

      // Turning usage data off lets go of the ID, and allowing it again shows a new one.
      await page.click('[data-testid=desktop-settings-open]');
      await usage.uncheck();
      await installId.waitFor({ state: 'detached' });
      await usage.check();
      await installId.waitFor();
      assert.equal(await installId.innerText(), INSTALL_IDS[1]);
      assert.equal(await copied.count(), 0);
      await usage.uncheck();
      await page.waitForFunction(() => (window as any).__desktopTest.chosen.length === 5);
      await page.getByRole('button', { name: 'Close settings' }).click();
      const before: Handed[] = (await test()).records;
      await page.evaluate(() =>
        (window as any).__kit.commit([{ op: 'setName', name: 'Not recorded' }]),
      );
      assert.deepEqual((await test()).chosen, [
        { usage: false },
        { usage: true },
        { usage: false },
        { usage: true },
        { usage: false },
      ]);
      assert.equal((await test()).records.length, before.length);
      // Each time usage data is allowed is a launch of its own to the records.
      const second = before.slice(first.length);
      assert.deepEqual([second[0]!.record.seq, second[0]!.record.name], [0, 'app.start']);
      assert.notEqual(second[0]!.run, first[0]!.run);
      assert.deepEqual([...new Set(before.map(r => r.run))], [first[0]!.run, second[0]!.run]);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('hands the host a record of what happens once the person allows usage data', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      start: false,
      startScreen: true,
      initScript: nativeAPI(h.bridge!.token, info(), {
        kinds: ['usage'],
        contact: 'privacy@example.com',
      }),
    });
    const records = () => page.evaluate(() => (window as any).__desktopTest.records as Handed[]);
    /** Waits for a record of this name; `ended`: for the one that says how long it took. */
    const handed = (name: string, ended = false) =>
      page.waitForFunction(
        ([name, ended]) =>
          (window as any).__desktopTest.records.some(
            (r: any) => r.record.name === name && (!ended || r.record.ms !== undefined),
          ),
        [name, ended] as const,
      );
    try {
      await page.locator('[data-testid=data-consent-usage]').check();
      await page.click('[data-testid=data-consent-continue]');
      await handed('app.start');
      // The start screen comes after the question, and starts a work from an example.
      const example = page.locator('[data-testid=start-screen] [data-work]').first();
      await example.waitFor();
      await handed('start.show');
      const exampleId = await example.getAttribute('data-work');
      await example.click();
      await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
      await page.waitForFunction(
        () => (window as any).__kit.engineState.value === 'running',
        null,
        {
          timeout: 30000,
        },
      );
      await waitCompiled(page);
      await handed('sound.compile', true);
      await page.evaluate(() => (window as any).__kit.noteOn(48, 100));
      await page.waitForFunction(() => {
        const output = (window as any).__kit.engine.outAnalyser as AnalyserNode | null;
        if (!output) return false;
        const samples = new Float32Array(output.fftSize);
        output.getFloatTimeDomainData(samples);
        return samples.some(x => Math.abs(x) >= 0.001);
      });
      // Sound is looked for a few times a second.
      await page.waitForTimeout(1000);
      await page.evaluate(() => (window as any).__kit.noteOff(48));
      await page.click('[data-testid=patch-menu]');
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      await download;
      await handed('work.export', true);
      // Before the app quits, the page hands over what the last minute held (desktop/main.ts).
      await page.evaluate(() => (window as any).__denKitBeforeQuit());
      await handed('app.stop');

      const all = await records();
      for (const r of all) assert.equal(recordProblem(r.record), null, JSON.stringify(r.record));
      assert.match(all[0]!.run, UUID);
      assert.deepEqual([...new Set(all.map(r => r.run))], [all[0]!.run]);
      const named = (name: string) => all.filter(r => r.record.name === name);
      assert.deepEqual(
        [all[0]!.record.seq, all[0]!.record.name, all[0]!.record.props.first],
        [0, 'app.start', true],
      );
      assert.equal(all.at(-1)!.record.name, 'app.stop');
      assert.deepEqual(
        named('start.show').map(r => r.record.props),
        [{ first: true }],
      );
      // The work from the example has an ID of its own, which what happens in it carries.
      const [started] = named('work.start');
      assert.deepEqual(started!.record.props, { how: 'example', example: exampleId });
      assert.match(started!.record.work!, UUID);
      assert.notEqual(started!.record.work, all[0]!.record.work);
      // What takes time is handed over when it begins, and again with how long it took.
      const [began, ended] = named('work.export');
      assert.equal(named('work.export').length, 2);
      assert.deepEqual([began!.open, ended!.open], [true, false]);
      assert.equal(began!.record.seq, ended!.record.seq);
      assert.equal(began!.record.ms, undefined);
      assert.equal(typeof ended!.record.ms, 'number');
      assert.equal(ended!.record.props.ok, true);
      assert.equal(ended!.record.work, started!.record.work);
      // The click that started the work ends the minute of the work before it. The next minute's
      // sums: the note played, the sound that came out, the clicks.
      const [before, active] = named('app.active');
      assert.equal(named('app.active').length, 2);
      assert.deepEqual(
        [before!.record.work, before!.record.props.inputs, before!.record.props.notes],
        [all[0]!.record.work, 1, 0],
      );
      assert.equal(active!.record.work, started!.record.work);
      assert.equal(active!.record.props.notes, 1);
      assert.ok((active!.record.props.sound_ms as number) > 0, JSON.stringify(active));
      assert.ok((active!.record.props.inputs as number) >= 2, JSON.stringify(active));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shows sign-in states honestly, keeps connection plumbing out of settings, and offers no voice input', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      start: false,
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      assert.doesNotMatch(
        await page.locator('[data-testid=start-overlay]').innerText(),
        /hold and talk|voice|microphone/i,
      );
      assert.equal(await page.locator('[data-testid=ai-mic]').count(), 0);
      assert.equal(await page.locator('[data-testid=ai-voice-lang]').count(), 0);
      await startAudio(page);
      await page.click('[data-testid=desktop-settings-open]');
      const dialog = page.locator('[data-testid=desktop-settings]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-account]')
          ?.textContent?.includes('Not signed in'),
      );
      assert.equal(await page.locator('[data-testid=desktop-sign-out]').count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Manage usage' }).count(), 0);
      assert.doesNotMatch(
        await dialog.innerText(),
        /BrowserPod|Escentier|Codex is|Starting Codex|Codex crashed|\bLLM\b|copy the conversation|fork|npm (run|ci)|vp (run|install)|API key/i,
      );
      assert.equal(
        await page.locator('[data-testid=desktop-model] option[value="gpt-6.1-sol"]').textContent(),
        'GPT-6.1-Codex',
      );
      assert.equal(await dialog.locator('input[type=checkbox]').count(), 0);

      await page.click('[data-testid=desktop-sign-in]');
      await page.getByRole('button', { name: 'Cancel sign-in' }).waitFor();
      assert.match(
        await page.locator('[data-testid=desktop-account]').innerText(),
        /Waiting for sign-in/,
      );
      assert.equal(await page.locator('[data-testid=desktop-model]').isDisabled(), true);
      assert.equal(await page.locator('[data-testid=desktop-settings-save]').isDisabled(), true);
      await page.getByRole('button', { name: 'Cancel sign-in' }).click();
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-account]')
          ?.textContent?.includes('Not signed in'),
      );
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.calls), [
        'signIn',
        'cancelSignIn',
      ]);

      await page.evaluate(() => {
        (window as any).__desktopTest.info.codex = {
          state: 'starting',
          detail: 'Starting Codex app-server…',
        };
      });
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-account]')
          ?.textContent?.includes('Connecting to ChatGPT'),
      );
      assert.equal(await page.locator('[data-testid=desktop-sign-out]').count(), 0);
      await page.evaluate(() => {
        (window as any).__desktopTest.info.codex = {
          state: 'error',
          detail: 'Codex crashed at /private/auth.json.',
          fix: 'Run vp install --frozen-lockfile in .desktop-build.',
        };
      });
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-account]')
          ?.textContent?.includes('Could not connect to ChatGPT'),
      );
      assert.doesNotMatch(
        await dialog.innerText(),
        /Codex crashed|\/private\/auth|npm ci|vp install|\.desktop-build/,
      );
      assert.equal(await page.locator('[data-testid=desktop-sign-in]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-reconnect]').isEnabled(), true);
      await page.click('[data-testid=desktop-reconnect]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-account]')
          ?.textContent?.includes('Not signed in'),
      );
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.calls), [
        'signIn',
        'cancelSignIn',
        'reconnectAI',
      ]);
      assert.equal(await page.locator('[data-testid=desktop-sign-in]').isVisible(), true);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('saves chosen model and effort without resetting an existing conversation setting', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(
        h.bridge!.token,
        info({ codex: { state: 'ok', plan: 'plus', model: 'GPT-6.1-Sol' }, chatGPTSignedIn: true }),
      ),
    });
    try {
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(() =>
        document.querySelector('[data-testid=desktop-account]')?.textContent?.includes('Signed in'),
      );
      assert.equal(await page.locator('[data-testid=desktop-sign-in]').count(), 0);
      await page.selectOption('[data-testid=desktop-model]', 'gpt-6-luna');
      await page.selectOption('[data-testid=desktop-effort]', 'low');
      await page.click('[data-testid=desktop-settings-save]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-settings] .actions [role=status]')
          ?.textContent?.includes('Saved'),
      );
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.saved), [
        { model: 'gpt-6-luna', effort: 'low' },
      ]);
      await page.getByRole('button', { name: 'Close settings' }).click();
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid=desktop-model]') as HTMLSelectElement)?.value ===
          'gpt-6-luna',
      );
      assert.equal(await page.locator('[data-testid=desktop-effort]').inputValue(), 'low');
      assert.doesNotMatch(
        await page.locator('[data-testid=desktop-settings]').innerText(),
        /BrowserPod|Escentier|copy the conversation|fork/i,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('does not call a ready transport a signed-in ChatGPT account or offer account actions for it', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(
        h.bridge!.token,
        info({ codex: { state: 'ok', plan: 'plus' }, chatGPTSignedIn: false }),
      ),
    });
    try {
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-account]')
          ?.textContent?.includes('Not signed in'),
      );
      assert.equal(await page.locator('[data-testid=desktop-sign-in]').isVisible(), true);
      assert.equal(await page.locator('[data-testid=desktop-sign-out]').count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Manage usage' }).count(), 0);
      assert.doesNotMatch(
        await page.locator('[data-testid=desktop-account]').innerText(),
        /plus|Signed in/,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('reconnects a failed AI connection without signing out or starting authentication again', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(
        h.bridge!.token,
        info({
          codex: { state: 'error', detail: 'Codex app-server disconnected' },
          chatGPTSignedIn: true,
        }),
      ),
    });
    try {
      await page.click('[data-testid=desktop-settings-open]');
      await page.locator('[data-testid=desktop-reconnect]').waitFor();
      assert.equal(await page.locator('[data-testid=desktop-sign-in]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-sign-out]').count(), 0);
      await page.click('[data-testid=desktop-reconnect]');
      await page.waitForFunction(() =>
        document.querySelector('[data-testid=desktop-account]')?.textContent?.includes('Signed in'),
      );
      assert.equal(await page.locator('[data-testid=desktop-sign-out]').isVisible(), true);
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.calls), [
        'reconnectAI',
      ]);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('prevents settings changes during an AI request and enables them after it ends', async () => {
    const { page } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ codex: { state: 'ok' }, aiBusy: true })),
    });
    try {
      await page.click('[data-testid=desktop-settings-open]');
      await page.locator('[data-testid=desktop-model]').waitFor();
      for (const id of ['desktop-model', 'desktop-effort', 'desktop-settings-save'])
        assert.equal(await page.locator(`[data-testid=${id}]`).isDisabled(), true, id);
      await page.evaluate(() => {
        (window as any).__desktopTest.info.aiBusy = false;
      });
      await page.waitForFunction(
        () =>
          !(document.querySelector('[data-testid=desktop-settings-save]') as HTMLButtonElement)
            ?.disabled,
      );
      for (const id of ['desktop-model', 'desktop-effort', 'desktop-settings-save'])
        assert.equal(await page.locator(`[data-testid=${id}]`).isEnabled(), true, id);
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.saved), []);
    } finally {
      await page.close();
    }
  });

  it('routes a sign-in-required request to actionable desktop settings without terminal instructions', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid=ai-status-codex]')?.getAttribute('data-state') ===
          'login',
      );
      assert.match(
        await page.locator('[data-testid=ai-status-codex]').innerText(),
        /ChatGPT: sign in/,
      );
      assert.doesNotMatch(
        (await page.locator('[data-testid=ai-status-codex]').getAttribute('title')) ?? '',
        /Codex|npm run|vp run|\.env|app-server/,
      );
      await page.fill('[data-testid=ai-input]', 'add reverb');
      await page.press('[data-testid=ai-input]', 'Enter');
      await page.waitForFunction(
        () => (window as any).__kit.requests.history.value.at(-1)?.status === 'failed',
      );
      assert.match(
        await page.locator('[data-testid=ai-panel]').innerText(),
        /Sign in with ChatGPT in Settings/,
      );
      assert.doesNotMatch(
        await page.locator('[data-testid=ai-panel]').innerText(),
        /Codex|\bLLM\b|npm run|vp run|\.env|app-server/,
      );
      await page.click('[data-testid=ai-status-codex]');
      await page.locator('[data-testid=desktop-settings]').waitFor();
      assert.equal(await page.locator('[data-testid=desktop-sign-in]').isVisible(), true);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shares the app window only after the eye is enabled and discards a capture stopped in flight', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      const requestsBefore = h.codex!.sent('turn/start').length;
      const sharing = () =>
        page.evaluate(() => ({
          state: (window as any).__kit.screen.state.value,
          source: (window as any).__kit.screen.source,
          captures: (window as any).__desktopTest.captures.length,
        }));
      const tryPicture = () =>
        page.evaluate(async () => {
          try {
            await (window as any).__kit.screen.picture({ x: 0, y: 0, width: 80, height: 60 });
            return 'captured';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });
      assert.deepEqual(await sharing(), { state: 'off', source: null, captures: 0 });
      assert.equal(
        await page.locator('[data-testid=ai-screen]').getAttribute('aria-pressed'),
        'false',
      );
      assert.match(await tryPicture(), /not shared/i);
      assert.equal(
        (await sharing()).captures,
        0,
        'An off screen must not call the native capture API.',
      );

      await page.click('[data-testid=ai-screen]');
      assert.equal(
        await page.locator('[data-testid=ai-screen]').getAttribute('aria-pressed'),
        'true',
      );
      assert.deepEqual(await sharing(), { state: 'on', source: 'shell', captures: 0 });
      const picture = await page.evaluate(async () => {
        const image = await (window as any).__kit.screen.picture({
          x: 0,
          y: 0,
          width: 80,
          height: 60,
        });
        return {
          source: image.source,
          width: image.width,
          height: image.height,
          bytes: image.data.length,
        };
      });
      assert.equal(picture.source, 'shell');
      assert.equal(picture.width, 80);
      assert.equal(picture.height, 60);
      assert.ok(picture.bytes > 0);
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.captures), [
        { x: 0, y: 0, width: 80, height: 60 },
      ]);
      await page.click('[data-testid=ai-screen]');
      assert.deepEqual(await sharing(), { state: 'off', source: null, captures: 1 });
      assert.match(await tryPicture(), /not shared/i);
      assert.equal((await sharing()).captures, 1);

      await page.click('[data-testid=ai-screen]');
      await page.evaluate(() => {
        const fixture = (window as any).__desktopTest;
        fixture.holdCapture = true;
        void (window as any).__kit.screen.picture({ x: 0, y: 0, width: 80, height: 60 }).then(
          () => {
            fixture.captureResult = 'captured';
          },
          (error: unknown) => {
            fixture.captureResult = error instanceof Error ? error.message : String(error);
          },
        );
      });
      await page.waitForFunction(
        () => typeof (window as any).__desktopTest.finishCapture === 'function',
      );
      await page.click('[data-testid=ai-screen]');
      await page.evaluate(() => (window as any).__desktopTest.finishCapture());
      await page.waitForFunction(() => (window as any).__desktopTest.captureResult !== null);
      assert.match(
        await page.evaluate(() => (window as any).__desktopTest.captureResult),
        /not shared|stopped/i,
      );
      assert.deepEqual(await sharing(), { state: 'off', source: null, captures: 2 });
      assert.equal(
        h.codex!.sent('turn/start').length,
        requestsBefore,
        'Toggling screen sharing must not send an AI request.',
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shows update progress, offers a restart only for a staged update and never during an AI request', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(
        h.bridge!.token,
        info({ codex: { state: 'ok' }, update: { state: 'idle' } }),
      ),
    });
    try {
      assert.equal(await page.locator('[data-testid=desktop-update-ready]').count(), 0);
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('checks for updates automatically'),
      );
      await page.click('[data-testid=desktop-update-check]');
      await page.waitForFunction(() =>
        document.querySelector('[data-testid=desktop-update]')?.textContent?.includes('up to date'),
      );
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);

      await page.evaluate(() => {
        (window as any).__desktopTest.info.update = {
          state: 'downloading',
          version: '0.2.0',
          percent: 40,
        };
      });
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('Downloading den-kit 0.2.0… 40%'),
      );
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-update-check]').count(), 0);

      // The toolbar learns about a staged update from the native event, not by polling.
      await page.getByRole('button', { name: 'Close settings' }).click();
      await page.evaluate(() => {
        (window as any).__desktopTest.info.update = { state: 'ready', version: '0.2.0' };
        window.dispatchEvent(new Event('den-kit:update'));
      });
      await page.locator('[data-testid=desktop-update-ready]').waitFor();
      await page.click('[data-testid=desktop-update-ready]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('den-kit 0.2.0 is ready'),
      );
      assert.match(
        await page.locator('[data-testid=desktop-settings]').innerText(),
        /Your work is saved before den-kit restarts/,
      );

      await page.evaluate(() => {
        (window as any).__desktopTest.info.aiBusy = true;
      });
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid=desktop-update-install]') as HTMLButtonElement)
            ?.disabled,
      );
      await page.evaluate(() => {
        (window as any).__desktopTest.info.aiBusy = false;
      });
      await page.waitForFunction(
        () =>
          !(document.querySelector('[data-testid=desktop-update-install]') as HTMLButtonElement)
            ?.disabled,
      );
      await page.click('[data-testid=desktop-update-install]');
      await page.waitForFunction(() =>
        (window as any).__desktopTest.calls.includes('installUpdate'),
      );
      assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.calls), [
        'checkForUpdates',
        'installUpdate',
      ]);
      assert.doesNotMatch(
        await page.locator('[data-testid=desktop-settings]').innerText(),
        /GitHub|Squirrel|latest-mac|zip|Escentier/i,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('asks for the Applications folder instead of offering update checks that cannot install', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info({ update: { state: 'move' } })),
    });
    try {
      await page.click('[data-testid=desktop-settings-open]');
      await page.waitForFunction(() =>
        document
          .querySelector('[data-testid=desktop-update]')
          ?.textContent?.includes('Applications folder'),
      );
      assert.equal(await page.locator('[data-testid=desktop-update-check]').count(), 0);
      assert.equal(await page.locator('[data-testid=desktop-update-install]').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('offers reopening instead of a retry after a live preview startup timeout', async () => {
    const { page, errors } = await openKit(h, {
      path: 'desktop.html',
      initScript: nativeAPI(h.bridge!.token, info()),
    });
    try {
      await page.evaluate(() => {
        const pod = (window as any).__kit.pod;
        pod.factory.kind = 'fake';
        pod.host = { kind: 'fake' };
        pod.dev = {
          name: 'dev',
          running: true,
          done: new Promise(() => undefined),
          output: () => '',
        };
        pod.state.value = 'failed';
        pod.message.value = 'The project preview did not become ready in time.';
        pod.fix.value = 'Close and reopen den-kit, then try again.';
      });
      await page.click('[data-testid=view-project]');
      await page.locator('[data-testid=project-view]').waitFor();
      assert.equal(await page.locator('[data-testid=pod-start]').count(), 0);
      assert.match(
        await page.locator('[data-testid=pod-fix]').innerText(),
        /Close and reopen den-kit/,
      );
      assert.equal(await page.evaluate(() => (window as any).__kit.pod.dev.running), true);
      assert.equal(
        await page.locator('[data-testid=project-diagnostics]').getAttribute('open'),
        null,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
