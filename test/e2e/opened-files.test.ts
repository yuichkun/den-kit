// A work file the person opens with den-kit from their system, in the desktop app's page with a stand-in for
// the main process: the question before it replaces a work, the keys, and the progress and notices over
// whatever covers the editor. The main process's part is in test/unit/desktop/open-requests.test.ts.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { emptyDocument } from '../../src/work/schema.ts';
import { writeWorkFile } from '../../src/work/work-file.ts';
import { openKit, savedRecord, startAudio, startHarness, type Harness } from './harness.ts';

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

const open = (options: Parameters<typeof openKit>[1] = {}) =>
  openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }),
    ...options,
  });
/** The main process has news: a file to open (its name is its ID here), and the names of files it refused. */
const news = (page: Page, file: string | null, refused: string[] = []) =>
  page.evaluate(
    ([name, refused]) => {
      (window as any).__desktopTest.opened = { file: name && { id: name, name }, refused };
      window.dispatchEvent(new Event('den-kit:opened'));
    },
    [file, refused] as const,
  );
const workFile = async (name: string) =>
  (await writeWorkFile(emptyDocument(name), async () => null)).bytes;
/** Holds the contents that a read asks for until `give`. */
async function holdContents(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as any).__desktopTest;
    fixture.contents = () => new Promise(resolve => (fixture.give = resolve));
  });
  return (contents: { is: 'read'; bytes: Uint8Array } | { is: 'unreadable' }) =>
    page.evaluate(contents => (window as any).__desktopTest.give(contents), contents);
}
/** What the main process was asked for: reads, and files the page had finished with. */
const calls = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).__desktopTest.calls);
const workName = (page: Page): Promise<string> =>
  page.evaluate(() => (window as any).__kit.doc.value.name);
const question = (page: Page) => page.getByRole('dialog', { name: /^Open .+\?$/ });
/** Whether what the person sees in the middle of the first `role` with `text` is that element. */
const inView = (page: Page, role: 'status' | 'alert', text: string) =>
  page
    .getByRole(role)
    .filter({ hasText: text })
    .evaluate(el => {
      const box = el.getBoundingClientRect();
      // pointer-events: none hides an element from elementFromPoint, not from the person.
      const all = [el, ...el.querySelectorAll<HTMLElement>('*')] as HTMLElement[];
      for (const each of all) each.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      for (const each of all) each.style.pointerEvents = '';
      return !!top && el.contains(top);
    });

