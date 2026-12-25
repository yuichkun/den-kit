// Desktop update check: an installed older den-kit finds, downloads and installs two newer versions through the
// real updater, the first when den-kit quits normally (without reopening it) and the second through Restart now, and
// keeps the work and settings. Windows also tests a publisher-pinned app rejecting an unsigned update. On a Mac the
// older den-kit declares no work files, and the updated one declares them and opens the ones macOS hands it. On
// Windows, Explorer offers only the updated one for them, which opens them, and forgets it once it is uninstalled.
// It builds the versions locally and serves them from 127.0.0.1, so no release is published and
// the person's own den-kit profile is never used. Squirrel.Mac installs only signed updates, so a
// Developer ID Application identity must be available for the Mac check. Windows uses per-user NSIS test packages. Run `vp run desktop:build` first.
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { randomUUID } from 'node:crypto';
import { Arch, build as packageApp, Platform } from 'electron-builder';
import { packagedLayout } from './desktop-paths.ts';
import { windowsTestConfig } from './package-desktop.ts';
import { appDirectory, checkWindowsArtifacts } from './check-desktop-artifacts.ts';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { parseVersion } from './release-version.ts';
import type { MacArch } from './mac-arch.ts';
import { waitForShell } from './desktop-shell.ts';
import { denKitRunning, listProcesses } from './clean-desktop.ts';
import { checkOpening, inExplorer, offers } from './desktop-open.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const stagedPackage = join(root, '.desktop-build/app/package.json');
const windows = process.platform === 'win32';
if (!windows && process.platform !== 'darwin')
  throw new Error('The update check runs on Windows and macOS.');
if (!existsSync(stagedPackage)) throw new Error('Run vp run desktop:build first.');
if (denKitRunning(listProcesses()))
  throw new Error('Quit den-kit first: the update check shares its updater caches.');
const arch: MacArch = !windows && process.arch === 'arm64' ? 'arm64' : 'x64';
// electron-updater and Squirrel.Mac keep their state in ~/Library/Caches; remove only what this check creates there.
const testName = `den-kit-test-${randomUUID()}`;
const createdCaches = windows
  ? [join(process.env.LOCALAPPDATA!, testName + '-updater')]
  : ['den-kit-updater', 'com.escentier.den-kit', 'com.escentier.den-kit.ShipIt']
      .map(name => join(homedir(), 'Library/Caches', name))
      .filter(path => !existsSync(path));
const staged = readFileSync(stagedPackage, 'utf8');
const older = JSON.parse(staged).version as string;
const parts = parseVersion(older);
if (!parts) throw new Error(`The staged version ${older} is not a plain release version.`);
const [second, third, fourth] = [1, 2, 3].map(n => `${parts[0]}.${parts[1]}.${parts[2] + n}`);
const versions = windows ? [older, second, third, fourth] : [older, second, third];
const work = mkdtempSync(join(tmpdir(), 'den-kit-update-check-'));
const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer()
      .on('error', fail)
      .listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.close(error => (error ? fail(error) : done(port)));
      });
  });

