// Operations on the visible files affect neither hidden files nor the current patch selection.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  openKit,
  reloadKit,
  savedRecord,
  startAudio,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';
import { toneWav } from '../../src/editor/story-tone.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

it('protects files in use, hidden files and patch selections when removing a batch', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  const list = page.getByTestId('asset-panel');
  await page.getByTestId('assets-tab').click();
  await list.getByTestId('asset-input').setInputFiles(
    ['hit-1.wav', 'hit-2.wav', 'other.wav', 'hit-3.wav'].map((name, i) => ({
      name,
      mimeType: 'audio/wav',
      buffer: Buffer.from(toneWav(0.02, (i + 1) * 4800)),
    })),
  );
  const rows = list.locator('[data-asset]');
  const first = rows.first();
  await first.waitFor();
  await page.evaluate(() => {
    const k = window.__kit;
    const r = k.commit([
      {
        op: 'addNode',
        node: { type: 'den.samplePlayer', id: 'used', config: { sound: 'assets/hit-1.wav' } },
      },
    ]);
    if (!r.ok) throw new Error(r.error.message);
    k.select(['used']);
  });
  await list.getByTestId('asset-type').selectOption('image');
  assert.equal(await rows.count(), 0);
  await list.getByTestId('asset-type').selectOption('audio');
  await first.click();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await list.getByTestId('asset-copy').click();
  await list.getByText('assets/hit-1.wav', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'assets/hit-1.wav');
  await first.focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await rows.nth(1).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Control+a');
  assert.equal(await list.locator('[data-asset][aria-pressed=true]').count(), 4);
  const search = list.getByTestId('asset-search');
  await search.fill('HIT');
  assert.equal(await rows.count(), 3);
  await page.keyboard.press('Escape');
  assert.ok(await list.evaluate(el => el.contains(document.activeElement)));
  await page.keyboard.press('Delete');
  await list.getByText('Remove 2 of 3?').waitFor();
  await list.getByText(/hit-1.wav.*kept.*used by/i).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await list.evaluate(el => el.contains(document.activeElement)));
  assert.equal(await list.getByTestId('asset-remove-confirm').count(), 0);
  assert.equal(await rows.count(), 3);
  await list.getByTestId('asset-remove-selection').click();
  await list.getByTestId('asset-remove-confirm').click();
  await search.fill('');
  const snapshot = () =>
    page.evaluate(() => {
      const k = window.__kit;
      return {
        files: Object.keys(k.doc.value.files)
          .filter(p => p.startsWith('assets/'))
          .sort(),
        selection: k.selection.value,
        sound: k.doc.value.nodes.used?.config.sound,
      };
    });
  const kept = {
    files: ['assets/hit-1.wav', 'assets/other.wav'],
    selection: ['used'],
    sound: 'assets/hit-1.wav',
  };
  assert.deepEqual(await snapshot(), kept);
  await first.focus();
  await page.keyboard.press('Control+z');
  assert.equal((await snapshot()).files.length, 4);
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await snapshot(), kept);
  assert.deepEqual(errors, []);
  await page.close();
});

it('imports mixed drops in Plugin Edit in one step and has no second asset panel', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  const inspector = page.getByTestId('plugin-inspector');
  await inspector.waitFor();
  assert.equal(await inspector.getByTestId('asset-panel').count(), 0);
  assert.equal(await inspector.getByText('Assets', { exact: true }).count(), 0);
  const stage = page.locator('[data-testid=plugin-view] .stage');
  const drop = async (target: typeof stage) =>
    target.evaluate((el, bytes) => {
      const files = new DataTransfer();
      files.items.add(new File([new Uint8Array(bytes)], 'tone.wav', { type: 'audio/wav' }));
      files.items.add(
        new File(
          ['<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"></svg>'],
          'face.svg',
          { type: 'image/svg+xml' },
        ),
      );
      files.items.add(new File(['corrupt'], 'broken.wav', { type: 'audio/wav' }));
      const rect = el.getBoundingClientRect();
      el.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: files,
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 50,
          clientY: rect.top + 50,
        }),
      );
    }, toneWav(0.1));
  const summary = () =>
    page.evaluate(() => {
      const d = window.__kit.doc.value;
      return [
        Object.keys(d.files).filter(path => path.startsWith('assets/')).length,
        Object.values(d.ui.elements).filter(e => e.kind === 'image').length,
        Object.values(d.nodes).filter(n => n.type === 'den.samplePlayer').length,
      ];
    });
  await drop(stage);
  await page.getByTestId('toast').filter({ hasText: 'broken.wav' }).waitFor();
  assert.deepEqual(await summary(), [2, 1, 0]);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await summary(), [0, 0, 0]);
  await page.getByTestId('assets-tab').click();
  const panel = page.getByTestId('asset-panel');
  await drop(panel);
  await panel.locator('[data-asset="assets/face.svg"]').waitFor();
  assert.deepEqual(await summary(), [2, 0, 0]);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await summary(), [0, 0, 0]);
  assert.deepEqual(errors, []);
  await page.close();
});

