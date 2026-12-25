// Exercise Patch → Share in the app's page. A native account stand-in receives
// the same bytes as the host. No work is sent to a public server.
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
  const url = `https://page.test/s/${id}`;
  const files = new Map<string, Uint8Array>();
  const titles: string[] = [];
  let live = false;
  let badge = true;
  let uploads = 0;
  const playerRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/player/')) playerRequests.push(request.url());
  });
  await page.exposeFunction('shareRequest', ({ path, method, body }: AccountRequest) => {
    const reply = (status: number, data?: object) => ({
      status,
      statusText: '',
      headers: [],
      body: data ? new TextEncoder().encode(JSON.stringify(data)) : null,
    });
    const share = { id, work_id: work, live, badge };
    if (method === 'GET' && path === `/v1/shares?work_id=${work}`)
      return reply(200, { shares: live ? [share] : [] });
    if (method === 'DELETE' && path === `/v1/shares/${id}`) {
      live = false;
      return reply(204);
    }
    if (method === 'PATCH' && path === `/v1/shares/${id}`) {
      badge = JSON.parse(new TextDecoder().decode(body!)).badge;
      return reply(200, { share: { ...share, badge } });
    }
    if (path === '/v1/shares' && !live) return reply(201, { share });
    if (path === `/v1/shares/${id}/uploads`) {
      uploads++;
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
    const account = window.denKitShell!.account!;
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
  const badgeBox = dialog.getByRole('checkbox', { name: /made with den-kit/i });
  await open();
  await button('Sign in with Google').click();
  await dialog.getByText(/search/i).waitFor();
  assert.deepEqual(titles, []);
  assert.equal(await badgeBox.isChecked(), true);
  await badgeBox.uncheck();
  assert.equal(badge, true);
  await button('Share').click();
  assert.equal(await link.inputValue(), url);
  assert.equal(badge, false);
  assert.equal(await badgeBox.isChecked(), false);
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

  // An unreadable asset or a failed build must leave the current link untouched.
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
  assert.equal(await badgeBox.isChecked(), false);
  // The badge changes on the link as it is: nothing is uploaded, not even the edits above.
  await badgeBox.check();
  await dialog.getByText('Badge shown on your link.').waitFor();
  assert.equal(badge, true);
  assert.equal(uploads, 1);
  assert.deepEqual(titles, ['Bass']);
  await button('Update share').click();
  const alert = dialog.getByRole('alert');
  await alert.filter({ hasText: /assets\/lost.bin/ }).waitFor();
  assert.equal(uploads, 1);
  assert.equal(await link.inputValue(), url);
  await page.evaluate(() => {
    const edit = window.__kit.commit([{ op: 'removeAsset', id: 'assets/lost.bin' }]);
    if (!edit.ok) throw Error(edit.error.message);
  });
  await button('Update share').click();
  await alert.filter({ hasText: /could not build the code parts/i }).waitFor();
  assert.equal(uploads, 1);
  assert.deepEqual(titles, ['Bass']);
  assert.equal(await link.inputValue(), url);
  await page.evaluate(() => {
    window.__kit.pod!.buildParts = async () => ({ 'index.html': new TextEncoder().encode('part') });
  });
  await button('Update share').click();
  await dialog.getByText('Share updated.').waitFor();
  assert.equal(uploads, 2);
  assert.equal(manifest().parts, true);
  assert.equal(new TextDecoder().decode(files.get('parts/index.html')), 'part');
  assert.deepEqual(playerRequests, []);
  assert.deepEqual(titles, ['Bass', 'Second bass']);
  assert.equal(await link.inputValue(), url);
  assert.notDeepEqual(files.get('cover.png'), new Uint8Array(picture));
  const updated = manifest().document;
  assert.equal(updated.name, 'Second bass');
  assert.equal(updated.nodes.cut1.values.hz, 444);
  assert.equal(updated.files['src/parts/light.ts'], undefined);
  assert.equal(files.has('assets/lost.bin'), false);

  // A codebox can name a file that has never been added to the work.
  await page.evaluate(() => {
    const code = `import { defineSubgraph, f32, i32, type Node } from '@unworklet/core';
import { bytes } from '@den-kit/assets';
export default defineSubgraph(() => {
  const table = bytes('assets/table.bin');
  return { tick: (i: { in: Node<'f32'> }) => ({ out: i.in.add(f32(table.at(i32(0)))) }) };
});`;
    const edit = window.__kit.commit([
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
      {
        op: 'connect',
        from: { node: 'box1', port: 'out' },
        to: { node: 'out1', port: 'left' },
        replace: true,
      },
    ]);
    if (!edit.ok) throw Error(edit.error.message);
  });
  await button('Update share').click();
  await alert.filter({ hasText: /assets\/table\.bin.*add the missing file/i }).waitFor();
  assert.equal(uploads, 2);
  assert.equal(await link.inputValue(), url);
  await page.evaluate(() => window.__kit.addAssetFile(new File(['data'], 'table.bin')));
  await button('Update share').click();
  await dialog.getByText('Share updated.').waitFor();
  assert.equal(uploads, 3);
  assert.equal(await link.inputValue(), url);
  assert.equal(new TextDecoder().decode(files.get('assets/table.bin')), 'data');

  page.once('dialog', d => d.accept());
  await button('Stop sharing').click();
  await button('Share').waitFor();
  assert.equal(live, false);
  assert.equal(await link.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

async function openUpdate() {
  const { page, errors } = await openKit(h, {
    path: 'desktop.html',
    initScript: nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }),
  });
  await waitCompiled(page);
  const requests: string[] = [];
  await page.exposeFunction('recordRequest', (path: string) => requests.push(path));
  await page.evaluate(() => {
    const account = window.denKitShell!.account!;
    const work_id = window.__kit.doc.value.id;
    const share = { id: 'abcdefgh1234', work_id, live: true, badge: true };
    account.fetch = async request => {
      if (request.method !== 'GET') await (window as any).recordRequest(request.path);
      const data = request.method === 'GET' ? { shares: [share] } : { upload_id: 'upload' };
      return {
        status: 200,
        statusText: '',
        headers: [],
        body: new TextEncoder().encode(JSON.stringify(data)),
      };
    };
  });
  const dialog = page.getByRole('dialog');
  const open = async () => {
    await page.getByTestId('patch-menu').click();
    await page.getByTestId('menu-share').click();
  };
  await open();
  const update = dialog.getByRole('button', { name: 'Update share' });
  await update.waitFor();
  return { page, dialog, open, update, errors, requests };
}

it('leaves the badge as it was when the change does not reach the server', async () => {
  const { page, dialog, update, errors, requests } = await openUpdate();
  const badge = dialog.getByRole('checkbox', { name: /made with den-kit/i });
  // The stand-in answers this request with something that is not the changed share.
  await badge.click();
  await dialog
    .getByRole('alert')
    .filter({ hasText: /could not change the badge/i })
    .waitFor();
  assert.equal(await badge.isChecked(), true);

  // Until the next try has its answer, the dialog keeps its message and takes no other press.
  await page.evaluate(() => {
    const account = window.denKitShell!.account!;
    const { fetch } = account;
    account.fetch = async request => {
      await new Promise<void>(answer => ((window as any).answer = answer));
      return fetch(request);
    };
  });
  await badge.click();
  await badge.click();
  assert.equal(await badge.isChecked(), false);
  assert.equal(await dialog.getByRole('alert').count(), 1);
  assert.equal(await update.isDisabled(), true);
  await page.evaluate(() => (window as any).answer());
  await dialog.getByRole('button', { name: 'Update share', disabled: false }).waitFor();
  assert.equal(await badge.isChecked(), true);
  assert.deepEqual(requests, Array(2).fill('/v1/shares/abcdefgh1234'));
  assert.deepEqual(errors, []);
  await page.close();
});

it('refuses a missing code part or an unreadable sound before uploading', async () => {
  const { page, dialog, update, errors, requests } = await openUpdate();
  await page.evaluate(() => {
    const edit = window.__kit.commit([
      {
        op: 'addElement',
        element: {
          kind: 'code',
          id: 'missing',
          part: 'light',
          rect: { x: 10, y: 10, w: 100, h: 100 },
        },
      },
    ]);
    if (!edit.ok) throw Error(edit.error.message);
  });
  await update.click();
  await dialog
    .getByRole('alert')
    .filter({ hasText: /src\/parts\/light/ })
    .waitFor();
  await page.evaluate(async () => {
    const kit = window.__kit;
    kit.undo();
    // The work still has bytes for this file, but the browser cannot decode them.
    const hash = await kit.assets.put(new Uint8Array([1, 2, 3]));
    const edit = kit.commit([
      {
        op: 'addAsset',
        asset: { id: 'assets/broken.wav', name: 'broken.wav', mime: 'audio/wav', bytes: 3, hash },
      },
      {
        op: 'addNode',
        node: { id: 'sampler1', type: 'den.samplePlayer', config: { sound: 'assets/broken.wav' } },
      },
      {
        op: 'connect',
        from: { node: 'sampler1', port: 'out' },
        to: { node: 'out1', port: 'left' },
        replace: true,
      },
    ]);
    if (!edit.ok) throw Error(edit.error.message);
  });
  await update.click();
  await dialog
    .getByRole('alert')
    .filter({ hasText: /broken.wav as audio/ })
    .waitFor();
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  await page.close();
});

it('distinguishes compiler, project and preview failures without exposing internal errors', async () => {
  const { page, dialog, update, errors, requests } = await openUpdate();
  const alert = dialog.getByRole('alert');
  for (const [kind, message] of [
    ['timeout', /timed out/i],
    ['crashed', /compiler.*connection/i],
    ['error', /check the patch/i],
  ] as const) {
    await page.evaluate(async kind => {
      const { CompileFailure } = await import('/src/sound/compile/compile-client.ts' as string);
      window.__kit.compileApart = async () => {
        throw new CompileFailure('private details', [], kind);
      };
    }, kind);
    await update.click();
    await alert.filter({ hasText: message }).waitFor();
    assert.doesNotMatch(await alert.innerText(), /private details/);
  }
  await page.evaluate(() => {
    const kit = window.__kit;
    kit.compileApart = Object.getPrototypeOf(kit).compileApart;
    const edit = kit.commit([
      { op: 'setProjectFiles', files: { 'src/parts/light.ts': 'export default {}' } },
    ]);
    if (!edit.ok) throw Error(edit.error.message);
    kit.pod!.buildParts = async () => 'changed';
  });
  await update.click();
  await alert.filter({ hasText: /project changed/i }).waitFor();
  await page.evaluate(() => {
    window.__kit.pod!.buildParts = async () => ({ 'assets/app.js': new Uint8Array([1]) });
  });
  await update.click();
  await alert.filter({ hasText: /could not build the code parts/i }).waitFor();
  await page.evaluate(() => {
    window.__kit.pod!.buildParts = async () => {
      throw Error('private details');
    };
  });
  await update.click();
  await alert.filter({ hasText: /could not build the code parts/i }).waitFor();
  await page.evaluate(() => {
    window.__kit.pod!.buildParts = async () => ({ 'index.html': new Uint8Array([1]) });
    // What the browser gives when it cannot encode a canvas.
    HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
  });
  await update.click();
  await alert.filter({ hasText: /link preview failed/i }).waitFor();
  assert.equal(await page.locator('[data-look-host]').count(), 0);
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  await page.close();
});

it('shows the current step, ends stalled waits and ignores late results after cancel or timeout', async () => {
  const { page, dialog, open, update, errors, requests } = await openUpdate();
  await page.clock.install();
  await page.evaluate(() => {
    const kit = window.__kit;
    kit.soundFramesOf = () =>
      new Promise(resolve => {
        (window as any).finishRead = () => resolve({});
      });
  });
  const progress = dialog.getByRole('status');
  await update.click();
  await progress.filter({ hasText: /step 1 of 3.*reading sound files/i }).waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    (window as any).finishRead();
    const kit = window.__kit;
    kit.soundFramesOf = Object.getPrototypeOf(kit).soundFramesOf;
    kit.compileApart = () => new Promise(() => {});
  });
  await open();
  await update.click();
  await progress.filter({ hasText: /step 2 of 3.*compiling sound/i }).waitFor();
  await page.clock.fastForward('05:01');
  const alert = dialog.getByRole('alert');
  await alert.filter({ hasText: /compiling sound timed out/i }).waitFor();
  await page.evaluate(async () => {
    const kit = window.__kit;
    kit.compileApart = Object.getPrototypeOf(kit).compileApart;
    await kit.addAssetFile(new File(['notes'], 'a.bin'));
    kit.assets.read = () => new Promise(() => {});
  });
  await update.click();
  await progress.filter({ hasText: /step 3 of 4.*reading file 1 of 1/i }).waitFor();
  await page.clock.fastForward('05:01');
  await alert.filter({ hasText: /reading files timed out/i }).waitFor();
  await page.evaluate(() => {
    const kit = window.__kit;
    kit.assets.read = Object.getPrototypeOf(kit.assets).read;
    const edit = kit.commit([
      { op: 'setProjectFiles', files: { 'src/parts/light.ts': 'export default {}' } },
    ]);
    if (!edit.ok) throw Error(edit.error.message);
    kit.pod!.buildParts = () =>
      new Promise(resolve => {
        (window as any).finishBuild = () => resolve({ 'index.html': new Uint8Array([1]) });
      });
  });
  await update.click();
  await progress.filter({ hasText: /step 4 of 5.*building code parts/i }).waitFor();
  await page.clock.fastForward('25:01');
  await alert.filter({ hasText: /building code parts timed out/i }).waitFor();
  await page.evaluate(() => {
    (window as any).finishBuild();
    window.__kit.pod!.buildParts = async () => ({ 'index.html': new Uint8Array([1]) });
    HTMLImageElement.prototype.decode = () => new Promise(() => {});
  });
  await update.click();
  await progress.filter({ hasText: /step 5 of 5.*drawing the link preview/i }).waitFor();
  await page.locator('[data-look-host]').waitFor({ state: 'attached' });
  await page.clock.fastForward('01:31');
  await alert.filter({ hasText: /link preview timed out/i }).waitFor();
  assert.equal(await page.locator('[data-look-host]').count(), 0);
  assert.equal(await update.isEnabled(), true);
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  await page.close();
});

it('shows a connection error if the native account never answers, then lets the person retry', async () => {
  const { page, dialog, open, update, errors, requests } = await openUpdate();
  await page.keyboard.press('Escape');
  await page.clock.install();
  await page.evaluate(() => {
    const account = window.denKitShell!.account!;
    const fetch = account.fetch;
    account.fetch = () => {
      account.fetch = fetch;
      return new Promise(() => {});
    };
    account.abort = async () => {
      (window as any).__desktopTest.calls.push('aborted');
    };
  });
  await open();
  await dialog.getByText(/checking for a link/i).waitFor();
  await page.clock.fastForward('00:31');
  await dialog
    .getByRole('alert')
    .filter({ hasText: /connection/i })
    .waitFor();
  assert.ok(await page.evaluate(() => (window as any).__desktopTest.calls.includes('aborted')));
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await update.waitFor();
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  await page.close();
});
