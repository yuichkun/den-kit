// Exercise the packaged renderer and desktop shell with a fresh profile.
import { _electron as electron, type Page } from 'playwright';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readPublishedPart } from './desktop-shell.ts';
import { denKitRunning, listProcesses } from './clean-desktop.ts';
import { checkOpening } from './desktop-open.ts';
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
const real = process.argv.includes('--real');
const checkPod = process.argv.includes('--check-pod');
const delay = process.argv.includes('--delay');
const packaged = process.argv.includes('--packaged') || !!appPath;
const quick = process.argv.includes('--quick');
if (delay && (!real || quick || checkPod))
  throw Error('--delay requires --real without --quick or --check-pod.');
// macOS can hand a file to any den-kit that runs, such as the person's own.
const canOpenFiles = packaged && !(process.platform === 'darwin' && denKitRunning(listProcesses()));
const profile = mkdtempSync(join(tmpdir(), 'den-kit-electron-check-'));
const liveProject = checkPod || (real && !quick);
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
const profileEnv = {
  KIT_DESKTOP_USER_DATA: profile,
  KIT_DESKTOP_CHECK_PORT: String(checkPort),
};
const launch = (files: string[] = []) =>
  electron.launch({
    ...(packaged ? { executablePath: packagedApp.executable } : {}),
    args: [
      ...(packaged ? [] : [join(root, '.desktop-build/app')]),
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...files,
    ],
    cwd: root,
    env: { ...process.env, ...profileEnv },
    timeout: 60000,
  });