it('keeps all import warnings available even when the batch exceeds the toast limit', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('assets-tab').click();
  const panel = page.getByTestId('asset-panel');
  const broken = Array.from({ length: 7 }, (_, index) => ({
    name: 'bad-' + index + '.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from('invalid'),
  }));
  await panel.getByTestId('asset-input').setInputFiles([
    ...broken,
    {
      name: 'good.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from(toneWav(0.1)),
    },
  ]);
  await panel.getByText('7 import warnings', { exact: true }).click();
  for (const file of broken) await panel.getByText(file.name, { exact: false }).waitFor();
  await panel.getByRole('button', { name: 'Dismiss' }).click();
  assert.equal(await panel.locator('[data-asset]').count(), 1);
  assert.equal(await panel.locator('[data-asset]').getAttribute('data-asset'), 'assets/good.wav');
  assert.deepEqual(errors, []);
  await page.close();
});

it('draws each sound behind its label and reuses the import decode until reload', async () => {
  const sounds = ['full.wav', 'late.wav'].map((name, i) => ({
    name,
    mimeType: 'audio/wav',
    buffer: Buffer.from(toneWav(0.4, 24000, i * 12000)),
  }));
  const { page, errors } = await openKit(h, {
    initScript: `const decode = BaseAudioContext.prototype.decodeAudioData;
      BaseAudioContext.prototype.decodeAudioData = function (bytes, ...args) {
        if (bytes.byteLength === ${sounds[0]!.buffer.length}) performance.mark('asset-decode');
        return decode.call(this, bytes, ...args);
      };`,
  });
  const decodes = () => page.evaluate(() => performance.getEntriesByName('asset-decode').length);
  const list = page.getByTestId('asset-panel');
  const row = (name: string) => list.locator(`button[data-asset="assets/${name}"]`);
  const paths = () =>
    Promise.all(
      sounds.map(({ name }) =>
        row(name).getByTestId('asset-waveform').locator('path[d]').getAttribute('d'),
      ),
    );
  await waitCompiled(page);
  await page.getByTestId('assets-tab').click();
  await list.getByTestId('asset-input').setInputFiles([
    ...sounds,
    {
      name: 'face.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>'),
    },
  ]);
  const shapes = await paths();
  assert.ok(shapes[0] && shapes[1] && shapes[0] !== shapes[1]);
  assert.equal(await list.getByTestId('asset-waveform').count(), 2);
  assert.equal(await decodes(), 2);
  const full = row('full.wav');
  await full.getByText('500 ms').waitFor();
  for (const theme of ['tile-light', 'tile-dark']) {
    await page.evaluate(id => (document.documentElement.dataset.theme = id), theme);
    const style = await full.getByTestId('asset-waveform').evaluate(svg => {
      const css = getComputedStyle(svg);
      const play = svg.closest('.asset')!.querySelector('[data-testid=asset-preview]')!;
      const area = svg.getBoundingClientRect();
      return {
        behindText: ['.name', '.info'].every(selector => {
          const label = svg.parentElement!.querySelector(selector)!.getBoundingClientRect();
          return area.left <= label.left && area.right >= label.right && area.height > 0;
        }),
        opacity: Number(css.opacity),
        events: css.pointerEvents,
        color: css.color,
        play: getComputedStyle(play).color,
      };
    });
    assert.ok(style.behindText);
    assert.ok(style.opacity > 0 && style.opacity < 0.25);
    assert.equal(style.events, 'none');
    assert.equal(style.color, style.play);
  }
  await full.click();
  await list.getByTestId('asset-type').selectOption('image');
  assert.equal(await list.getByTestId('asset-waveform').count(), 0);
  await list.getByTestId('asset-type').selectOption('all');
  await page.getByTestId('inspector-tab').click();
  await page.getByTestId('assets-tab').click();
  assert.deepEqual(await paths(), shapes);
  assert.equal(await decodes(), 2);

  await savedRecord(page, 'den-kit:editor:work', 'assets/late.wav');
  await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
  await reloadKit(page);
  await startAudio(page);
  await waitCompiled(page);
  assert.equal(await decodes(), 0);
  await page.getByTestId('assets-tab').click();
  assert.deepEqual(await paths(), shapes);
  assert.equal(await decodes(), 2);
  assert.deepEqual(errors, []);
  await page.close();
});
