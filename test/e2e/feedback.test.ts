// The feedback form in the app's page: the flag opens it beside the work, the person signs in
// from it and sends what it shows, and the AI writes the draft that the person sends. A native
// account stand-in receives the same bytes as the host. Nothing is sent to a public server.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { unzipSync } from 'fflate';
import type { Page } from 'playwright';
import type { AccountRequest } from '../../desktop/page/api.ts';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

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

const ID = 'abcdefgh1234';
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** The app's page with an account whose service keeps what it is sent, once the person signs in. */
async function openApp() {
  const { page, errors } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }),
  });
  await waitCompiled(page);
  const requests: Array<[method: string, path: string]> = [];
  const files = new Map<string, Uint8Array>();
  const sent: Array<{ text: string; diagnostics: any; upload_id?: string }> = [];
  await page.exposeFunction('feedbackRequest', ({ path, method, body }: AccountRequest) => {
    const reply = (status: number, data?: object) => ({
      status,
      statusText: '',
      headers: [],
      body: data ? new TextEncoder().encode(JSON.stringify(data)) : null,
    });
    requests.push([method, path]);
    if (path === '/v1/feedback/uploads') return reply(201, { upload_id: ID });
    if (method === 'PUT') {
      files.set(decodeURIComponent(path.split('/files/')[1]!), body!);
      return reply(204);
    }
    if (path === '/v1/feedback') {
      sent.push(JSON.parse(text(body!)));
      return reply(201, { feedback: { id: ID, created_at: 1 } });
    }
    return reply(400);
  });
  // The native stand-in answers 401 until the person chooses to sign in.
  await page.evaluate(() => {
    const account = window.denKitShell!.account!;
    account.signIn = async () => {
      account.state = async () => ({ signedIn: true, features: [] });
      account.fetch = request => (window as any).feedbackRequest(request);
    };
  });
  return { page, errors, requests, files, sent };
}

const form = (page: Page) => page.getByRole('dialog', { name: 'Feedback' });

it('leaves the feedback button out on a host without accounts', async () => {
  const { page } = await openKit(h);
  await page.getByTestId('desktop-settings-open').waitFor();
  assert.equal(await page.getByTestId('feedback-open').count(), 0);
  await page.close();
});

