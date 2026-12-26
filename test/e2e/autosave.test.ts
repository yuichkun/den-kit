// Only one window saves the work, even before a starter is chosen. Read the host's
// stored record before pagehide, which would otherwise hide a missed autosave or lose
// one still on its way.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { sha256 } from '../../src/work/files.ts';
import { catalog } from '../../src/sound/blocks/index.ts';
import { makeSaveRecord } from '../../src/work/persistence.ts';
import { starter } from '../../src/work/starters.ts';
import { readWorkFile } from '../../src/work/work-file.ts';
import { openKit, savedRecord, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ pod: true });
});
after(async () => {
  await h?.close();
});

it('keeps saved work intact when storage does not answer at startup and opens on reload', async () => {
  const page = await h.browser.newPage();
  try {
    await page.clock.install();
    const shell = nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } });
    await page.addInitScript({
      content: `${shell}
      const storage = window.denKitShell.storage;
      if (!sessionStorage.tried) {
        sessionStorage.tried = 'yes';
        window.denKitShell.storage = request => {
          if (request.op === 'keys') return new Promise(resolve => { window.finishKeys = resolve; });
          if (request.op === 'write') window.wroteRecord = true;
          return storage(request);
        };
      }`,
    });
    await page.goto(h.url + 'desktop.html?noStart', { waitUntil: 'commit' });
    await page.waitForFunction(() => !!(window as any).finishKeys);
    assert.ok(await page.getByRole('status').filter({ hasText: 'Opening your work' }).isVisible());
    await page.clock.fastForward(30_001);
    await page.getByRole('alert').filter({ hasText: 'Reload den-kit' }).waitFor();
    await page.evaluate(() => (window as any).finishKeys([]));
    await page.clock.fastForward(3000);
    assert.equal(await page.getByTestId('patch-name').count(), 0);
    assert.equal(await page.evaluate(() => (window as any).wroteRecord), undefined);
    await page.reload();
    await page.getByTestId('start-overlay').waitFor();
  } finally {
    await page.close();
  }
});