describe('a work file opened from the system', () => {
  it('replaces the work only after the person says so; Cancel and Esc keep it and read nothing', async () => {
    const { page, errors } = await open();
    await page.getByTestId('patch-name').fill('My bass');
    await page.getByTestId('patch-name').blur();
    assert.equal(await workName(page), 'My bass');

    for (const leave of ['Cancel', 'Escape']) {
      await news(page, 'グラス の 音.denkit');
      const dialog = question(page);
      await dialog.waitFor();
      assert.equal(await dialog.getByRole('heading').innerText(), 'Open グラス の 音.denkit?');
      assert.equal(
        await dialog.getByRole('paragraph').innerText(),
        'This will replace “My bass” and its autosave.',
      );
      assert.deepEqual(await dialog.getByRole('button').allInnerTexts(), ['Cancel', 'Open']);
      assert.match(
        (await dialog.getByRole('button', { name: 'Open' }).getAttribute('class')) ?? '',
        /primary/,
      );
      // Keys that were meant for another app, or for den-kit's views, do nothing.
      for (const key of ['Enter', 'Space', 'Backspace', 'ControlOrMeta+z'])
        await page.keyboard.press(key);
      assert.ok(await dialog.isVisible());
      if (leave === 'Escape') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Cancel' }).click();
      await dialog.waitFor({ state: 'detached' });
    }
    assert.deepEqual(await calls(page), ['done:グラス の 音.denkit', 'done:グラス の 音.denkit']);
    assert.equal(await workName(page), 'My bass');
    await savedRecord(page, 'den-kit:editor:work', 'My bass');
    // The keys are the editor's again.
    await page.keyboard.press('ControlOrMeta+z');
    assert.equal(await workName(page), 'Bass');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows what the import does from the yes until the work is open; undo goes back', async () => {
    const { page, errors } = await open();
    const give = await holdContents(page);
    await news(page, 'Glass.denkit');
    await question(page).getByRole('button', { name: 'Open' }).click();
    const progress = page.getByRole('status').filter({ hasText: 'Reading the work file…' });
    await progress.waitFor();
    assert.equal(await question(page).count(), 0);
    // Where motion is reduced, the text alone says that den-kit is at work.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.ok(await inView(page, 'status', 'Reading the work file…'));
    assert.deepEqual(await calls(page), ['read:Glass.denkit']);
    await give({ is: 'read', bytes: await workFile('Glass') });
    await progress.waitFor({ state: 'detached' });
    assert.equal(await workName(page), 'Glass');
    assert.equal(await page.getByTestId('patch-name').inputValue(), 'Glass');
    await page.waitForFunction(() => (window as any).__desktopTest.calls.length === 2);
    assert.deepEqual(await calls(page), ['read:Glass.denkit', 'done:Glass.denkit']);
    await savedRecord(page, 'den-kit:editor:work', 'Glass');
    await page.keyboard.press('ControlOrMeta+z');
    assert.equal(await workName(page), 'Bass');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('opens at once on the first start screen, over which the progress shows', async () => {
    const { page, errors } = await open({ startScreen: true, start: false });
    const give = await holdContents(page);
    const start = page.getByTestId('start-screen');
    await start.waitFor();
    await news(page, 'Gone.denkit');
    await page.getByRole('status').filter({ hasText: 'Reading the work file…' }).waitFor();
    assert.equal(await question(page).count(), 0);
    assert.ok(await inView(page, 'status', 'Reading the work file…'));
    await give({ is: 'unreadable' });
    const reason =
      'Import failed: den-kit could not read Gone.denkit. Check the file and try again.';
    await page.getByRole('alert').filter({ hasText: reason }).waitFor();
    assert.ok(await inView(page, 'alert', reason));
    assert.ok(await start.isVisible());

    await news(page, 'Glass.denkit');
    await page.getByRole('status').filter({ hasText: 'Reading the work file…' }).waitFor();
    await give({ is: 'read', bytes: await workFile('Glass') });
    await start.waitFor({ state: 'detached' });
    assert.equal(await workName(page), 'Glass');
    await savedRecord(page, 'den-kit:editor:work', 'Glass');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('asks on the start screen of New…, which stays when the person cancels', async () => {
    const { page, errors } = await open();
    await page.keyboard.press('ControlOrMeta+Alt+KeyN');
    const start = page.getByTestId('start-screen');
    await start.waitFor();
    await news(page, 'Glass.denkit');
    await question(page).waitFor();
    // Esc answers the question and does not reach the start screen under it.
    await page.keyboard.press('Escape');
    await question(page).waitFor({ state: 'detached' });
    assert.ok(await start.isVisible());
    await page.keyboard.press('Escape');
    await start.waitFor({ state: 'detached' });
    assert.equal(await workName(page), 'Bass');
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('another file while one is being opened', () => {
  it('is named in a notice over the question, which stays, and is not opened later', async () => {
    // Before the person has clicked to start the sound: the overlay for that covers the editor.
    const { page, errors } = await open({ start: false });
    const notice = 'Drums.denkit wasn’t opened. Please try again.';
    await news(page, 'Glass.denkit', ['Drums.denkit']);
    const dialog = question(page);
    await dialog.getByRole('heading', { name: 'Open Glass.denkit?' }).waitFor();
    // In the dialog, or it would be inert and dimmed like everything else on the page.
    await dialog.getByRole('status').filter({ hasText: notice }).waitFor();
    assert.ok(await inView(page, 'status', notice));
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.getByRole('status').filter({ hasText: notice }).waitFor();
    assert.ok(await inView(page, 'status', notice));
    // The notice does not keep a click from starting the sound.
    await startAudio(page);
    assert.equal(await question(page).count(), 0);
    assert.deepEqual(await calls(page), ['done:Glass.denkit']);

    await news(page, 'Drums.denkit');
    await question(page).getByRole('heading', { name: 'Open Drums.denkit?' }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('is refused by the editor while the Patch menu imports, and the other way round', async () => {
    const { page, errors } = await open();
    const chosen = {
      name: 'Chosen.denkit',
      mimeType: 'application/zip',
      buffer: Buffer.from(await workFile('Chosen')),
    };
    // A file dialog that was open already can still give den-kit a file.
    await news(page, 'Glass.denkit');
    await question(page).waitFor();
    await page.getByTestId('import-file').setInputFiles(chosen);
    await question(page)
      .getByRole('status')
      .filter({ hasText: 'Chosen.denkit wasn’t opened. Please try again.' })
      .waitFor();
    await question(page).getByRole('button', { name: 'Cancel' }).click();
    await question(page).waitFor({ state: 'detached' });
    assert.equal(await workName(page), 'Bass');

    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async function () {
        await new Promise(resolve => ((window as any).__desktopTest.give = resolve));
        return read.call(this);
      };
    });
    await page.getByTestId('import-file').setInputFiles(chosen);
    await page.getByRole('status').filter({ hasText: 'Reading the work file…' }).waitFor();
    await news(page, 'Glass.denkit');
    await page
      .getByRole('status')
      .filter({ hasText: 'Glass.denkit wasn’t opened. Please try again.' })
      .waitFor();
    assert.equal(await question(page).count(), 0);
    await page.evaluate(() => (window as any).__desktopTest.give());
    await page.waitForFunction(() => (window as any).__kit.doc.value.name === 'Chosen');
    assert.deepEqual(await calls(page), ['done:Glass.denkit', 'done:Glass.denkit']);
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('a file opened over a dialog', () => {
  it('asks over Settings, which has its keys back after Cancel and closes on Open', async () => {
    const { page, errors } = await open();
    const give = await holdContents(page);
    await page.evaluate(() => window.dispatchEvent(new Event('den-kit:show-settings')));
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.waitFor();
    await news(page, 'Glass.denkit');
    await question(page).waitFor();
    // The app menu cannot open Settings again over the question.
    await page.evaluate(() => window.dispatchEvent(new Event('den-kit:show-settings')));
    await page.keyboard.press('Escape');
    await question(page).waitFor({ state: 'detached' });
    assert.ok(await settings.isVisible());
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });

    await page.evaluate(() => window.dispatchEvent(new Event('den-kit:show-settings')));
    await settings.waitFor();
    await news(page, 'Glass.denkit');
    await question(page).getByRole('button', { name: 'Open' }).click();
    await page.getByRole('status').filter({ hasText: 'Reading the work file…' }).waitFor();
    assert.equal(await settings.count(), 0);
    assert.ok(await inView(page, 'status', 'Reading the work file…'));
    await give({ is: 'read', bytes: await workFile('Glass') });
    await page.waitForFunction(() => (window as any).__kit.doc.value.name === 'Glass');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