it('takes the page before the form shows, signs in from the form and sends what it shows', async () => {
  const { page, errors, requests, files, sent } = await openApp();
  try {
    await page.evaluate(async () => {
      await window.__kit.addAssetFile(new File(['notes'], 'take.bin'));
      window.__kit.commit([
        { op: 'setProjectFiles', files: { 'assets/plan.json': '{"plan":"b"}' } },
      ]);
    });
    const toggle = page.getByTestId('feedback-open');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    const dialog = form(page);
    await dialog.waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    // The whole page, taken once, before the form covered it.
    assert.deepEqual(await page.evaluate(() => (window as any).__desktopTest.captures), [
      { x: 0, y: 0, width: 1440, height: 900 },
    ]);
    assert.ok(await dialog.getByRole('checkbox', { name: /screenshot/i }).isChecked());
    assert.ok(await dialog.getByLabel('Attach the work').isChecked());
    // The work, the patch and the AI panel stay in use beside the form.
    await page.getByTestId('view-ui').click();
    await dialog.waitFor();

    const words = dialog.getByLabel('Your feedback');
    await words.fill('The sampler plays late.');
    await dialog.getByRole('button', { name: 'Sign in with Google' }).click();
    const send = dialog.getByRole('button', { name: 'Send', exact: true });
    await send.waitFor();
    assert.equal(await words.inputValue(), 'The sampler plays late.');

    await dialog.getByTestId('feedback-file').setInputFiles({
      name: 'late take.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('late'),
    });
    // An asset the work does not use stays here until the person picks it.
    await dialog.getByRole('button', { name: /assets 0 of 2/i }).click();
    await dialog.getByRole('checkbox', { name: /take\.bin/i }).check();
    await dialog.getByRole('button', { name: /assets 1 of 2/i }).waitFor();
    await dialog.getByRole('button', { name: /diagnostics included/i }).click();
    const shown = JSON.parse((await dialog.getByLabel('Diagnostics').textContent())!);
    assert.equal(shown.den_kit.version, '0.1.0');

    assert.equal(requests.length, 0);
    await send.click();
    await page.getByTestId('toast').filter({ hasText: 'Feedback sent. Thank you.' }).waitFor();
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(
      requests.map(([method, path]) => `${method} ${decodeURIComponent(path)}`),
      [
        'POST /v1/feedback/uploads',
        `PUT /v1/feedback/uploads/${ID}/files/screenshot.jpg`,
        `PUT /v1/feedback/uploads/${ID}/files/work.denkit`,
        `PUT /v1/feedback/uploads/${ID}/files/files/late take.txt`,
        'POST /v1/feedback',
      ],
    );
    assert.deepEqual(
      [...Buffer.from(files.get('screenshot.jpg')!).subarray(0, 3)],
      [255, 216, 255],
    );
    assert.equal(text(files.get('files/late take.txt')!), 'late');
    const work = unzipSync(files.get('work.denkit')!);
    const record = JSON.parse(text(work['work.json']!));
    assert.equal(record.document.name, 'Bass');
    const asset = record.document.files['assets/take.bin'];
    assert.equal(text(work[`contents/${asset.hash}`]!), 'notes');
    // The text asset without a check mark is not in the work that went.
    assert.deepEqual(Object.keys(record.document.files), ['assets/take.bin']);
    assert.ok(!text(files.get('work.denkit')!).includes('plan'));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.text, 'The sampler plays late.');
    assert.equal(sent[0]!.upload_id, ID);
    // What was sent is what the form showed.
    assert.deepEqual(sent[0]!.diagnostics, shown);
    assert.equal(sent[0]!.diagnostics.den_kit.host, 'desktop');

    // The draft is gone, and what the person chose with it.
    await toggle.click();
    await dialog.waitFor();
    assert.equal(await words.inputValue(), '');
    assert.equal(await dialog.getByLabel(/late take/).count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('shows the form with the picture of the page while the page is never idle', async () => {
  const { page, errors } = await openApp();
  try {
    await page.evaluate(() => {
      // The browser puts these off until the page is idle.
      OffscreenCanvas.prototype.convertToBlob = () => new Promise(() => {});
      HTMLCanvasElement.prototype.toBlob = () => {};
    });
    await page.getByTestId('feedback-open').click();
    const dialog = form(page);
    await dialog.waitFor();
    assert.ok(await dialog.getByRole('checkbox', { name: /screenshot/i }).isChecked());
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('opens with the draft the AI wrote, leaves the keyboard in the prompt, and sends the AI chat', async () => {
  const { page, errors, files, sent } = await openApp();
  try {
    await page.waitForFunction(() => {
      const state = (window as any).__kit.bridge.state.value;
      return state.connection === 'online' && state.runtime.state === 'ok';
    });
    const asked = 'tell the den-kit team that the delay clicks when I turn Time';
    await page.keyboard.press('Control+k');
    await page.keyboard.type(asked);
    await page.keyboard.press('Enter');
    const dialog = form(page);
    await dialog.waitFor();
    const words = dialog.getByLabel('Your feedback');
    assert.equal(await words.inputValue(), 'The delay clicks when I turn Time.');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      'ai-input',
    );
    await page.waitForFunction(() => {
      const last = (window as any).__kit.requests.history.value.at(-1);
      return last && !last.live && last.status !== 'working' && last.status !== 'thinking';
    });
    const line = await page.evaluate(() => {
      const { status, steps } = (window as any).__kit.requests.history.value.at(-1);
      return { status, steps };
    });
    assert.deepEqual(line.steps, ['read the feedback draft', 'wrote the feedback draft']);
    assert.deepEqual(fixture.errors, []);
    // The work did not change: the draft is not part of it.
    assert.equal(await page.evaluate(() => (window as any).__kit.history.entries().length), 0);

    await dialog.getByText('1 request', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Sign in with Google' }).click();
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByTestId('toast').filter({ hasText: 'Feedback sent. Thank you.' }).waitFor();
    assert.equal(sent[0]!.text, 'The delay clicks when I turn Time.');
    const chat = JSON.parse(text(files.get('ai-chat.json')!));
    assert.equal(chat.messages[0].who, 'person');
    assert.match(chat.messages[0].text, /the delay clicks when I turn Time/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