async function build(version: string, output: string) {
  if (windows) {
    // The first two installers accept unsigned updates. The third requires a known publisher
    // on subsequent installs, just as the Azure-signed app does. No certificate is trusted here.
    const publisher = version === third ? 'den-kit test publisher' : undefined;
    const config = windowsTestConfig(testName, publisher);
    await packageApp({
      targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
      config: {
        extends: './electron-builder.yml',
        ...config,
        // The older installer registers no work files.
        nsis: { ...config.nsis, include: version === older ? null : undefined },
        directories: { output },
        extraMetadata: { ...config.extraMetadata, version },
      },
      publish: 'never',
    });
    checkWindowsArtifacts(output, version, { kind: 'test', publisher });
    return;
  }
  writeFileSync(stagedPackage, JSON.stringify({ ...JSON.parse(staged), version }, null, 2));
  const opensNoFiles = join(work, 'opens-no-files.json');
  writeFileSync(
    opensNoFiles,
    JSON.stringify({
      extends: './electron-builder.yml',
      mac: { extendInfo: { CFBundleDocumentTypes: null } },
    }),
  );
  execFileSync(
    join(root, 'node_modules/.bin/electron-builder'),
    [
      '--config',
      version === older ? opensNoFiles : 'electron-builder.yml',
      '--mac',
      'zip',
      `--${arch}`,
      '--publish',
      'never',
      `-c.directories.output=${output}`,
    ],
    { cwd: root, stdio: 'inherit' },
  );
}
const bundleVersion = (app: string) =>
  windows
    ? execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$v = (Get-Item -LiteralPath $env:CHECK_FILE -ErrorAction SilentlyContinue).VersionInfo; if ($v) { '{0}.{1}.{2}' -f $v.ProductMajorPart,$v.ProductMinorPart,$v.ProductBuildPart }",
        ],
        { env: { ...process.env, CHECK_FILE: packagedLayout(app).executable }, encoding: 'utf8' },
      ).trim()
    : execFileSync(
        '/usr/libexec/PlistBuddy',
        ['-c', 'Print :CFBundleShortVersionString', join(app, 'Contents/Info.plist')],
        { encoding: 'utf8' },
      ).trim();
