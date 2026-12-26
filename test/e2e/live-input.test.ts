// A real audio track through Chorus. Revoking permission makes Chromium end the track,
// as when the device goes away. Its test microphone beeps about once a second.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { openKit, outputPeak, startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false, fakeMicrophone: true });
});
after(() => h?.close());

async function chorus() {
  const { page, errors } = await openKit(h, {
    startScreen: true,
    start: false,
    query: '?rotateAfter=1',
    initScript: `
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.requests = [];
      navigator.mediaDevices.getUserMedia = async constraints => {
        window.requests.push(constraints.audio);
        return open(constraints);
      };`,
  });
  const mic = (on: boolean) =>
    on ? page.context().grantPermissions(['microphone']) : page.context().clearPermissions();
  await mic(true);
  await page.click('[data-card=chorus]');
  await page.getByTestId('view-ui').click();
  const input = page.getByTestId('test-signal');
  const banner = page.getByTestId('banner');
  await input.selectOption('input');
  const settled = () => page.evaluate(() => (window as any).__kit.engine.settled());
  const changed = async () => {
    await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
    await settled();
  };
  const requests = () => page.evaluate(() => (window as any).requests);
  await page.waitForFunction(() => (window as any).requests.length === 1);
  await settled();
  const unplug = async () => {
    await mic(false);
    await banner.waitFor();
    assert.match(await banner.innerText(), /Reconnect/);
    assert.equal(await input.inputValue(), 'disconnected');
  };
  return { page, errors, input, banner, mic, changed, requests, unplug };
}

it('hears the microphone again and clears the warning when the device returns', async () => {
  const { page, errors, input, banner, mic, changed, requests, unplug } = await chorus();
  assert.ok((await outputPeak(page, 1800)) > 0.1);
  await unplug();
  await changed();
  assert.equal((await requests()).length, 1);
  await mic(true);
  await changed();
  assert.equal(await input.inputValue(), 'input');
  assert.equal(await banner.count(), 0);
  assert.ok((await outputPeak(page, 1800)) > 0.1);
  const calls = await requests();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].groupId?.exact || calls[1].deviceId?.exact, 'requests the same device');

  await unplug();
  await input.selectOption('off');
  await mic(true);
  await changed();
  assert.equal(await banner.count(), 0);
  assert.equal((await requests()).length, 2, 'Silence cancels the wait for the device');
  assert.deepEqual(errors, []);
  await page.close();
});

it('waits for the same device even when a patch edit replaces the audio context', async () => {
  const { page, errors, input, banner, mic, changed, requests, unplug } = await chorus();
  await unplug();
  await mic(true);
  await page.evaluate(() => {
    // The computer's default points to a different device until the interface comes back.
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'audioinput', deviceId: 'default', groupId: 'other' } as MediaDeviceInfo,
    ];
  });
  await changed();
  const rewire = async (port: string) => {
    const rotations = await page.evaluate(port => {
      const k = (window as any).__kit;
      const rotations = k.engine.stats.rotations;
      k.commit([
        {
          op: 'connect',
          from: { node: 'in1', port },
          to: { node: 'out1', port },
          replace: true,
        },
      ]);
      return rotations;
    }, port);
    await page.waitForFunction(n => {
      const k = (window as any).__kit;
      return k.engine.stats.rotations > n && k.engine.currentHash === k.generated.value.hash;
    }, rotations);
  };
  await rewire('right');
  await page.evaluate(() => (window as any).__kit.commit([{ op: 'removeNode', id: 'in1' }]));
  await banner.waitFor({ state: 'hidden' });
  await changed();
  await page.keyboard.press('Control+KeyZ');
  await page.waitForFunction(() => {
    const k = (window as any).__kit;
    return k.doc.value.nodes.in1 && k.engine.currentHash === k.generated.value.hash;
  });
  await page.evaluate(() => (window as any).__kit.engine.settled());
  assert.equal((await requests()).length, 1, 'never opens a different default');
  assert.equal(await input.inputValue(), 'disconnected');
  await page.evaluate(() => Reflect.deleteProperty(navigator.mediaDevices, 'enumerateDevices'));
  await changed();
  assert.equal(await banner.count(), 0);
  assert.ok((await outputPeak(page, 1800)) > 0.1);
  await rewire('left');
  assert.equal((await requests()).length, 2, 'keeps the recovered device across context changes');
  assert.ok((await outputPeak(page, 1800)) > 0.1);
  await unplug();
  await mic(true);
  await input.selectOption('input');
  await page.evaluate(() => (window as any).__kit.engine.settled());
  assert.equal((await requests()).length, 3, 'can pick the current default directly');
  assert.equal(await banner.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

it('drops a late stream if another input is picked while the device reopens', async () => {
  const { page, errors, input, banner, mic, requests, unplug } = await chorus();
  await unplug();
  await mic(true);
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = async constraints => {
      const stream = await open(constraints);
      return new Promise(resolve => {
        (window as any).finish = () => {
          resolve(stream);
          return stream;
        };
      });
    };
    media.dispatchEvent(new Event('devicechange'));
    media.dispatchEvent(new Event('devicechange'));
  });
  await page.waitForFunction(() => (window as any).finish !== undefined);
  await input.selectOption('off');
  const active = await page.evaluate(async () => {
    const stream = (window as any).finish();
    await (window as any).__kit.engine.settled();
    return stream.active;
  });
  assert.equal(active, false);
  assert.equal((await requests()).length, 2, 'only one request at a time');
  assert.equal(await banner.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});
