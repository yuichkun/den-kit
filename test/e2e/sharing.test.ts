// Share a real playable build from the app's page. Only the native account calls
// are replaced, so the files cross the same byte boundary as an upload.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { AccountRequest } from '../../desktop/page/api.ts';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

it('leaves sharing out of the Patch menu on a host without accounts', async () => {
  const { page } = await openKit(h);
  await page.getByTestId('patch-menu').click();
  await page.getByRole('button', { name: 'Export', exact: true }).waitFor();
  assert.equal(await page.getByTestId('menu-share').count(), 0);
  await page.close();
});

it('signs in, shares, updates the same link on request and stops sharing', async () => {
  const { page, errors } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }),
  });
  await waitCompiled(page);
  const work = await page.evaluate(async () => {
    await window.__kit.addAssetFile(new File(['notes'], 'take @+1.bin'));
    return window.__kit.doc.value.id;
  });
  const id = 'abcdefgh1234';
  const url = `https://den-kit.app/s/${id}`;
  const files = new Map<string, Uint8Array>();
  const titles: string[] = [];
  let live = false;
  await page.exposeFunction('shareRequest', ({ path, method, body }: AccountRequest) => {
    const reply = (status: number, data?: object) => ({
      status,
      statusText: '',
      headers: [],
      body: data ? new TextEncoder().encode(JSON.stringify(data)) : null,
    });
    const share = { id, work_id: work, live };
    if (method === 'GET' && path === `/v1/shares?work_id=${work}`)
      return reply(200, { shares: live ? [share] : [] });
    if (method === 'DELETE' && path === `/v1/shares/${id}`) {
      live = false;
      return reply(204);
    }
    if (path === '/v1/shares' && !live) return reply(201, { share });
    if (path === `/v1/shares/${id}/uploads`) {
      files.clear();
      return reply(201, { upload_id: 'upload' });
    }
    if (method === 'PUT') {
      files.set(path.split('/files/')[1]!, body!);
      return reply(204);
    }
    if (path.endsWith('/done')) {
      titles.push(JSON.parse(new TextDecoder().decode(body!)).title);
      live = true;
      return reply(200, { share: { ...share, live } });
    }
    return reply(400);
  });
  // The native stand-in returns 401 until the person chooses to sign in.
  await page.evaluate(() => {
    const account = window.denKitShell!.account;
    account.signIn = async () => {
      account.state = async () => ({ signedIn: true, features: [] });
      account.fetch = request => {
        // Controls in the open plugin can still move while a snapshot is being prepared.
        if (request.path === '/v1/shares')
          window.__kit.commit([{ op: 'setValue', node: 'cut1', port: 'hz', value: 444 }]);
        return (window as any).shareRequest(request);
      };
    };
  });
  const open = async () => {
    await page.getByTestId('patch-menu').click();
    await page.getByTestId('menu-share').click();
  };
  const dialog = page.getByRole('dialog');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const link = dialog.getByLabel('Share link');
  await open();
  await button('Sign in with Google').click();
  await dialog.getByText(/search/i).waitFor();
  assert.deepEqual(titles, []);
  await button('Share').click();
  assert.equal(await link.inputValue(), url);
  assert.deepEqual(titles, ['Bass']);
  assert.deepEqual([...files.keys()].sort(), [
    'assets/take%20%40%2B1.bin',
    'build.json',
    'cover.png',
    'processor.js',
    'processor.wasm',
  ]);
  const manifest = () => JSON.parse(new TextDecoder().decode(files.get('build.json')));
  assert.equal(manifest().document.nodes.cut1.values.hz, 300);
  const picture = Buffer.from(files.get('cover.png')!);
  assert.equal(picture.subarray(1, 4).toString(), 'PNG');
  assert.equal(picture.readUInt32BE(16), 1200);
  assert.equal(picture.readUInt32BE(20), 630);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await button('Copy link').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
  await button('Open').click();
  assert.ok(
    await page.evaluate(id => (window as any).__desktopTest.calls.includes('openShare:' + id), id),
  );
  await page.keyboard.press('Escape');

  // With no project tools, the source stays private and the missing files are named after upload.
  await page.evaluate(() => {
    const edit = window.__kit.commit([
      { op: 'setName', name: 'Second bass' },
      { op: 'setLook', look: { background: [{ kind: 'color', color: '#334455' }] } },
      { op: 'setProjectFiles', files: { 'src/parts/light.ts': 'export default {}' } },
      {
        op: 'addAsset',
        asset: {
          id: 'assets/lost.bin',
          name: 'lost.bin',
          mime: 'application/octet-stream',
          bytes: 1,
          hash: 'sha256-' + '0'.repeat(64),
        },
      },
    ]);
    if (!edit.ok) throw Error(edit.error.message);
  });
  await open();
  assert.equal(await link.inputValue(), url);
  assert.deepEqual(titles, ['Bass']);
  await button('Update share').click();
  await dialog
    .getByText(/code parts/i)
    .first()
    .waitFor();
  await dialog.getByText(/assets\/lost.bin/).waitFor();
  assert.deepEqual(titles, ['Bass', 'Second bass']);
  assert.equal(await link.inputValue(), url);
  assert.notDeepEqual(files.get('cover.png'), new Uint8Array(picture));
  const updated = manifest().document;
  assert.equal(updated.name, 'Second bass');
  assert.equal(updated.nodes.cut1.values.hz, 444);
  assert.equal(updated.files['src/parts/light.ts'], undefined);
  assert.equal(files.has('assets/lost.bin'), false);
  page.once('dialog', d => d.accept());
  await button('Stop sharing').click();
  await button('Share').waitFor();
  assert.equal(live, false);
  assert.equal(await link.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});