/** Whether this Mac app declares work files as documents that it opens. */
const declaresWorkFiles = (app: string) => {
  try {
    const extension = execFileSync(
      '/usr/libexec/PlistBuddy',
      [
        '-c',
        'Print :CFBundleDocumentTypes:0:CFBundleTypeExtensions:0',
        join(app, 'Contents/Info.plist'),
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return extension.trim() === 'denkit';
  } catch {
    return false;
  }
};

const app = windows ? join(work, 'installed') : join(work, 'installed', 'den-kit.app');
let server: ReturnType<typeof createHttpServer> | undefined;
let running: ElectronApplication | undefined;
let windowsInstalled = false;
const requests: string[] = [];
// The app's own output, printed only when the check fails.
const output: string[] = [];
const step = (text: string) => console.error(`Update check: ${text}`);
/** Runs the NSIS uninstaller of the test app, which leaves itself behind. */
function uninstall() {
  const uninstallers = readdirSync(app).filter(name => /^Uninstall .+\.exe$/i.test(name));
  if (!windowsInstalled && !uninstallers.length) return;
  assert.equal(
    uninstallers.length,
    1,
    'Expected the installed test app to contain one NSIS uninstaller.',
  );
  execFileSync(join(app, uninstallers[0]), ['/S', `_?=${app}`], { stdio: 'inherit' });
}
try {
  step(`building ${versions.join(', ')} for ${arch}`);
  for (const version of versions) await build(version, join(work, version));
  writeFileSync(stagedPackage, staged);
  const feed = join(work, 'feed');
  const serve = (version: string) => {
    rmSync(feed, { recursive: true, force: true });
    mkdirSync(feed);
    for (const name of readdirSync(join(work, version)).filter(n =>
      windows
        ? n === 'latest.yml' || /\.exe(\.blockmap)?$/.test(n)
        : n === 'latest-mac.yml' || /\.zip(\.blockmap)?$/.test(n),
    ))
      copyFileSync(join(work, version, name), join(feed, name));
  };
  // An installed copy outside the build output, as a person would have it (ditto keeps the signature intact).
  if (windows) {
    execFileSync(join(work, older, `den-kit-${older}-win-x64.exe`), ['/S', `/D=${app}`], {
      stdio: 'inherit',
    });
    windowsInstalled = true;
  } else {
    mkdirSync(join(work, 'installed'));
    execFileSync('ditto', [join(work, older, appDirectory(arch), 'den-kit.app'), app]);
    for (const bundle of [
      app,
      ...[second, third].map(version => join(work, version, appDirectory(arch), 'den-kit.app')),
    ])
      execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
  }
  assert.equal(bundleVersion(app), older);
  if (windows && (process.argv.includes('--real') || process.env.KIT_DESKTOP_LIVE === 'true')) {
    step('checking the live workspace in the installed app');
    for (const extra of [[], ['--delay']]) {
      execFileSync(
        process.execPath,
        [join(root, 'scripts/check-desktop.ts'), '--app', app, '--real', ...extra],
        { stdio: 'inherit' },
      );
    }
  }

  server = createHttpServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(1));
    requests.push(name);
    const file = resolve(feed, name);
    if (!name || name !== basename(name) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200).end(readFileSync(file));
  });
  const feedPort = await new Promise<number>(done =>
    server!.listen(0, '127.0.0.1', () => done((server!.address() as { port: number }).port)),
  );
  const profileEnv = {
    KIT_DESKTOP_USER_DATA: join(work, 'profile'),
    KIT_DESKTOP_CHECK_PORT: String(await freePort()),
    KIT_DESKTOP_UPDATE_URL: `http://127.0.0.1:${feedPort}/`,
  };
  const env = { ...process.env, ...profileEnv };
  // Only synthetic credentials in the test profile. No requests go to a provider.
  const aiDirectory = join(env.KIT_DESKTOP_USER_DATA, 'ai');
  mkdirSync(aiDirectory, { recursive: true });
  const connections = join(aiDirectory, 'connections.json');
  const accounts = join(aiDirectory, 'accounts.json');
  const account = {
    label: 'Example account',
    subject: 'example',
    client: 'example-client',
    owner: randomUUID(),
    tokens: {
      access: 'test-access',
      refresh: 'test-refresh',
      idToken: 'test-id',
      expires: Date.now() + 3600000,
    },
  };
  const registration = JSON.stringify({
    host: 'urn:uuid:' + randomUUID(),
    active: account.client,
    profiles: [account],
  });
  const apiKey = 'test-api-key';
  const credentials = [registration, apiKey];
  let sealed = credentials.map(text => Buffer.from(text).toString('base64'));
  if (windows) {
    // Seal with the installed build's actual Windows storage before the first update.
    running = await electron.launch({
      executablePath: packagedLayout(app).executable,
      env: { ...env, KIT_DESKTOP_UPDATE_URL: '' },
      timeout: 60000,
    });
    const first = await running.firstWindow();
    await first.waitForFunction(
      () => !!(window as unknown as { __kit?: unknown }).__kit,
      undefined,
      { timeout: 60000 },
    );
    sealed = await running.evaluate(
      async ({ safeStorage }, values) =>
        Promise.all(
          values.map(async value =>
            (await safeStorage.encryptStringAsync(value)).toString('base64'),
          ),
        ),
      credentials,
    );
    await running.close();
    running = undefined;
  }
  const settings = { model: 'gpt-5', effort: 'high', speed: '' };
  const catalog = [{ id: settings.model, name: 'Fixture', images: true, contextWindow: 128000 }];
  const routes = JSON.stringify({
    using: 'openai',
    enabled: {
      plan: { settings, catalog, accountLabel: account.label, owner: account.owner },
      openai: { settings, catalog, sealed: sealed[1], owner: randomUUID() },
    },
  });
  writeFileSync(connections, routes);
  writeFileSync(accounts, JSON.stringify(sealed[0]));
  const verifyProfile = async (instance: ElectronApplication, page: Page) => {
    assert.equal(readFileSync(connections, 'utf8'), routes);
    const stored = [
      JSON.parse(readFileSync(accounts, 'utf8')),
      JSON.parse(readFileSync(connections, 'utf8')).enabled.openai.sealed,
    ];
    assert.deepEqual(stored, sealed);
    if (windows) {
      assert.deepEqual(
        await instance.evaluate(
          async ({ safeStorage }, values) =>
            Promise.all(
              values.map(
                async value =>
                  (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result,
              ),
            ),
          stored,
        ),
        credentials,
      );
    }
    await page.waitForFunction(
      () => {
        const kit = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
          .__kit;
        return kit.bridge?.state.value.connection === 'online';
      },
      undefined,
      { timeout: 60000 },
    );
    const selected = await page.evaluate(async () => {
      const bridge = (window as unknown as { __kit: import('../src/editor/session.ts').KitSession })
        .__kit.bridge!;
      return {
        using: (await (bridge.access as import('../src/host/index.ts').AIAccess).info()).using,
        settings: (await bridge.settings.info())?.settings,
      };
    });
    assert.deepEqual(selected, { using: 'openai', settings });
  };
  const launch = async (files: string[] = []) => {
    const launched = (running = await electron.launch({
      executablePath: packagedLayout(app).executable,
      args: files,
      env,
      timeout: 60000,
    }));
    launched.on('console', message => output.push(message.text()));
    for (const stream of [launched.process().stdout, launched.process().stderr])
      stream?.on('data', data => output.push(String(data)));
    const page = await launched.firstWindow();
    await page.waitForFunction(
      () => !!(window as unknown as { __kit?: unknown }).__kit,
      undefined,
      { timeout: 60000 },
    );
    // den-kit asks about a file over the start overlay.
    const start = page.getByTestId('start-overlay');
    if (!files.length && (await start.isVisible())) await start.click();
    return { launched, page };
  };
  const readWork = (page: Page) =>
    page.evaluate(() => JSON.parse(JSON.stringify(window.__kit.doc.value)));
  const appState = (page: Page) =>
    page.evaluate(async () => ({
      version: (await window.denKitShell!.info()).version,
      name: window.__kit.doc.value.name,
    }));
  const untilStaged = async (page: Page, version: string) => {
    const { update } = await waitForShell(
      page,
      info => ['ready', 'error', 'move'].includes(info.update.state),
      { timeout: 300000, interval: 1000 },
    );
    assert.deepEqual(update, { state: 'ready', version });
    await page.locator('[data-testid=desktop-update-ready]').waitFor({ timeout: 10000 });
  };
  const installed = async (version: string) => {
    const deadline = Date.now() + 120000;
    while (bundleVersion(app) !== version && Date.now() < deadline)
      await new Promise(r => setTimeout(r, 1000));
    assert.equal(
      bundleVersion(app),
      version,
      `The updater did not install ${version} after den-kit quit.`,
    );
    if (!windows) execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  };
  const exitOf = (launched: ElectronApplication) =>
    new Promise<void>(done => launched.process().once('exit', () => done()));

  // 1. An ordinary quit installs the staged update and leaves den-kit closed.
  serve(second);
  step(`installed ${older}; serving ${second} from 127.0.0.1`);
  let { launched, page } = await launch();
  const workFile = join(work, 'work.denkit');
  writeFileSync(workFile, '');
  const opensWorkFiles = () =>
    windows ? offers(packagedLayout(app), workFile) : declaresWorkFiles(app);
  assert.ok(!opensWorkFiles(), `${older} must not open work files yet.`);
  const explorerBefore = windows ? inExplorer(workFile) : undefined;
  await verifyProfile(launched, page);
  if (await page.getByTestId('start-screen').isVisible())
    await page
      .getByTestId('start-screen')
      .getByRole('button', { name: 'Bass', exact: true })
      .click();
  await page.getByTestId('patch-name').fill('Update check work');
  await page.getByTestId('patch-name').press('Tab');
  // A name alone could survive a broken migration that lost the actual instrument.
  await page.evaluate(() => {
    const change = window.__kit.commit([
      { op: 'addNode', node: { id: 'savedknob', type: 'ui.knob', values: { value: 0.375 } } },
    ]);
    if (!change.ok) throw Error(change.error?.message);
  });
  const instrument = await readWork(page);
  assert.equal(instrument.name, 'Update check work');
  assert.equal(instrument.nodes.savedknob.values.value, 0.375);
  assert.ok(Object.keys(instrument.edges).length > 0);
  await page.getByTestId('desktop-settings-open').click();
  await page.getByTestId('settings-look').click();
  const theme = page.getByTestId('settings-theme');
  const selectedTheme = await theme
    .locator('[aria-checked=false]')
    .first()
    .getAttribute('data-value');
  assert.ok(selectedTheme);
  await theme.locator(`[data-value="${selectedTheme}"]`).click();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await untilStaged(page, second);
  step(`${second} is staged; quitting den-kit normally`);
  let exited = exitOf(launched);
  await launched
    .evaluate(({ app: electronApp }) => {
      electronApp.quit();
    })
    .catch(() => undefined);
  await exited;
  running = undefined;
  await installed(second);
  // Squirrel.Mac reopens den-kit only when Restart now asks it to. ps may show the path under /private/var.
  await new Promise(r => setTimeout(r, 10000));
  assert.ok(
    windows
      ? !denKitRunning(listProcesses())
      : !listProcesses().includes(`${basename(work)}/installed/den-kit.app/Contents/MacOS/den-kit`),
    'den-kit reopened after an ordinary quit.',
  );

  // 2. Restart now installs the next update. Isolated checks do not reopen den-kit, so nothing runs outside this profile.
  serve(third);
  step(`installed ${second} on quit; serving ${third}`);
  ({ launched, page } = await launch());
  await verifyProfile(launched, page);
  assert.deepEqual(await appState(page), { version: second, name: 'Update check work' });
  assert.deepEqual(await readWork(page), instrument);
  await untilStaged(page, third);
  step(`${third} is staged; installing with Restart now`);
  exited = exitOf(launched);
  await page.getByTestId('desktop-update-ready').click();
  await page.getByTestId('desktop-update-install').click();
  await exited;
  running = undefined;
  await installed(third);

  step(`installed ${third}; reopening`);
  if (windows) serve(fourth);
  ({ launched, page } = await launch());
  await verifyProfile(launched, page);
  assert.deepEqual(await readWork(page), instrument);
  const after = await appState(page);
  await page.getByTestId('desktop-settings-open').click();
  await page.getByTestId('settings-look').click();
  assert.equal(
    await page
      .getByTestId('settings-theme')
      .locator('[aria-checked=true]')
      .getAttribute('data-value'),
    selectedTheme,
  );
  if (windows) {
    step(`checking rejection of unsigned ${fourth}`);
    const { update } = await waitForShell(
      page,
      info => ['ready', 'error'].includes(info.update.state),
      { timeout: 300000, interval: 1000 },
    );
    assert.equal(update.state, 'error');
    assert.ok(requests.includes(`den-kit-${fourth}-win-x64.exe`));
    assert.match(output.join(''), /not signed by the application owner/);
    assert.equal(await page.getByTestId('desktop-update-install').count(), 0);
  }
  await launched.close();
  running = undefined;
  assert.ok(opensWorkFiles(), `${third} must open work files.`);
  step(`opening work files with ${third}`);
  await checkOpening({
    app: packagedLayout(app),
    env: profileEnv,
    launch: async files => (await launch(files)).launched,
    folder: work,
    installed: true,
  });
  assert.equal(readFileSync(connections, 'utf8'), routes);
  assert.equal(bundleVersion(app), third);
  assert.deepEqual(after, { version: third, name: 'Update check work' });
  assert.equal(JSON.parse(readFileSync(accounts, 'utf8')), sealed[0]);
  if (explorerBefore) {
    assert.equal(
      inExplorer(workFile).command,
      explorerBefore.command || `"${packagedLayout(app).executable}" "%1"`,
      'A double-click must start the app that opened work files before, or else den-kit.',
    );
    step(`uninstalling ${third}`);
    uninstall();
    rmSync(app, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    assert.deepEqual(
      inExplorer(workFile),
      explorerBefore,
      'Explorer still has den-kit for work files.',
    );
  }
  console.log(
    JSON.stringify({
      arch,
      quit: `${older} → ${second}`,
      restartNow: `${second} → ${third}`,
      reopenedAfterQuit: false,
      settings: 'theme, model, account and key preserved',
      served: [...new Set(requests)],
      work: 'kept after both installs',
      workFiles: `${windows ? 'offered' : 'declared'} only after the update, and opened`,
      rejectedUnsignedUpdate: windows ? fourth : undefined,
    }),
  );
} catch (error) {
  if (output.length)
    console.error(`den-kit output:\n${output.join('').split('\n').slice(-60).join('\n')}`);
  throw error;
} finally {
  // Close the app before removing its profile, so a failure is reported instead of a cleanup error.
  await running?.close().catch(() => undefined);
  writeFileSync(stagedPackage, staged);
  server?.close();
  if (windows && existsSync(app)) uninstall();
  for (const path of createdCaches) rmSync(path, { recursive: true, force: true });
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch (error) {
    console.error(
      `Could not remove ${work}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