/** Exercise the actual project disk, dependency installation and command channel on a fresh profile. */
async function checkCodeTools(page: Page) {
  console.log('Starting BrowserPod and installing the starter project dependencies…');
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      page.evaluate(async () => {
        const { pod } = (
          window as unknown as { __kit: import('../src/editor/session.ts').KitSession }
        ).__kit;
        if (!pod) throw Error('The editor did not attach the code tools.');
        const host = await pod.ensure();
        const command = await pod.bash(
          'bash --version && node --version && npm --version && git --version && test -f node_modules/vite/package.json && echo project-ready',
          { who: 'den-kit', timeoutMs: 60_000 },
        );
        return { host: host.kind, state: pod.status.value.is, ...command };
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Error('BrowserPod did not finish within 18 minutes.')),
          18 * 60_000,
        );
      }),
    ]);
    console.log(JSON.stringify({ projectTools: result }));
    assert.equal(result.host, 'browserpod');
    assert.equal(result.state, 'ready');
    assert.equal(result.timedOut, false);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /project-ready/);
    // The tools can accept commands even when the in-pod Vite build fails.
    await page.waitForFunction(
      () => {
        const parts = (
          window as unknown as { __kit: import('../src/editor/session.ts').KitSession }
        ).__kit.codeParts;
        return !!parts?.source.baseUrl.value && !!parts.built.value?.files['index.html'];
      },
      undefined,
      { timeout: 180_000 },
    );
    console.log('Published the starter project from a real BrowserPod build.');
  } catch (cause) {
    const details = await page
      .evaluate(() => {
        const { pod } = (
          window as unknown as { __kit: import('../src/editor/session.ts').KitSession }
        ).__kit;
        return {
          status: pod?.status.value,
          log: pod?.log.value
            .slice(-3)
            .map(({ command, output }) => ({ command, output: output.slice(-1000) })),
        };
      })
      .catch(() => 'The app stopped responding.');
    console.error(JSON.stringify({ projectToolsFailure: details }));
    await checkProjectDisk(page).catch(error => console.error(String(error)));
    throw Error(
      'BrowserPod failed in the packaged app. Check the runtime download, npm registry access and project log above.',
      { cause },
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Close the window as a person does, and make sure den-kit saved everything before it quit. */
async function closeWindow() {
  const process = app.process();
  const exited = new Promise<number | null>(done => process.once('exit', done));
  const closed = app.waitForEvent('close');
  const started = performance.now();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await closed;
  const exitCode = await exited;
  console.log(JSON.stringify({ quit: { exitCode, ms: Math.round(performance.now() - started) } }));
  assert.equal(exitCode, 0, 'den-kit quit without saving everything.');
}

// Compare the real runtime's disk with the editor's ownership record in this fresh profile.
async function checkProjectDisk(page: Page, discarded?: string) {
  const disk = await page.evaluate(async discarded => {
    const { doc, pod } = (
      window as unknown as { __kit: import('../src/editor/session.ts').KitSession }
    ).__kit;
    const work = doc.value.id;
    const key = 'den-kit-work-' + work;
    const record: { files: string[]; databases: string[] } | null = JSON.parse(
      localStorage.getItem('den-kit:project-disk:' + work) ?? 'null',
    );
    const disks = pod?.tools.is === 'available' ? (pod.tools.workspace.staleDisks?.() ?? []) : [];
    const databases = (await indexedDB.databases()).flatMap(({ name }) => (name ? [name] : []));
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('cheerpos').catch(error => {
      if (error.name === 'NotFoundError') return null;
      throw error;
    });
    const files: string[] = [];
    if (dir) {
      const entries = dir as FileSystemDirectoryHandle & {
        values(): AsyncIterable<FileSystemHandle>;
      };
      for await (const entry of entries.values()) {
        if (entry.kind === 'file') files.push(entry.name);
      }
    }
    const ownFiles = files.filter(name => name.startsWith(key + '-'));
    const ownDatabases = databases.filter(name => name.includes(key));
    const same = (a: string[], b: string[]) =>
      a.length === b.length && a.every(name => b.includes(name));
    return {
      files: ownFiles.length,
      databases: ownDatabases.length,
      recorded:
        disks.includes(work) &&
        !!record &&
        same(ownFiles, record.files) &&
        same(ownDatabases, record.databases),
      discarded: discarded
        ? !disks.includes(discarded) &&
          ![...files, ...databases].some(name => name.includes('den-kit-work-' + discarded))
        : undefined,
    };
  }, discarded);
  console.log(JSON.stringify({ projectDisk: disk }));
  assert.ok(disk.files + disk.databases > 0, 'The project disk could not be identified.');
  assert.ok(disk.recorded, 'The recorded project disk does not match BrowserPod storage.');
  if (discarded) assert.equal(disk.discarded, true, 'The unused project disk was not removed.');
}

// Electron may keep an isolated work frame in another renderer process.
// Find the exact work frame through Electron and verify its own origin and
// privileges. Click through the main page, as a person does.
async function inspectPart(
  element: string,
  part: string,
  ready: (result: { shape: string | null; value: string | null; mode: string | null }) => boolean,
) {
  const end = Date.now() + STEP_TIMEOUT;
  let seen: unknown;
  do {
    const result = await app.evaluate(readPublishedPart, {
      element,
      part,
      port: checkPort,
      deadline: end,
    });
    if (result) {
      assert.deepEqual([result.node, result.shell], ['undefined', 'undefined']);
      if (ready(result)) return result;
      seen = result;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (Date.now() < end);
  throw Error(`No matching preview for ${element} (${part}). Last state: ${JSON.stringify(seen)}`);
}
/** Every step fails with what it waited for instead of waiting forever. */
const STEP_TIMEOUT = 180000;
let app = await launch();
const errors: string[] = [];
app.process().stderr?.on('data', data => {
  const line = String(data);
  if (/Uncaught|ERR_FAILED/.test(line)) errors.push(line.slice(0, 1000));
});
async function reopen() {
  await app.close();
  app = await launch();
  app.process().stderr?.on('data', data => {
    const line = String(data);
    if (/Uncaught|ERR_FAILED/.test(line)) errors.push(line.slice(0, 1000));
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(STEP_TIMEOUT);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => !!(window as unknown as { __kit?: unknown }).__kit, undefined, {
    timeout: 60000,
  });
  return page;
}
async function checkDesktop() {
  let page = await app.firstWindow();
  page.setDefaultTimeout(STEP_TIMEOUT);
  page.on('pageerror', error => errors.push(error.message));
  if (liveProject) {
    const networkFailure = (url: string, failure: number | string | undefined) => {
      const { hostname } = new URL(url);
      if (hostname.endsWith('.browserpod.io') || hostname === 'registry.npmjs.org')
        console.error(JSON.stringify({ hostname, failure }));
    };
    page.on('requestfailed', request =>
      networkFailure(request.url(), request.failure()?.errorText),
    );
    page.on('response', response => {
      if (response.status() >= 400) networkFailure(response.url(), response.status());
    });
    page.on('console', message => {
      if (message.text().startsWith('[den-kit] Code tools'))
        console.error(message.text().slice(0, 1000));
    });
  }
  await page.waitForFunction(() => !!(window as unknown as { __kit?: unknown }).__kit, undefined, {
    timeout: 60000,
  });
  // A build that names who receives data asks what it may send before anything else: the check
  // chooses nothing, so it sends nothing, and the fresh profile keeps that answer.
  if (
    await page.evaluate(() => {
      const shell = window.denKitShell;
      return !!shell?.runtime.data && (!!shell.account || !!shell.runtime.data.crashReports);
    })
  ) {
    const question = page.locator('[data-testid=data-consent]');
    await question.waitFor();
    assert.equal(await question.locator('input[type=checkbox]:checked').count(), 0);
    await question.locator('[data-testid=data-consent-continue]').click();
    await question.waitFor({ state: 'detached' });
  }
  assert.deepEqual(
    await page.evaluate(() => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      return { state: k.screen.state.value.is, source: k.screen.source };
    }),
    { state: 'off', source: null },
  );
  await page.waitForTimeout(3000);
  const facts = await page.evaluate(() => {
    const kit = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
      .__kit;
    return {
      origin: location.origin,
      isolated: crossOriginIsolated,
      secure: isSecureContext,
      node: typeof (window as unknown as { require?: unknown }).require,
      workspace: kit.pod?.kind,
      runtimeFields: Object.keys(window.denKitShell!.runtime).sort(),
      speechRecognition: typeof (window as unknown as { webkitSpeechRecognition?: unknown })
        .webkitSpeechRecognition,
    };
  });
  console.log(JSON.stringify({ facts }));
  assert.equal(facts.origin, `http://127.0.0.1:${checkPort}`);
  assert.equal(facts.isolated, true);
  assert.equal(facts.secure, true);
  assert.equal(facts.node, 'undefined');
  assert.equal(facts.workspace, 'browserpod');
  assert.deepEqual(facts.runtimeFields, ['build', 'data', 'dataList', 'device', 'token']);
  const bundle = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
  }));
  assert.equal(bundle.packaged, packaged);
  console.log(JSON.stringify(bundle));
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
  // The MIDI permission query can succeed even when the editor's requestMIDIAccess() fails.
  await page.waitForFunction(() => window.__kit.midiState.value !== 'off');
  const midiState = await page.evaluate(() => window.__kit.midiState.value);
  assert.equal(midiState, 'on');
  console.log(JSON.stringify({ midiState }));
  await page.click('[data-testid=desktop-settings-open]');
  const settings = page.getByTestId('desktop-settings');
  await settings.getByRole('heading', { name: /^Connected/ }).waitFor();
  assert.ok(await settings.getByRole('region', { name: 'OpenAI API key' }).isVisible());
  for (const [section, ready] of [
    ['settings-ai', settings.getByRole('heading', { name: /^Connected/ })],
    ['settings-look', settings.getByTestId('settings-theme')],
    ['settings-sound', settings.getByRole('checkbox', { name: 'Clip output at ±0.98' })],
  ] as const) {
    await page.getByTestId(section).click();
    await ready.waitFor();
    assert.doesNotMatch(await settings.innerText(), /BrowserPod/i);
  }
  assert.ok(await settings.getByRole('checkbox', { name: 'Clip output at ±0.98' }).isChecked());
  assert.ok(await settings.getByRole('checkbox', { name: 'Mute runaway sound' }).isChecked());
  if (process.env.GITHUB_SHA) {
    const version = await app.evaluate(({ app }) => app.getVersion());
    const label = settings.getByTestId('app-version');
    assert.equal(
      await label.innerText(),
      `den-kit ${version} (${process.env.GITHUB_SHA.slice(0, 8)})`,
    );
    assert.equal(await label.getAttribute('title'), process.env.GITHUB_SHA);
  }
  await page.getByTestId('settings-ai').click();
  await page.screenshot({ path: join(profile, 'settings.png') });
  if (delay) {
    // Only the provider is local and scripted. The packaged app runs its own code tools.
    const { startDelayModel } = await import('../test/fakes/delay.ts');
    const { checkDelay } = await import('../test/e2e/delay.ts');
    const provider = await startDelayModel();
    try {
      const region = settings.getByRole('region', { name: 'Ollama' });
      await region.getByRole('button', { name: 'Turn on' }).click();
      await region.getByText('In use', { exact: false }).waitFor();
      await page.keyboard.press('Escape');
      if (!(await page.getByTestId('start-screen').isVisible()))
        await page.keyboard.press('ControlOrMeta+Alt+KeyN');
      await page.locator('[data-card=empty]').click();
      await checkDelay(page, {
        reopen,
        readFrame: async previous => {
          const result = await inspectPart('echo1', 'echo', p => !!p.shape && p.shape !== previous);
          return result.shape!;
        },
      });
      assert.deepEqual(errors, []);
      console.log('Verified the delay, Three.js scene, gestures, undo, a cold start and repair.');
    } finally {
      await provider.close();
    }
    return;
  }
  await page.keyboard.press('Escape');
  if (checkPod) await checkCodeTools(page);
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
    await page.click('[data-testid=view-code]');
    assert.equal(await page.locator('[data-testid=code-diagnostics]').getAttribute('open'), null);
    assert.equal(await page.locator('[data-testid=pod-check]').isVisible(), false);
    const codeHeader = page.locator('[data-testid=code-view] .head');
    const credit = codeHeader.getByRole('link', { name: 'Powered by BrowserPod', exact: true });
    assert.equal(await credit.getAttribute('href'), 'https://browserpod.io/');
    assert.doesNotMatch(
      (await codeHeader.innerText()).replace('Powered by BrowserPod', ''),
      /BrowserPod|Escentier|API key|npm install|dev server/,
    );
    await page.locator('[data-testid=code-diagnostics] summary').click();
    await page.click('[data-testid=pod-check]');
    const deadline = Date.now() + 20 * 60_000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(5000);
      const progress = await page.evaluate(() => {
        const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        return {
          status: k.pod!.status.value,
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
    const passed = await page
      .getByTestId('pod-check-panel')
      .locator('.step.ok')
      .evaluateAll(steps => steps.map(step => step.getAttribute('data-step')));
    for (const id of [
      'boot',
      'tools',
      'check',
      'lint',
      'install',
      'offline',
      'build',
      'git',
      'part',
      'edit',
    ])
      assert.ok(passed.includes(id), `Missing successful project check: ${id}`);
    const previewBeforeReopen = await page.evaluate(async marker => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const pod = k.pod!;
      const current = (pod as unknown as { builder: import('../src/host/workspace.ts').PodProcess })
        .builder;
      if (!current?.running || pod.kind !== 'browserpod')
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
      pod.status.value = {
        is: 'failed',
        message: 'The project preview did not become ready in time.',
        fix: 'Close and reopen den-kit, then try again.',
      };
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
    page = await reopen();
    assert.deepEqual(
      await page.evaluate(() => {
        const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        return { state: k.screen.state.value.is, source: k.screen.source };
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
        ready: k.pod!.status.value.is === 'ready',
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
    await page.getByTestId('view-code').click();
    const command = page.getByTestId('pod-command');
    await command.fill('echo ready > terminal-check.txt && cat terminal-check.txt');
    await command.press('Enter');
    await page.waitForFunction(() => {
      const file = window.__kit.doc.value.files?.['terminal-check.txt'];
      return file && 'text' in file && file.text === 'ready\n';
    });
    await page.locator('[data-file="terminal-check.txt"]').click();
    assert.equal(await page.getByTestId('file-text').inputValue(), 'ready\n');
    await page.click('[data-testid=view-sound]');
    await page.evaluate(() => window.__kit.select(['cut1']));
    await page.click('[data-expose=hz]');
    const knob = await page.evaluate(
      () =>
        Object.values(window.__kit.doc.value.nodes).find(
          n => n.type === 'ui.knob' && n.binding?.node === 'cut1' && n.binding.port === 'hz',
        )?.id,
    );
    assert.ok(knob, 'The published cutoff knob must point to cut1.hz');
    await page.click('[data-testid=view-ui]');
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
    await inspectPart(partId, 'wave', () => true);
    console.log(JSON.stringify({ codePart: 'ready', iframeIsolation: 'passed' }));
    const previous = await page.locator(`[data-element=${partId}] iframe`).elementHandle();
    const code = `import { part } from '../kit';\nexport default part({mount(root, kit){const button = root.appendChild(document.createElement('button')); button.id = 'desktop-knob'; button.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'; button.onclick = () => kit.set('${knob}', 200); const update = () => {button.dataset.mode = kit.mode; button.textContent = String(kit.value('${knob}'));}; update(); const value = kit.on('${knob}', update); const mode = kit.onMode(update); return () => {value(); mode();};}});\n`;
    await page.evaluate(async code => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      const result = await k.pod!.runForYou(
        "cat > src/parts/wave.ts <<'DEN_KIT_CHECK'\n" + code + 'DEN_KIT_CHECK\n',
      );
      if (result.result.exitCode !== 0) throw new Error('Code part edit failed.');
    }, code);
    await page.waitForFunction(old => !old.isConnected, previous);
    await previous.dispose();
    await page.waitForSelector(`[data-element=${partId}] [data-code-state=ready]`);
    console.log(JSON.stringify({ codePart: 'rebuilt', oldFrame: 'removed' }));
    await inspectPart(partId, 'wave', p => p.value !== null);
    await page.evaluate(knob => {
      const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit;
      k.commit([{ op: 'setValue', node: knob, port: 'value', value: 600 }]);
    }, knob);
    await inspectPart(partId, 'wave', p => p.value === '600');
    await page.click('[data-testid=plugin-play]');
    await inspectPart(partId, 'wave', p => p.mode === 'play');
    await page.locator(`[data-element=${partId}] iframe`).click();
    // The bound input owns the value. The code part must see the same change through the knob.
    await page.waitForFunction(
      () => Math.abs(Number(window.__kit.doc.value.nodes.cut1?.values.hz) - 200) < 0.01,
    );
    await inspectPart(partId, 'wave', p => p.value === '200');
    console.log(JSON.stringify({ codePartKnob: 'both directions passed' }));
    await page.screenshot({ path: join(profile, 'pod-check.png') });
  }
  if (liveProject) {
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
  await closeWindow();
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
  if (liveProject) {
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
    await checkProjectDisk(reopened);
    console.log(JSON.stringify({ podDiskCheck }));
    assert.equal(podDiskCheck.persistent, true);
    assert.equal(podDiskCheck.packagesReused, true);
    if (checkPod) {
      const switched = await reopened.evaluate(async marker => {
        const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        const first = k.doc.value.id;
        k.loadStarter('bass');
        const second = k.doc.value.id;
        const other = await k.pod!.ensure();
        const isolated = await other.run('test ! -e .den-kit-electron-check', { cwd: other.home });
        k.undo();
        const back = await k.pod!.ensure();
        const read = await back.run('cat .den-kit-electron-check', { cwd: back.home });
        return {
          second,
          isolated: first !== second && isolated.exitCode === 0,
          restored:
            k.doc.value.id === first && read.exitCode === 0 && read.output.trim() === marker,
        };
      }, diskMarker);
      const { second, ...result } = switched;
      console.log(JSON.stringify({ switched: result }));
      assert.deepEqual(result, { isolated: true, restored: true });
      // The second disk must exist while redo is possible. Only the next launch may remove it.
      assert.ok(
        await reopened.evaluate(id => localStorage.getItem('den-kit:project-disk:' + id), second),
      );
      await closeWindow();
      app = await launch();
      const clean = await app.firstWindow();
      await clean.waitForFunction(
        id =>
          !!(window as unknown as { __kit?: unknown }).__kit &&
          !localStorage.getItem('den-kit:project-disk:' + id),
        second,
        { timeout: STEP_TIMEOUT },
      );
      const kept = await clean.evaluate(async marker => {
        const k = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        const host = await k.pod!.ensure();
        const read = await host.run('cat .den-kit-electron-check', { cwd: host.home });
        return { id: k.doc.value.id, marker: read.exitCode === 0 && read.output.trim() === marker };
      }, diskMarker);
      assert.deepEqual(kept, { id: saved, marker: true });
      await checkProjectDisk(clean, second);
    }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ persistence: 'passed' }));
  if (canOpenFiles) {
    await app.close();
    await checkOpening({ app: packagedApp, env: profileEnv, launch, folder: profile });
  } else if (packaged) console.log('Quit den-kit to check opening work files too.');
  writeFileSync(
    join(profile, 'report.json'),
    JSON.stringify(
      {
        facts,
        checkPod,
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
}

try {
  await checkDesktop();
} finally {
  await app.close();
}