it('records the final export and recording outcomes before the desktop run ends', async () => {
  const { page, errors } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }),
  });
  try {
    await waitCompiled(page);
    await page.evaluate(async () => {
      const module = '/src/editor/usage/recorder.ts';
      const { Usage }: typeof import('../../src/editor/usage/recorder.ts') = await import(module);
      const fixture = (window as any).__desktopTest;
      fixture.records = [];
      const usage = new Usage({ record: (_, record) => fixture.records.push(record) }, null);
      usage.begin({
        id: crypto.randomUUID(),
        install: crypto.randomUUID(),
        began: null,
        off: [],
        lost: { dropped: 0, invalid: 0, off: 0 },
      });
      window.__kit.usage = usage;
      window.denKitShell!.saveFile = name =>
        new Promise(resolve => {
          if (name.endsWith('.wav')) fixture.finishAudio = () => resolve('failed');
          else fixture.finishExport = () => resolve('saved');
        });
    });
    await page.getByTestId('patch-menu').click();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.waitForFunction(() => !!(window as any).__desktopTest.finishExport);
    await page.getByTestId('rec-open').click();
    await page.getByTestId('rec-audio').click();
    await page.getByTestId('rec-start').click();
    await page.getByTestId('rec-stop').click();
    await page.waitForFunction(() => !!(window as any).__desktopTest.finishAudio);
    const records = await page.evaluate(async () => {
      const fixture = (window as any).__desktopTest;
      const closing = (window as any).__denKitBeforeQuit();
      fixture.finishExport();
      fixture.finishAudio();
      await closing;
      return fixture.records as import('../../src/host/usage.ts').UsageRecord[];
    });
    assert.equal(records.find(record => record.name === 'work.export')?.props?.ok, true);
    assert.equal(records.find(record => record.name === 'record.take')?.props?.result, 'failed');
    assert.equal(records.at(-1)?.name, 'app.stop');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('lets the person retry an autosave download after a stalled file read', async () => {
  const doc = starter('pad', catalog);
  const bytes = Uint8Array.of(1, 2, 3);
  doc.files['assets/example.bin'] = {
    bytes: bytes.length,
    type: 'application/octet-stream',
    hash: await sha256(bytes),
  };
  const raw = JSON.stringify(makeSaveRecord(doc));
  const { page, errors } = await openKit(h, {
    initScript: `localStorage.setItem('den-kit:editor:work:broken:1234', ${JSON.stringify(raw)});`,
  });
  try {
    await page.clock.install();
    await page.evaluate(bytes => {
      let first = true;
      window.__kit.assets.bytes = async () => {
        if (first) {
          first = false;
          await new Promise(() => {});
        }
        return bytes;
      };
    }, bytes);
    const menu = page.getByTestId('patch-menu');
    const copy = page.getByTestId('export-autosave').first();
    await menu.click();
    await copy.click();
    const busy = page.getByRole('status').filter({ hasText: 'Preparing autosave copy' });
    await busy.waitFor();
    await page.clock.fastForward(120_001);
    await page.getByRole('alert').filter({ hasText: 'copy timed out' }).waitFor();
    assert.equal(await busy.count(), 0);
    await menu.click();
    const [download] = await Promise.all([page.waitForEvent('download'), copy.click()]);
    assert.equal(download.suggestedFilename(), 'Autosave-1234.denkit');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('two simultaneous first launches share one autosave and leave it empty until a work opens', async () => {
  const context = await h.browser.newContext();
  try {
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all(
      pages.map(async page => {
        await page.goto(h.url);
        await page.locator('[data-testid=start-screen], [data-testid=work-refused]').waitFor();
      }),
    );
    const [a, b] = pages;
    const [owner, refused] = (await a.getByTestId('start-screen').isVisible()) ? [a, b] : [b, a];
    assert.ok(await owner.getByTestId('start-screen').isVisible());
    assert.ok(await refused.getByTestId('work-refused').isVisible());
    assert.doesNotMatch(await refused.getByTestId('work-refused').innerText(), /Bass/);
    assert.equal(await refused.getByTestId('patch-name').count(), 0);
    await owner.waitForTimeout(500);
    assert.equal(
      await owner.evaluate(() => (window as any).__kit.host.storage.read('den-kit:editor:work')),
      null,
    );
    await owner.close();
    await refused.reload();
    const start = refused.getByTestId('start-screen');
    await start.getByRole('button', { name: 'Pad', exact: true }).click();
    await start.waitFor({ state: 'detached' });
    await savedRecord(refused, 'den-kit:editor:work', 'Pad');
    await refused.reload();
    await refused.getByTestId('start-screen').waitFor({ state: 'detached' });
    assert.equal(await refused.getByTestId('patch-name').inputValue(), 'Pad');
  } finally {
    await context.close();
  }
});

it(
  'keeps a human edit while a code part continues setting a control',
  { timeout: 120000 },
  async () => {
    const { page, errors } = await openKit(h, {
      clearStorage: false,
      startScreen: true,
      start: false,
    });
    await page
      .getByTestId('start-screen')
      .getByRole('button', { name: 'Bass', exact: true })
      .click();
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    await waitCompiled(page);
    const created = await page.evaluate(() => {
      const k = (window as any).__kit;
      const files = Object.fromEntries(
        [...k.pod.wanted()].filter(
          ([path]: any) => !path.startsWith('src/kit/behaviors/') && path !== 'src/kit/controls.ts',
        ),
      );
      const result = k.commit([
        {
          op: 'addNode',
          node: {
            id: 'moving',
            type: 'ui.knob',
            label: 'Moving control',
            panel: { x: 20, y: 140, w: 110, h: 130 },
            config: { min: 0, max: 100, scale: 'linear' },
            values: { value: 0 },
          },
        },
        {
          op: 'setProjectFiles',
          files: {
            ...files,
            'src/parts/moving.ts': `import { part } from '../kit';
export default part({ mount(root, kit) {
  const button = root.appendChild(document.createElement('button'));
  button.textContent = 'Start moving';
  const display = root.appendChild(document.createElement('output'));
  let timer: ReturnType<typeof setInterval> | undefined;
  let moves = 0;
  button.onclick = () => {
    if (timer !== undefined) { clearInterval(timer); timer = undefined; kit.end(); button.textContent = 'Start moving'; return; }
    kit.begin();
    timer = setInterval(() => { kit.set('moving', ++moves % 100); display.textContent = String(moves); }, 100);
    button.textContent = 'Stop moving';
  };
  return () => { clearInterval(timer); kit.end(); };
} });\n`,
          },
        },
        {
          op: 'addElement',
          element: {
            id: 'movingPart',
            kind: 'code',
            part: 'moving',
            rect: { x: 20, y: 20, w: 240, h: 100 },
            props: {},
          },
        },
      ]);
      return { ok: result.ok, error: result.error?.message };
    });
    assert.equal(created.ok, true, created.error);
    await page.getByTestId('view-ui').click();
    await page.waitForSelector('[data-element="movingPart"] [data-code-state=ready]', {
      timeout: 60000,
    });
    const frame = page.frames().find(f => f.url().includes('part=moving'))!;
    assert.ok(frame, 'the code part has its own frame');
    const saved = () =>
      page.evaluate(async () => {
        const raw = await (window as any).__kit.host.storage.read('den-kit:editor:work');
        return JSON.parse(JSON.parse(raw).text);
      });
    await page.waitForTimeout(500);
    assert.equal((await saved()).name, 'Bass');
    await frame.getByRole('button', { name: 'Start moving' }).click();
    await frame.waitForFunction(() => Number(document.querySelector('output')?.textContent) >= 2);
    await page.getByTestId('patch-name').fill('Autosaved Bass');
    await page.getByTestId('patch-name').press('Tab');
    await frame.waitForFunction(() => Number(document.querySelector('output')?.textContent) >= 25);
    const first = await saved();
    assert.equal(first.name, 'Autosaved Bass');
    assert.ok(first.nodes.moving.values.value > 0);
    await frame.waitForFunction(() => Number(document.querySelector('output')?.textContent) >= 50);
    const second = await saved();
    assert.ok(second.revision > first.revision, 'saving continues after the first deadline');
    assert.ok(second.nodes.moving.values.value > first.nodes.moving.values.value);
    assert.equal(await frame.getByRole('button').textContent(), 'Stop moving');

    // Reopen a snapshot of the actual storage while the source page is still moving.
    // No closing handler gets a chance to save the source's in-memory document.
    const context = await h.browser.newContext({
      storageState: await page.context().storageState({ indexedDB: true }),
    });
    const reopened = await context.newPage();
    await reopened.goto(h.url);
    await reopened.waitForSelector('[data-testid=patch-name]');
    assert.equal(await reopened.getByTestId('patch-name').inputValue(), 'Autosaved Bass');
    await context.close();
    await frame.getByRole('button', { name: 'Stop moving' }).click();
    await page.waitForTimeout(300);
    assert.equal(
      (await saved()).nodes.moving.values.value,
      await page.evaluate(() => (window as any).__kit.doc.value.nodes.moving.values.value),
    );
    assert.deepEqual(errors, []);
    await page.close();
  },
);

it('offers the unreadable autosave on the first start screen until a work is chosen', async () => {
  const broken = JSON.stringify({ ...makeSaveRecord(starter('pad', catalog)), checksum: 'wrong' });
  const key = 'den-kit:editor:work';
  const { page, errors } = await openKit(h, {
    start: false,
    startScreen: true,
    clearStorage: false,
    initScript: `localStorage.setItem('${key}', ${JSON.stringify(broken)});
      localStorage.setItem('${key}:broken:1234', 'older record');`,
  });
  try {
    const start = page.getByTestId('start-screen');
    const notice = start.getByTestId('autosave-recovery');
    await notice.getByText(/Patch → Export autosave copy/).waitFor({ timeout: 5000 });
    // The start screen can stay open longer than the warning toast.
    await page.waitForFunction(() => (window as any).__kit.toasts.value.length === 0);
    const button = notice.getByRole('button', { name: 'Download autosave copy' });
    const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
    assert.match(file.suggestedFilename(), /^Autosave-\d+\.denkit$/);
    const result = await readWorkFile(await readFile(await file.path()), catalog);
    if (!result.ok) throw new Error(result.error);
    assert.equal(result.doc.name, 'Pad');
    assert.ok(await start.isVisible());
    assert.equal(await page.evaluate(k => (window as any).__kit.host.storage.read(k), key), broken);
    await start.getByRole('button', { name: 'Bass', exact: true }).click();
    await page.getByTestId('patch-menu').click();
    await page.getByTestId('menu-new').click();
    await start.getByTestId('start-replaces').waitFor();
    assert.equal(await notice.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('offers the original on the start screen even when its backup cannot be saved', async () => {
  const { page, errors } = await openKit(h, {
    start: false,
    startScreen: true,
    clearStorage: false,
    initScript: `localStorage.setItem('den-kit:editor:work', 'torn record');
      Object.defineProperty(window, 'indexedDB', { value: null });
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('den-kit:editor:work:broken:')) throw new Error('Quota exceeded');
        write.call(this, key, value);
      };`,
  });
  try {
    const start = page.getByTestId('start-screen');
    const notice = start.getByTestId('autosave-recovery');
    await notice.getByText(/Autosave is off/).waitFor({ timeout: 5000 });
    assert.match(await notice.innerText(), /Export/);
    await page.keyboard.press('Shift+Tab');
    assert.ok(
      await notice.getByRole('button').evaluate(button => button === document.activeElement),
    );
    const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    assert.match(file.suggestedFilename(), /^Autosave-\d+\.txt$/);
    assert.equal(await readFile(await file.path(), 'utf8'), 'torn record');
    await page.getByTestId('toast').filter({ hasText: 'as text' }).waitFor();
    assert.ok(await start.isVisible());
    await start.getByRole('button', { name: 'Bass', exact: true }).click();
    await start.waitFor({ state: 'detached' });
    assert.equal(
      await page.evaluate(() => localStorage.getItem('den-kit:editor:work')),
      'torn record',
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('exports autosave copies after a restart without replacing the current patch', async () => {
  const saved = makeSaveRecord(starter('pad', catalog));
  const broken = JSON.stringify({ ...saved, checksum: 'wrong' });
  const key = 'den-kit:editor:work';
  const { page, errors } = await openKit(h, {
    clearStorage: false,
    initScript: `if (!sessionStorage.seeded) {
      sessionStorage.seeded = 'true';
      localStorage.setItem('${key}', ${JSON.stringify(broken)});
      localStorage.setItem('${key}:broken:1234', 'torn record');
    }`,
  });
  try {
    const copies = page.getByTestId('export-autosave');
    await page.getByTestId('patch-menu').click();
    await copies.nth(1).waitFor();
    const download = async (index: number) => {
      const [file] = await Promise.all([page.waitForEvent('download'), copies.nth(index).click()]);
      return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
    };
    const text = await download(1);
    assert.equal(text.name, 'Autosave-1234.txt');
    assert.equal(text.bytes.toString(), 'torn record');
    await page.waitForFunction(async key => {
      const value = await (window as any).__kit.host.storage.read(key);
      return value && JSON.parse(value).checksum !== 'wrong';
    }, key);
    await page.reload();
    await page.getByTestId('start-overlay').click();
    await page.getByTestId('patch-menu').click();
    assert.equal(await copies.count(), 2);
    const work = await download(0);
    assert.match(work.name, /^Autosave-\d+\.denkit$/);
    const result = await readWorkFile(work.bytes, catalog);
    if (!result.ok) throw new Error(result.error);
    assert.equal(result.doc.name, 'Pad');
    assert.equal(await page.getByTestId('patch-name').inputValue(), 'Bass');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
