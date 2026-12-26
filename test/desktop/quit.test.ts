// The desktop app's main process and preload, with a small page that saves through the real host.
import { after, before, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright';
import { FileStorage } from '../../desktop/storage.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'den-kit-quit-test-'));

before(async () => {
  await build({
    entryPoints: { main: join(root, 'desktop/main.ts'), preload: join(root, 'desktop/preload.ts') },
    outdir: dir,
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
    target: 'node24',
    logLevel: 'error',
  });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'den-kit',
      version: '0.0.0',
      denKitAppName: 'den-kit',
      main: 'start.cjs',
    }),
  );
  writeFileSync(
    join(dir, 'start.cjs'),
    `const { app, BrowserWindow, dialog } = require('electron');
    app.setActivationPolicy?.('prohibited');
    BrowserWindow.prototype.show = () => {};
    dialog.showErrorBox = dialog.showMessageBox = () => app.exit(2);
    require('./main.cjs');`,
  );
  mkdirSync(join(dir, 'renderer'));
  writeFileSync(join(dir, 'renderer/desktop.html'), '<!doctype html><title>Ready</title>');
});
after(() => rmSync(dir, { recursive: true, force: true }));

async function open(t: TestContext, draft = false, lateEdit = false) {
  const profile = mkdtempSync(join(dir, 'profile-'));
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  const kit = await electron.launch({
    args: [dir],
    env: { ...process.env, KIT_DESKTOP_USER_DATA: profile, KIT_DESKTOP_CHECK_PORT: String(port) },
  });
  const child = kit.process();
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await exit;
  });
  const page = await kit.firstWindow();
  await page.waitForFunction(() => document.title === 'Ready');
  await page.evaluate(
    ({ draft, lateEdit }) => {
      const write = (key: string, value: string) =>
        window.denKitShell!.storage({ op: 'write', key, value });
      let saved = false;
      const save = async () => {
        await write('work', 'edited');
        saved = true;
      };
      Object.assign(window, {
        __denKitBeforeQuit: async () => {
          if (draft && !(await window.denKitShell!.discardCodeOnQuit())) {
            document.title = 'Keep editing';
            return false;
          }
          if (!lateEdit) await save();
          return true;
        },
        __denKitAfterQuit: async (discard: boolean) => {
          if (lateEdit && !discard) {
            try {
              await save();
            } catch {
              return false;
            }
          }
          if (!saved && !discard) return false;
          await write('cleanup', saved ? 'saved' : 'discarded');
          return true;
        },
      });
    },
    { draft, lateEdit },
  );
  const storage = join(profile, 'storage');
  return { kit, page, exit, storage, records: new FileStorage(storage) };
}

it('closing the window waits for the save before cleanup', { timeout: 25000 }, async t => {
  const { kit, exit, records } = await open(t);
  await kit.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  assert.deepEqual(await exit, [0, null]);
  assert.equal(records.read('work'), 'edited');
  assert.equal(records.read('cleanup'), 'saved');
});

for (const lateEdit of [false, true])
  it(
    `asks about the draft and can still cancel when the ${lateEdit ? 'late' : 'first'} write fails`,
    { timeout: 25000 },
    async t => {
      const { kit, page, exit, storage, records } = await open(t, true, lateEdit);
      const quit = (...answers: number[]) =>
        kit.evaluate(
          ({ app, dialog }, answers) =>
            new Promise<Electron.MessageBoxOptions[]>(resolve => {
              const questions: Electron.MessageBoxOptions[] = [];
              dialog.showMessageBox = async (...args: unknown[]) => {
                questions.push(args.at(-1) as Electron.MessageBoxOptions);
                if (questions.length === answers.length) {
                  const win = args[0] as Electron.BrowserWindow;
                  if (answers.at(-1) === 0) {
                    // Wait until main has allowed input again before trying to quit a second time.
                    const poll = () => {
                      if (win.isEnabled()) resolve(questions);
                      else setTimeout(poll, 10);
                    };
                    setImmediate(poll);
                  } else resolve(questions);
                }
                return { response: answers[questions.length - 1], checkboxChecked: false };
              };
              app.quit();
            }),
          answers,
        );
      const cancel = 0,
        quitAnyway = 1;
      const [draft] = await quit(cancel);
      assert.match(draft.message, /Discard the code/);
      await page.waitForFunction(() => document.title === 'Keep editing');
      assert.equal(records.read('work'), null);
      assert.equal(records.read('cleanup'), null);

      // Prevent the next write without filling a disk or changing permissions.
      await page.evaluate(() =>
        window.denKitShell!.storage({ op: 'write', key: 'work', value: 'original' }),
      );
      mkdirSync(join(storage, 'records', 'work.txt.tmp'));
      const [again, failure] = await quit(quitAnyway, cancel);
      assert.deepEqual(again, draft);
      assert.match(failure.message, /could not save/);
      for (const question of [draft, failure]) {
        assert.deepEqual(question.buttons, ['Cancel', 'Quit Anyway']);
        assert.equal(question.cancelId, 0);
        assert.equal(question.defaultId, 0);
      }
      assert.equal(await page.evaluate(async () => (await fetch('/')).ok), true);
      assert.equal(records.read('cleanup'), null);
      assert.deepEqual(await quit(quitAnyway, quitAnyway), [draft, failure]);
      assert.deepEqual(await exit, [0, null]);
      assert.equal(records.read('work'), 'original');
      assert.equal(records.read('cleanup'), 'discarded');
    },
  );

it('closing a crashed page exits promptly', { timeout: 25000 }, async t => {
  const { kit, exit } = await open(t);
  await kit.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    await new Promise<void>(resolve => {
      win.webContents.once('render-process-gone', () => resolve());
      win.webContents.forcefullyCrashRenderer();
    });
    win.close();
  });
  assert.deepEqual(await exit, [1, null]);
});

for (const crash of [true, false]) {
  const when = crash ? 'as soon as the page crashes' : 'after 30 seconds';
  it(`Quit stops waiting for a stuck page ${when}`, { timeout: crash ? 25000 : 50000 }, async t => {
    const { kit, page, exit } = await open(t);
    // Pause the page without a busy loop.
    const session = await page.context().newCDPSession(page);
    await session.send('Debugger.enable');
    await new Promise<void>((resolve, reject) => {
      session.once('Debugger.paused', () => resolve());
      void page.evaluate('debugger').catch(reject);
    });
    const start = performance.now();
    await kit.evaluate(({ app }) => app.quit());
    if (crash)
      await kit.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(),
      );
    assert.deepEqual(await exit, [1, null]);
    if (!crash) assert.ok(performance.now() - start >= 29000);
  });
}
