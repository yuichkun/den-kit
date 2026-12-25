// Opens work files with the packaged app as the system does for a double-click, while den-kit runs and while it is
// closed: macOS hands a file to the app through Launch Services, and Windows starts den-kit.exe with its path.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type ElectronApplication, type Locator, type Page } from 'playwright';
import { emptyDocument } from '../src/work/schema.ts';
import { writeWorkFile } from '../src/work/work-file.ts';
import { listProcesses } from './clean-desktop.ts';
import type { PackagedApp } from './desktop-paths.ts';

const mac = process.platform === 'darwin';
const TIMEOUT = 60000;

/** Has macOS open this app, with a file or without one, whatever app the person opens such files with. */
const macOpen = (
  app: string,
  env: Record<string, string>,
  files: string[] = [],
  args: string[] = [],
) =>
  execFileSync('/usr/bin/open', [
    ...Object.entries(env).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
    '-a',
    app,
    ...files,
    ...(args.length ? ['--args', ...args] : []),
  ]);

const FINDER = `
ObjC.import('AppKit');
function run([file]) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const apps = workspace.URLsForApplicationsToOpenURL($.NSURL.fileURLWithPath(file));
  const sizes = ObjC.unwrap($.NSBitmapImageRep.imageRepsWithData(workspace.iconForFile(file).TIFFRepresentation));
  const icon = sizes.find(size => size.pixelsWide == 128) ?? sizes[0];
  const png = icon.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
  return JSON.stringify({
    apps: ObjC.deepUnwrap(apps.valueForKey('path')),
    icon: 'data:image/png;base64,' + ObjC.unwrap(png.base64EncodedStringWithOptions(0)),
  });
}`;
/**
 * The file as macOS reports it: the apps in Finder's Open With, and the icon. Finder itself can still draw another
 * icon: the one it drew before den-kit could open such files, until Finder starts again, or a generic one while
 * macOS prefers another den-kit that declares no work files.
 */
const inFinder = (file: string): { apps: string[]; icon: string } =>
  JSON.parse(
    execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', FINDER, file], {
      encoding: 'utf8',
    }),
  );
