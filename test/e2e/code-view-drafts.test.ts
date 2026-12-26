// Edits in Code belong to the file and work they started in. Exercise both ways of
// opening a work in the app's page, with the desktop shell standing in for the OS.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Page } from 'playwright';
import type { KitSession } from '../../src/editor/session.ts';
import { emptyDocument } from '../../src/work/schema.ts';
import { writeWorkFile } from '../../src/work/work-file.ts';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { openKit, startHarness, type Harness } from './harness.ts';

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({
    runtime: fixture.host,
    access: fixture.host.access,
    localBrowser: true,
  });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

const path = 'src/parts/meter.ts';
const original = 'export const level = 1;';
const mine = 'export const level = 2;';
const theirs = 'export const level = 3;';
type Editor = Window & { __kit: KitSession };

async function open() {
  const { page, errors } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }),
  });
  await page.evaluate(
    ({ path, original }) => {
      const session = (window as Editor).__kit;
      session.commit([
        { op: 'setProjectFiles', files: { [path]: original, 'package.json': '{}' } },
      ]);
    },
    { path, original },
  );
  await page.getByTestId('view-code').click();
  await page.locator(`[data-file="${path}"]`).click();
  const field = page.getByTestId('file-text');
  assert.equal(await field.inputValue(), original);
  const file = () => page.evaluate(path => (window as Editor).__kit.doc.value.files[path], path);
  return { page, errors, field, file, notice: page.getByTestId('code-notice') };
}

async function edit(page: Page, files: Record<string, string | null>) {
  const changed = await page.evaluate(files => {
    const session = (window as Editor).__kit;
    return session.commit([{ op: 'setProjectFiles', files }], {
      author: { kind: 'ai-llm', take: 'edit', trace: 'edit' },
      seen: () => session.doc.value.revision,
    }).ok;
  }, files);
  assert.ok(changed);
}

it('follows edits until typing, then waits for a choice before replacing either version', async () => {
  const { page, errors, field, file, notice } = await open();
  const keep = page.getByTestId('file-keep');
  await edit(page, { [path]: theirs });
  assert.equal(await field.inputValue(), theirs);
  assert.equal(await notice.count(), 0);

  await field.fill(mine);
  await edit(page, { [path]: original });
  assert.ok(await notice.isVisible());
  assert.ok(await keep.isDisabled());
  assert.ok(await field.evaluate(el => el === document.activeElement));
  await field.press('ControlOrMeta+s');
  assert.deepEqual(await file(), { text: original });
  assert.equal(await field.inputValue(), mine);
  await notice.locator('[data-action=load]').click();
  assert.equal(await field.inputValue(), original);
  assert.equal(await notice.count(), 0);

  await field.fill(mine);
  await edit(page, { [path]: theirs });
  await notice.locator('[data-action=overwrite]').click();
  assert.deepEqual(await file(), { text: mine });
  assert.equal(await notice.count(), 0);
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await field.inputValue(), theirs);
  await field.fill(mine);
  await edit(page, { 'package.json': '{"private":true}' });
  await field.press('ControlOrMeta+s');
  assert.deepEqual(await file(), { text: mine });

  // Typing the same text as the incoming edit also settles the conflict.
  await field.fill(original);
  await edit(page, { [path]: theirs });
  await field.fill(theirs);
  assert.equal(await notice.count(), 0);
  await edit(page, { [path]: original });
  assert.equal(await field.inputValue(), original);
  assert.deepEqual(errors, []);
  await page.close();
});

it('distinguishes the removal of an empty file from a file that is still empty', async () => {
  const { page, errors, field, file, notice } = await open();
  await edit(page, { [path]: '' });
  await field.fill(mine);
  await edit(page, { [path]: null });
  await field.press('ControlOrMeta+s');
  assert.equal(await file(), undefined);
  assert.equal(await field.inputValue(), mine);
  await notice.locator('[data-action=load]').click();
  assert.equal(await field.inputValue(), '{}');
  assert.equal(await notice.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

const workId = (page: Page) => page.evaluate(() => (window as Editor).__kit.doc.value.id);
async function leave(page: Page, discard: boolean) {
  const dialog = await page.waitForEvent('dialog');
  if (discard) await dialog.accept();
  else await dialog.dismiss();
  assert.equal(dialog.message(), `Leave ${path} without keeping your changes?`);
}

for (const [from, next] of [
  ['Import', theirs],
  ['Import', null],
  ['the system', original],
] as const) {
  it(`asks about typing when opening from ${from} with ${next === null ? 'no matching file' : 'the same path'}`, async () => {
    const { page, errors, field, file, notice } = await open();
    const work = emptyDocument('Another work');
    work.files = next === null ? { 'other.ts': { text: theirs } } : { [path]: { text: next } };
    const { bytes } = await writeWorkFile(work, async () => null);
    const name = 'Another work.denkit';
    const before = await workId(page);
    await field.fill(mine);
    for (const discard of [false, true]) {
      const answer = leave(page, discard);
      if (from === 'Import') {
        await page.getByTestId('patch-menu').click();
        const chooser = page.waitForEvent('filechooser');
        await page.getByTestId('menu-import').click();
        await (
          await chooser
        ).setFiles({ name, mimeType: 'application/zip', buffer: Buffer.from(bytes) });
      } else {
        await page.evaluate(
          ({ name, bytes }) => {
            const shell = (window as any).__desktopTest;
            shell.contents = async () => ({ is: 'read', bytes });
            shell.opened = { file: { id: name, name }, refused: [] };
            window.dispatchEvent(new Event('den-kit:opened'));
          },
          { name, bytes },
        );
        await page.getByRole('dialog').getByRole('button', { name: 'Open' }).click();
      }
      await answer;
      await page.waitForFunction(() => !(window as Editor).__kit.importing.value);
      if (!discard) {
        assert.equal(await workId(page), before);
        assert.deepEqual(await file(), { text: original });
        assert.equal(await field.inputValue(), mine);
      }
    }
    const after = await workId(page);
    assert.notEqual(after, before);
    assert.equal(await page.getByTestId('patch-name').inputValue(), 'Another work');
    assert.equal(await field.inputValue(), next ?? theirs);
    assert.equal(await notice.count(), 0);
    await field.press('ControlOrMeta+s');
    assert.deepEqual(await file(), next === null ? undefined : { text: next });
    if (next === theirs) {
      for (const [key, id, text] of [
        ['ControlOrMeta+z', before, original],
        ['ControlOrMeta+Shift+z', after, theirs],
      ] as const) {
        await field.fill(mine);
        await page.locator('.editor .bar b').click();
        await Promise.all([leave(page, false), page.keyboard.press(key)]);
        assert.equal(await field.inputValue(), mine);
        await Promise.all([leave(page, true), page.keyboard.press(key)]);
        assert.equal(await workId(page), id);
        assert.equal(await field.inputValue(), text);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
}
