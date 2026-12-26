// A 1 kHz tone through Chorus. Simulate the device list and unplug events so the
// browser exercises real audio tracks even on machines without a microphone.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(() => h?.close());

async function chorus(deviceId = 'default') {
  const { page, errors } = await openKit(h, {
    startScreen: true,
    start: false,
    query: '?rotateAfter=1',
  });
  await page.click('[data-card=chorus]');
  await page.getByTestId('view-ui').click();
  await page.evaluate(async deviceId => {
    const mic = window as any;
    mic.requests = [];
    mic.plugged = true;
    const current = () =>
      mic.plugged ? { deviceId, groupId: 'interface' } : { deviceId: 'default', groupId: 'other' };
    const context = new AudioContext();
    await context.resume();
    const out = context.createMediaStreamDestination();
    const tone = new OscillatorNode(context, { frequency: 1000 });
    tone.connect(new GainNode(context, { gain: 0.3 })).connect(out);
    tone.start();
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'audioinput', ...current() } as MediaDeviceInfo,
    ];
    navigator.mediaDevices.getUserMedia = async constraints => {
      mic.requests.push(constraints?.audio);
      const stream = out.stream.clone();
      const track = stream.getAudioTracks()[0]!;
      const device = current();
      track.getSettings = () => device;
      mic.track = track;
      return stream;
    };
  }, deviceId);
  const reconnect = () =>
    page.evaluate(() => {
      (window as any).plugged = true;
    });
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
    await page.evaluate(() => {
      const mic = window as any;
      mic.plugged = false;
      mic.track.stop();
      // stop() alone does not fire the event the browser sends on unplug.
      mic.track.dispatchEvent(new Event('ended'));
    });
    await banner.waitFor();
    assert.match(await banner.innerText(), /Reconnect/);
    assert.equal(await input.inputValue(), 'disconnected');
  };
  return { page, errors, input, banner, reconnect, changed, requests, unplug };
}

async function expectOutput(page: Page, mode: 'tone' | 'silent') {
  let peak = -1;
  for (let i = 0; i < 20; i++) {
    peak = await outputPeak(page);
    if (mode === 'tone' ? peak > 0.1 : peak >= 0 && peak < 0.001) return;
  }
  assert.fail(`Expected ${mode} but measured a peak of ${peak}`);
}

it('hears the microphone again and clears the warning when the device returns', async () => {
  const { page, errors, input, banner, reconnect, changed, requests, unplug } = await chorus('usb');
  await expectOutput(page, 'tone');
  await unplug();
  await changed();
  await expectOutput(page, 'silent');
  assert.equal((await requests()).length, 1);
  await reconnect();
  await changed();
  assert.equal(await input.inputValue(), 'input');
  assert.equal(await banner.count(), 0);
  await expectOutput(page, 'tone');
  const calls = await requests();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].deviceId.exact, 'usb');

  await unplug();
  await input.selectOption('off');
  await reconnect();
  await changed();
  assert.equal(await banner.count(), 0);
  assert.equal((await requests()).length, 2, 'Silence cancels the wait for the device');
  assert.deepEqual(errors, []);
  await page.close();
});

it('waits for the same device even when a patch edit replaces the audio context', async () => {
  const { page, errors, input, banner, reconnect, changed, requests, unplug } = await chorus();
  await unplug();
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
  await reconnect();
  await changed();
  assert.equal(await banner.count(), 0);
  await expectOutput(page, 'tone');
  assert.equal((await requests())[1].groupId.exact, 'interface');
  await rewire('left');
  assert.equal((await requests()).length, 2, 'keeps the recovered device across context changes');
  await expectOutput(page, 'tone');
  await unplug();
  await input.selectOption('input');
  await page.evaluate(() => (window as any).__kit.engine.settled());
  assert.equal((await requests()).length, 3, 'can pick the current default directly');
  assert.equal(await banner.count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

it('drops a late stream if another input is picked while the device reopens', async () => {
  const { page, errors, input, banner, reconnect, requests, unplug } = await chorus();
  await unplug();
  await reconnect();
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