const EXPLORER = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -ReferencedAssemblies System.Drawing -Path $env:CHECK_EXPLORER
$file = $env:CHECK_FILE
@{
  apps = [Explorer]::Apps($file)
  icon = [Explorer]::Icon($file)
  command = [Explorer]::Command($file)
  type = [Explorer]::TypeName($file)
} | ConvertTo-Json -Compress`;
/** The file as Explorer has it: the apps in its Open With, the icon, what a double-click runs, and its type's name. */
export const inExplorer = (
  file: string,
): { apps: string[]; icon: string; command: string; type: string } =>
  JSON.parse(
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', EXPLORER], {
      env: {
        ...process.env,
        CHECK_EXPLORER: fileURLToPath(new URL('explorer.cs', import.meta.url)),
        CHECK_FILE: file,
      },
      encoding: 'utf8',
    }),
  );
const inSystem = mac ? inFinder : inExplorer;
/**
 * Whether Finder or Explorer has this app in the file's Open With. One folder can have two paths: /var and
 * /private/var on a Mac, and a short one such as C:\Users\RUNNER~1 on Windows.
 */
export function offers(app: PackagedApp, file: string): boolean {
  const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
  return inSystem(file).apps.some(path => real(path) === real(mac ? app.app : app.executable));
}

/** den-kit's page, once den-kit has opened the person's work. */
async function ready(page: Page): Promise<Page> {
  page.setDefaultTimeout(TIMEOUT);
  await page.waitForFunction(() => !!(window as unknown as { __kit?: unknown }).__kit);
  return page;
}
const workName = (page: Page) => page.evaluate(() => window.__kit.doc.value.name);
/** den-kit's question about a file, which names the file and the work it would replace. */
async function question(page: Page, file: string, work: string): Promise<Locator> {
  const asked = page.getByTestId('open-dialog');
  await asked.waitFor();
  assert.deepEqual(
    await asked.locator('h2, p').evaluateAll(lines => lines.map(line => line.textContent!.trim())),
    [`Open ${file}?`, `This will replace “${work}” and its autosave.`],
  );
  return asked;
}

/**
 * `launch` starts the closed app on an isolated profile, which `env` names. The work files go to `folder`. Explorer
 * offers the app only once it is `installed`.
 */
export async function checkOpening({
  app,
  env,
  launch,
  folder,
  installed = false,
}: {
  app: PackagedApp;
  env: Record<string, string>;
  launch: (files?: string[]) => Promise<ElectronApplication>;
  folder: string;
  installed?: boolean;
}) {
  const files = join(folder, '作品 の フォルダ');
  mkdirSync(files, { recursive: true });
  const write = async (work: string, name: string) => {
    const path = join(files, name);
    writeFileSync(path, (await writeWorkFile(emptyDocument(work), async () => null)).bytes);
    return { name, path };
  };
  const glass = await write('Glass', 'グラス の 音.denkit');
  const drums = await write('Drums', 'Drums.denkit');

  // While den-kit runs, it asks about the first file, names the second in a notice, and never opens that one.
  const open = (path: string) =>
    mac
      ? macOpen(app.app, env, [path])
      : spawn(app.executable, [path], { env: { ...process.env, ...env }, stdio: 'ignore' });
  const running = await launch();
  try {
    const page = await ready(await running.firstWindow());
    const before = await workName(page);
    assert.equal(await page.getByRole('dialog').count(), 0);
    open(glass.path);
    const asked = await question(page, glass.name, before);
    open(drums.path);
    await asked
      .getByRole('status')
      .filter({ hasText: `${drums.name} wasn’t opened. Please try again.` })
      .waitFor();
    assert.equal(await workName(page), before);
    await asked.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForFunction(() => window.__kit.doc.value.name === 'Glass');
    await asked.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('dialog').count(), 0);
  } finally {
    await running.close();
  }

  // The file that starts den-kit is asked about once den-kit has opened the work saved before.
  const started = mac ? await startedByMac() : await startedWith(await launch([drums.path]));
  try {
    const page = await ready(started.page);
    const asked = await question(page, drums.name, 'Glass');
    await page.keyboard.press('Escape');
    await asked.waitFor({ state: 'detached' });
    assert.equal(await workName(page), 'Glass');
  } finally {
    await started.close();
  }
  // macOS leaves an app that is in the temporary folder out of a file's Open With, so what Finder offers is
  // checked only for an app outside it, and what Explorer offers only for an installed one.
  if (mac ? !realpathSync(app.app).startsWith(realpathSync(tmpdir()) + sep) : installed) {
    const [archive, unknown] = ['archive.zip', 'file.den-kit-unknown'].map(name => {
      const path = join(files, name);
      writeFileSync(path, '');
      return path;
    });
    const workFile = inSystem(drums.path);
    // A browser shows the icon when its data: address is opened there.
    console.log(JSON.stringify({ workFile }));
    assert.ok(offers(app, drums.path), 'The system does not open .denkit files with den-kit.');
    assert.ok(!offers(app, archive!), 'The system must not open .zip files with den-kit.');
    assert.notEqual(
      workFile.icon,
      inSystem(unknown!).icon,
      '.denkit files have no icon of their own.',
    );
  }
  console.log(JSON.stringify({ openedBySystem: ['while running', 'from closed'] }));

  async function startedWith(launched: ElectronApplication) {
    return { page: await launched.firstWindow(), close: () => launched.close() };
  }
  /** macOS starts the app itself here, so the check reaches it through a debugging port. */
  async function startedByMac() {
    const debugging = `--remote-debugging-port=${Number(env.KIT_DESKTOP_CHECK_PORT) + 1}`;
    const close = async () => {
      for (const line of listProcesses().split('\n'))
        if (line.includes(`${app.executable} `) && line.includes(debugging))
          process.kill(Number.parseInt(line, 10));
    };
    macOpen(app.app, env, [drums.path], [debugging]);
    const end = Date.now() + TIMEOUT;
    for (;;)
      try {
        const browser = await chromium.connectOverCDP(
          `http://127.0.0.1:${debugging.split('=')[1]}`,
        );
        const context = browser.contexts()[0]!;
        return { page: context.pages()[0] ?? (await context.waitForEvent('page')), close };
      } catch (error) {
        if (Date.now() > end) {
          await close();
          throw error;
        }
        await new Promise(done => setTimeout(done, 500));
      }
  }
}
