// Exercise the packaged renderer and desktop shell with a fresh profile.
import { _electron as electron } from 'playwright';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { packagedApp as defaultPackagedApp, packagedLayout } from './desktop-paths.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const appIndex = process.argv.indexOf('--app');
const appPath = appIndex < 0 ? undefined : process.argv[appIndex + 1];
if (
  appIndex >= 0 &&
  (!appPath || appPath.startsWith('--') || !existsSync(packagedLayout(resolve(appPath)).executable))
)
  throw new Error(
    '--app requires the path of a built den-kit.app bundle, or of the unpacked app folder on Windows.',
  );
const packagedApp = appPath ? packagedLayout(resolve(appPath)) : defaultPackagedApp(root);
const profile = mkdtempSync(join(tmpdir(), 'den-kit-electron-check-'));
const real = process.argv.includes('--real');
const packaged = process.argv.includes('--packaged') || !!appPath;
const quick = process.argv.includes('--quick');
const operator = JSON.parse(
  readFileSync(
    packaged
      ? join(packagedApp.resources, 'operator.json')
      : join(root, '.desktop-build/resources/operator.json'),
    'utf8',
  ),
);
if (real && !quick && !operator.browserPodKey)
  throw new Error('This build has no live Project workspace for the --real check.');
let podDiskCheck: { persistent: boolean; rebootMs: number; packagesReused: boolean } | undefined;
const diskMarker = randomUUID();
// Keep one isolated origin across restarts without claiming the installed app's port.
const checkPort = await new Promise<number>((resolvePort, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    server.close(error => (error ? reject(error) : resolvePort(port)));
  });
});
const launch = () =>
  electron.launch({
    ...(packaged ? { executablePath: packagedApp.executable } : {}),
    args: [
      ...(packaged ? [] : [join(root, '.desktop-build/app')]),
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    cwd: root,
    env: {
      ...process.env,
      KIT_DESKTOP_USER_DATA: profile,
      KIT_DESKTOP_CHECK_PORT: String(checkPort),
    },
    timeout: 60000,
  });
/** A code part's frame: from its work's own origin (the sandbox), showing `part`. */
const partFrame = (page: import('playwright').Page, part: string) =>
  page
    .frames()
    .find(
      f =>
        /^http:\/\/[a-z0-9-]+\.localhost:\d+\//.test(f.url()) && f.url().includes(`part=${part}`),
    );
/** Every step fails with what it waited for instead of waiting forever. */
const STEP_TIMEOUT = 180000;
let app = await launch();
const errors: string[] = [];
app.process().stderr?.on('data', data => {
  const line = String(data);
  if (/Uncaught|ERR_FAILED/.test(line)) errors.push(line.slice(0, 1000));
});
try {
  let page = await app.firstWindow();
  page.setDefaultTimeout(STEP_TIMEOUT);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => !!(window as unknown as { __kit?: unknown }).__kit, undefined, {
    timeout: 60000,
  });
  assert.deepEqual(
    await page.evaluate(() => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      return { state: k.screen.state.value, source: k.screen.source };
    }),
    { state: 'off', source: null },
  );
  await page.waitForTimeout(3000);
  const facts = await page.evaluate(async () => {
    const info = await window.denKitShell!.info();
    return {
      origin: location.origin,
      isolated: crossOriginIsolated,
      secure: isSecureContext,
      node: typeof (window as unknown as { require?: unknown }).require,
      podConfigured: info.podConfigured,
      speechRecognition: typeof (window as unknown as { webkitSpeechRecognition?: unknown })
        .webkitSpeechRecognition,
    };
  });
  console.log(JSON.stringify({ profile, facts }));
  assert.equal(facts.origin, `http://127.0.0.1:${checkPort}`);
  assert.equal(facts.isolated, true);
  assert.equal(facts.secure, true);
  assert.equal(facts.node, 'undefined');
  assert.equal(facts.podConfigured, Boolean(operator.browserPodKey));
  assert.equal(
    await page.evaluate(
      key => window.denKitShell!.runtime.apiKey === key,
      operator.browserPodKey ?? null,
    ),
    true,
  );
  console.log(JSON.stringify({ podKeyMatchesBundle: true }));
  console.log(
    JSON.stringify(
      await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        data: app.getPath('userData'),
        version: app.getVersion(),
      })),
    ),
  );
  const menuRoles = await app.evaluate(({ Menu }) => {
    const roles = (items: Electron.MenuItem[]): string[] =>
      items.flatMap(item => [item.role ?? '', ...roles(item.submenu?.items ?? [])]);
    return roles(Menu.getApplicationMenu()?.items ?? []);
  });
  assert.equal(
    menuRoles.includes('toggledevtools'),
    false,
    'The ordinary app menu must not expose developer tools.',
  );
  if (process.platform !== 'darwin')
    assert.deepEqual(
      menuRoles.filter(role => ['hide', 'hideothers', 'unhide'].includes(role.toLowerCase())),
      [],
      'Hiding apps is a macOS command.',
    );
  // Help → Licenses shows the app's licenses.html in a window of its own.
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.items.find(item => item.role === 'help')
      ?.submenu?.items.find(item => item.label === 'Licenses')
      ?.click(),
  );
  const licenses = await app.evaluate(async ({ BrowserWindow }) => {
    for (let tries = 0; tries < 100; tries++) {
      const window = BrowserWindow.getAllWindows().find(w =>
        w.webContents.getURL().endsWith('/licenses.html'),
      );
      if (window?.isVisible() && !window.webContents.isLoading()) {
        const title = window.getTitle();
        window.close();
        return { title };
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return null;
  });
  assert.deepEqual(licenses, { title: 'Licenses' });
  console.log(JSON.stringify({ licenses }));
  await page.keyboard.press('Escape');
  if (await page.locator('[data-testid=start-overlay]').count())
    await page.click('[data-testid=start-overlay]');
  await page.click('[data-testid=desktop-settings-open]');
  await page.getByTestId('settings-theme').waitFor();
  const settings = page.getByTestId('desktop-settings');
  await settings.getByRole('heading', { name: 'AI connections' }).waitFor();
  if (process.env.GITHUB_SHA) {
    const version = await app.evaluate(({ app }) => app.getVersion());
    const label = settings.getByTestId('app-version');
    assert.equal(
      await label.innerText(),
      `den-kit ${version} (${process.env.GITHUB_SHA.slice(0, 8)})`,
    );
    assert.equal(await label.getAttribute('title'), process.env.GITHUB_SHA);
  }
  assert.doesNotMatch(await settings.innerText(), /BrowserPod/i);
  assert.ok(await settings.getByRole('region', { name: 'OpenAI API key' }).isVisible());
  assert.ok(await settings.getByRole('checkbox', { name: 'Clip output at ±0.98' }).isChecked());
  assert.ok(await settings.getByRole('checkbox', { name: 'Mute runaway sound' }).isChecked());
  await page.screenshot({ path: join(profile, 'settings.png') });
  await page.keyboard.press('Escape');
  if (real && !quick) {
    await page.keyboard.press('Escape');
    if (await page.locator('[data-testid=start-overlay]').count())
      await page.click('[data-testid=start-overlay]');
    const audio = await page.evaluate(async () => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      k.engine.setVolume(0);
      await k.ensureAudio();
      return { state: k.engineState.value, sampleRate: k.engine.ctx?.sampleRate };
    });
    console.log(JSON.stringify({ audio }));
    const signal = await page.evaluate(async () => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      k.engine.noteOn(60);
      const data = new Float32Array(2048);
      let peak = 0;
      const end = performance.now() + 300;
      while (performance.now() < end) {
        k.engine.rawAnalyser!.getFloatTimeDomainData(data);
        for (const v of data) peak = Math.max(peak, Math.abs(v));
        await new Promise(r => setTimeout(r, 15));
      }
      k.engine.noteOff(60);
      return peak;
    });
    assert.ok(signal > 0.001);
    console.log(JSON.stringify({ audioSignal: signal, audibleOutputMuted: true }));
    await page.click('[data-testid=view-project]');
    assert.equal(
      await page.locator('[data-testid=project-diagnostics]').getAttribute('open'),
      null,
    );
    assert.equal(await page.locator('[data-testid=pod-check]').isVisible(), false);
    assert.doesNotMatch(
      await page.locator('[data-testid=project-view] .head').innerText(),
      /BrowserPod|Escentier|API key|npm install|dev server/,
    );
    await page.locator('[data-testid=project-diagnostics] summary').click();
    await page.click('[data-testid=pod-check]');
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(5000);
      const progress = await page.evaluate(() => {
        const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        return {
          state: k.pod!.state.value,
          message: k.pod!.message.value,
          log: k.pod!.log.value.slice(-1).map(l => l.output.slice(-200)),
        };
      });
      console.log(JSON.stringify({ pod: progress }));
      if (!(await page.locator('[data-testid=pod-check]').isDisabled())) break;
    }
    const check = await page.locator('[data-testid=pod-check-panel]').innerText();
    console.log(JSON.stringify({ podCheck: check }));
    // What the pod's commands said (an install's npm output, for one), when a step did not pass.
    if (!/Every step passed/.test(check))
      console.log(
        JSON.stringify({
          podLog: await page.evaluate(() =>
            (
              window as unknown as { __kit: import('../src/editor/session.ts').KitSession }
            ).__kit.pod!.log.value.map(e => ({
              who: e.who,
              command: e.command.slice(0, 160),
              exitCode: e.running ? 'running' : e.exitCode,
              timedOut: e.timedOut,
              ms: e.ms,
              output: e.output.slice(-1500),
            })),
          ),
        }),
      );
    assert.match(check, /Every step passed/);
    const previewBeforeReopen = await page.evaluate(async marker => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const pod = k.pod!;
      const current = (pod as unknown as { dev: import('../src/host/workspace.ts').PodProcess })
        .dev;
      if (!current.running)
        throw new Error('The recovery check requires a running isolated preview.');
      const host = await pod.ensure();
      // Close immediately after a fresh write so the app's actual shutdown must flush the disk.
      const written = await host.run(`printf %s '${marker}' > .den-kit-electron-check`, {
        cwd: host.home,
      });
      if (written.exitCode !== 0)
        throw new Error('The isolated recovery disk marker could not be saved.');
      const disk = await host.run('cat .den-kit-electron-check', { cwd: host.home });
      const before = {
        document: JSON.stringify(k.doc.value),
        // The work's conversation (the runtime keeps what was said; this session's request lines are not kept).
        conversation: k.conversation.value,
        disk: { exitCode: disk.exitCode, output: disk.output.trim(), timedOut: disk.timedOut },
      };
      // Simulate a preview startup timeout on the isolated running process.
      pod.state.value = 'failed';
      pod.message.value = 'The project preview did not become ready in time.';
      pod.fix.value = 'Close and reopen den-kit, then try again.';
      return before;
    }, diskMarker);
    console.log(JSON.stringify({ recoveryMarkerBeforeClose: previewBeforeReopen.disk }));
    assert.equal(previewBeforeReopen.disk.exitCode, 0);
    assert.equal(previewBeforeReopen.disk.output, diskMarker);
    assert.equal(await page.locator('[data-testid=pod-start]').count(), 0);
    assert.match(
      await page.locator('[data-testid=pod-fix]').innerText(),
      /Close and reopen den-kit/,
    );
    await app.close();
    app = await launch();
    app.process().stderr?.on('data', data => {
      const line = String(data);
      if (/Uncaught|ERR_FAILED/.test(line)) errors.push(line.slice(0, 1000));
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(STEP_TIMEOUT);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(
      () => !!(window as unknown as { __kit?: unknown }).__kit,
      undefined,
      { timeout: 60000 },
    );
    assert.deepEqual(
      await page.evaluate(() => {
        const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        return { state: k.screen.state.value, source: k.screen.source };
      }),
      { state: 'off', source: null },
    );
    await page.evaluate(() =>
      (
        window as unknown as { __kit: import('../src/editor/session.ts').KitSession }
      ).__kit.engine.setVolume(0),
    );
    if (await page.locator('[data-testid=start-overlay]').count())
      await page.click('[data-testid=start-overlay]');
    const previewAfterReopen = await page.evaluate(async marker => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const host = await k.pod!.ensure();
      const disk = await host.run('cat .den-kit-electron-check', { cwd: host.home });
      return {
        document: JSON.stringify(k.doc.value),
        conversation: k.conversation.value,
        ready: k.pod!.state.value === 'ready',
        persistent: disk.exitCode === 0 && disk.output.trim() === marker,
        disk: { exitCode: disk.exitCode, output: disk.output.trim(), timedOut: disk.timedOut },
        packagesReused: k.pod!.log.value.some(
          entry =>
            entry.command === 'npm install' && entry.output.includes('packages are up to date'),
        ),
      };
    }, diskMarker);
    console.log(
      JSON.stringify({
        recoveryAfterReopen: {
          ready: previewAfterReopen.ready,
          disk: previewAfterReopen.disk,
          markerMatches: previewAfterReopen.persistent,
          packagesReused: previewAfterReopen.packagesReused,
          workMatches:
            JSON.stringify(JSON.parse(previewAfterReopen.document)) ===
            JSON.stringify(JSON.parse(previewBeforeReopen.document)),
          conversationKept: previewAfterReopen.conversation === previewBeforeReopen.conversation,
        },
      }),
    );
    assert.deepEqual(
      JSON.parse(previewAfterReopen.document),
      JSON.parse(previewBeforeReopen.document),
    );
    assert.equal(previewAfterReopen.conversation, previewBeforeReopen.conversation);
    assert.equal(previewAfterReopen.ready, true);
    assert.equal(previewAfterReopen.persistent, true);
    assert.equal(previewAfterReopen.packagesReused, true);
    console.log(
      JSON.stringify({
        projectRecovery:
          'reopened the isolated app; work and installed packages were preserved, and screen sharing stayed off',
      }),
    );
    await page.click('[data-testid=view-patch]');
    await page.evaluate(() =>
      (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit.select([
        'cut1',
      ]),
    );
    await page.click('[data-expose=hz]');
    const knob = await page.evaluate(
      () =>
        Object.values(
          (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit.doc
            .value.nodes,
        ).find(n => n.type === 'ui.knob')!.id,
    );
    await page.click('[data-testid=view-plugin]');
    await page.keyboard.press('ControlOrMeta+KeyE');
    await page.keyboard.press('Shift+Space');
    await page.waitForSelector('[data-testid=insert-menu]');
    await page.keyboard.type('code part');
    await page.keyboard.press('Enter');
    const partId = await page.evaluate(
      () =>
        Object.values(
          (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit.doc
            .value.ui.elements,
        ).find(e => e.kind === 'code')?.id,
    );
    assert.ok(partId);
    await page.waitForSelector(`[data-element=${partId}] [data-code-state=ready]`, {
      timeout: 60000,
    });
    const frame = partFrame(page, 'wave')!;
    assert.ok(frame);
    const powers = await frame.evaluate(() => ({
      node: typeof (window as unknown as { require?: unknown }).require,
      shell: typeof window.denKitShell,
    }));
    assert.deepEqual(powers, { node: 'undefined', shell: 'undefined' });
    console.log(JSON.stringify({ codePart: 'ready', iframeIsolation: powers }));
    const code = `import { part } from '../kit';\nexport default part({mount(root, kit){const button = root.appendChild(document.createElement('button')); button.id = 'desktop-knob'; button.onclick = () => kit.set('${knob}', 200); const update = () => {button.dataset.mode = kit.mode; button.textContent = String(kit.value('${knob}'));}; update(); const value = kit.on('${knob}', update); const mode = kit.onMode(update); return () => {value(); mode();};}});\n`;
    await page.evaluate(async code => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const result = await k.pod!.runForYou(
        "cat > src/parts/wave.ts <<'DEN_KIT_CHECK'\n" + code + 'DEN_KIT_CHECK\n',
      );
      if (result.result.exitCode !== 0) throw new Error('Code part edit failed.');
    }, code);
    await frame.waitForSelector('#desktop-knob');
    await page.evaluate(knob => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      k.commit([{ op: 'setValue', node: knob, port: 'value', value: 600 }]);
    }, knob);
    await frame.waitForFunction(
      () => document.getElementById('desktop-knob')?.textContent === '600',
    );
    await page.click('[data-testid=plugin-play]');
    await frame.waitForFunction(
      () => document.getElementById('desktop-knob')?.dataset.mode === 'play',
    );
    await frame.click('#desktop-knob');
    await page.waitForFunction(
      knob =>
        Math.abs(
          Number(
            (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit
              .doc.value.nodes[knob]!.values.value,
          ) - 200,
        ) < 0.01,
      knob,
    );
    await frame.waitForFunction(
      () => document.getElementById('desktop-knob')?.textContent === '200',
    );
    console.log(JSON.stringify({ codePartKnob: 'both directions passed' }));
    await page.screenshot({ path: join(profile, 'pod-check.png') });
    const markerWritten = await page.evaluate(async marker => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const host = await k.pod!.ensure();
      return (await host.run(`printf %s '${marker}' > .den-kit-electron-check`, { cwd: host.home }))
        .exitCode;
    }, diskMarker);
    assert.equal(markerWritten, 0);
  }
  const permissions = await page.evaluate(async () => ({
    midi: await navigator.permissions.query({ name: 'midi' as PermissionName }).then(r => r.state),
    persistent: await navigator.storage.persist(),
  }));
  assert.equal(permissions.midi, 'granted');
  assert.equal(permissions.persistent, true);
  console.log(JSON.stringify({ permissions }));
  const asset = await page.evaluate(async () => {
    const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit;
    return k.addAssetFile(
      new File(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="orange"/></svg>',
        ],
        'electron-check.svg',
        { type: 'image/svg+xml' },
      ),
    );
  });
  assert.ok(asset);
  const saved = await page.evaluate(() => {
    const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit;
    k.doc.value = { ...k.doc.value, name: 'Electron persistence check' };
    return k.doc.value.id;
  });
  // Closing the native window must flush even a change made before the autosave debounce.
  const closed = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.close();
  });
  await closed;
  app = await launch();
  const reopened = await app.firstWindow();
  reopened.setDefaultTimeout(STEP_TIMEOUT);
  await reopened.waitForFunction(() => !!(window as unknown as { __kit?: unknown }).__kit);
  const restored = await reopened.evaluate(async () => {
    const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession }).__kit;
    return {
      doc: k.doc.value,
    };
  });
  assert.equal(restored.doc.name, 'Electron persistence check');
  assert.equal(restored.doc.id, saved);
  assert.ok(restored.doc.files[asset.id]);
  assert.ok(
    await reopened.evaluate(async id => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const file = k.doc.value.files[id] as { hash?: string; bytes: number; type: string };
      return (
        await k.assets.dataUrl({
          id,
          name: id,
          mime: file.type,
          bytes: file.bytes,
          hash: file.hash,
        })
      )?.startsWith('data:image/svg+xml');
    }, asset.id),
  );
  if (real && !quick) {
    podDiskCheck = await reopened.evaluate(async marker => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const start = performance.now();
      const host = await k.pod!.ensure();
      const read = await host.run('cat .den-kit-electron-check', { cwd: host.home });
      return {
        persistent: read.exitCode === 0 && read.output.trim() === marker,
        rebootMs: Math.round(performance.now() - start),
        packagesReused: k.pod!.log.value.some(
          l => l.command === 'npm install' && l.output.includes('packages are up to date'),
        ),
      };
    }, diskMarker);
    assert.equal(podDiskCheck.persistent, true);
    assert.equal(podDiskCheck.packagesReused, true);
    console.log(JSON.stringify({ podDiskCheck }));
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ persistence: 'passed' }));
  writeFileSync(
    join(profile, 'report.json'),
    JSON.stringify(
      {
        facts,
        podKeyMatchesBundle: true,
        podDiskCheck,
        persistence: true,
        real,
        packaged,
        errors,
      },
      null,
      2,
    ),
  );
} finally {
  await app.close();
}
