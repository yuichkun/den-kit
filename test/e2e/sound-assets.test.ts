// Audio assets and the safety stage in a real browser, measured from the output
// (nothing has to be heard): a sampler plays an audio asset of the work, sound
// files dropped on the patch become Samplers that play them, a codebox plays an
// asset through @den-kit/assets, pointing a sampler at another sound that fits
// does not recompile, a longer sound plays to its end after one recompile, a
// sound that arrives while a sampler's gate is on plays from its start (when the
// work opens again, too), loops stay together and keep their channels through
// failed compiles, and broken audio (NaN) is muted before the speakers.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { toneWav } from '../../src/editor/story-tone.ts';
import {
  openKit,
  outputPeak,
  recordOutput,
  reloadKit,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

type K = { __kit: any };
let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
async function ready() {
  const { page } = await openKit(h, {});
  await waitCompiled(page);
  await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode, null, {
    timeout: 60000,
  });
  return page;
}
async function settle(page: Page) {
  await page.waitForFunction(
    () => {
      const k = (window as unknown as K).__kit;
      return k.compile.value.is !== 'waiting' && k.compile.value.is !== 'compiling';
    },
    null,
    { timeout: 60000 },
  );
  await page.waitForTimeout(300);
}
/** A mono 16-bit WAV of a sine (or silence), in base64 (to hand to the page): `frames` long, silent before `from`. */
function wav(amplitude: number, frames = 24000, from = 0): string {
  return Buffer.from(toneWav(amplitude, frames, from)).toString('base64');
}
/** Adds a mono 16-bit WAV of a sine (or silence) as an asset; returns its path. */
async function addWav(
  page: Page,
  name: string,
  amplitude: number,
  frames?: number,
  from?: number,
): Promise<string> {
  return page.evaluate(
    async ({ wav, name }) => {
      const k = (window as unknown as K).__kit;
      const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
      const meta = await k.addAssetFile(new File([bytes], name, { type: 'audio/wav' }));
      return meta.id as string;
    },
    { wav: wav(amplitude, frames, from), name },
  );
}
/** Drops files on the patch at a point of the page, as a drag from the desktop ends. */
async function dropOnPatch(
  page: Page,
  files: Array<{ name: string; amplitude: number }>,
  at: { x: number; y: number },
) {
  await page.evaluate(
    ({ files, at }) => {
      const dt = new DataTransfer();
      for (const f of files)
        dt.items.add(
          new File([Uint8Array.from(atob(f.wav), c => c.charCodeAt(0))], f.name, {
            type: 'audio/wav',
          }),
        );
      const target = document.querySelector('[data-testid=sound-view] .vue-flow__pane')!;
      for (const type of ['dragover', 'drop'])
        target.dispatchEvent(
          new DragEvent(type, {
            dataTransfer: dt,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          }),
        );
    },
    { files: files.map(f => ({ name: f.name, wav: wav(f.amplitude) })), at },
  );
}

/** A codebox that loops assets/tone.wav. */
const TONE_BOX = `import { defineSubgraph, f64, state, type Node } from '@unworklet/core';
import { audio } from '@den-kit/assets';

export default defineSubgraph((config: { sampleRate: number }) => {
  const tone = audio('assets/tone.wav');
  const position = state.f64(0).named('position');
  return {
    tick(i: { in: Node<'f32'> }) {
      const p = position.read();
      position.write(p.add(1).mod(f64(tone.length()).max(1)));
      return { out: tone.read(0, p) };
    },
  };
});
`;

describe('audio assets in the sound', () => {
  it('previews one file through the master without changing the patch or its inputs', async () => {
    const page = await ready();
    await addWav(page, 'tone.wav', 0.5, 48000 * 8);
    await addWav(page, 'quiet.wav', 0, 48000 * 2);
    const state = () =>
      kit(page, k => ({
        revision: k.doc.value.revision,
        history: k.history.size,
        swaps: k.engine.stats.swaps,
        input: k.input.value,
        midi: k.midiState.value,
      }));
    const initial = await state();
    await page.getByTestId('assets-tab').click();
    const tone = page.getByRole('button', { name: 'Preview tone.wav' });
    const quiet = page.getByRole('button', { name: 'Preview quiet.wav' });
    const silence = async () => {
      await page.waitForTimeout(150);
      assert.ok((await outputPeak(page)) < 0.001);
    };
    await silence();
    await kit(page, k => k.engine.setVolume(0.5));
    await tone.click();
    const peak = await outputPeak(page, 600);
    assert.ok(peak > 0.22 && peak < 0.28, `the master halves the level (peak ${peak})`);
    await kit(page, k => k.engine.setVolume(0));
    await silence();
    await kit(page, k => k.engine.setVolume(1));
    assert.ok((await outputPeak(page)) > 0.45);
    await quiet.click();
    await tone.waitFor();
    await silence();
    await tone.click();
    await page.getByRole('button', { name: 'Stop tone.wav' }).click();
    await silence();
    await tone.click();
    await page.getByTestId('assets-close').click();
    await silence();
    await page.getByTestId('assets-open').click();
    await kit(page, k => k.noteOn(48, 80, 'external'));
    await tone.click();
    await page.getByTestId('inspector-tab').click();
    assert.deepEqual(await kit(page, k => k.engine.heldNotes), [48]);
    assert.ok((await outputPeak(page)) > 0.005, 'the patch still plays the held note');
    await kit(page, k => k.noteOff(48, 'external'));
    assert.deepEqual(await state(), initial);
    await page.close();
  });

  it('cancels a loading preview on deletion, work switch or stop, even after sound resumes', async () => {
    const page = await ready();
    await addWav(page, 'tone.wav', 0.5, 48000 * 4);
    await page.getByTestId('assets-tab').click();
    const tone = page.getByRole('button', { name: 'Preview tone.wav' });
    // Hold play until the action that cancels it. A stale attempt must lose
    // its URL and its connection to the speakers as soon as it is cancelled.
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        return new Promise((resolve, reject) => {
          (window as unknown as K).__kit.releaseAudio = () => {
            if (this.hasAttribute('src')) void play.call(this).then(resolve, reject);
            else reject(new DOMException('Stopped', 'AbortError'));
            return this.hasAttribute('src');
          };
        });
      };
    });
    const cancelled = async () => {
      assert.equal(await kit(page, k => k.releaseAudio()), false, 'the loading sound was released');
      await page.waitForTimeout(120);
      assert.ok((await outputPeak(page)) < 0.001);
    };
    await tone.click();
    await page.keyboard.press('Control+Period');
    await tone.waitFor();
    assert.equal(await kit(page, k => k.soundStopped.value), true);
    await kit(page, k => k.engine.resume());
    await cancelled();

    await tone.click();
    assert.equal(
      await kit(page, k => k.commit([{ op: 'removeAsset', id: 'assets/tone.wav' }]).ok),
      true,
    );
    await kit(page, k => k.undo());
    await cancelled();

    await tone.click();
    await kit(page, k => k.replace(k.doc.value, 'Another work'));
    await cancelled();
    await page.close();
  });

  it('stops the old preview but keeps one started while the next work compiles', async () => {
    const page = await ready();
    await addWav(page, 'tone.wav', 0.4, 48000 * 20);
    await page.getByTestId('assets-tab').click();
    const preview = page.getByRole('button', { name: 'Preview tone.wav' });
    await preview.click();
    assert.ok((await outputPeak(page, 600)) > 0.1);
    await kit(page, k => {
      k.replace(k.doc.value, 'Another work');
      const compile = k.compiler.compile.bind(k.compiler);
      k.compiler.compile = async (...args: unknown[]) => {
        const sound = await compile(...args);
        await new Promise(resolve => (k.releaseCompile = resolve));
        return sound;
      };
    });
    await page.waitForFunction(() => !!(window as unknown as K).__kit.releaseCompile);
    await preview.waitFor();
    assert.ok((await outputPeak(page)) < 0.001);
    await preview.click();
    await kit(page, k => k.releaseCompile());
    await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode);
    assert.ok((await outputPeak(page, 800)) > 0.1, 'the new preview keeps playing');
    await page.getByRole('button', { name: 'Stop tone.wav' }).click();
    await page.close();
  });

  it('shows the saved release time when opening and editing a Sampler', async () => {
    const page = await ready();
    await kit(page, k => {
      k.commit([{ op: 'addNode', node: { id: 'sampler1', type: 'den.samplePlayer' } }]);
      k.select(['sampler1']);
    });
    const release = page.locator('[data-config="releaseMs"]');
    assert.equal(await release.inputValue(), '5');
    assert.ok(
      await kit(page, k => {
        const saved = JSON.parse(JSON.stringify(k.doc.value));
        delete saved.nodes.sampler1.config.releaseMs;
        const opened = k.importText(JSON.stringify(saved));
        k.select(['sampler1']);
        return opened;
      }),
    );
    assert.equal(await release.inputValue(), '0');
    await release.fill('12');
    await release.press('Escape');
    assert.equal(await release.inputValue(), '0');
    await release.fill('12');
    await release.blur();
    assert.equal(await kit(page, k => k.doc.value.nodes.sampler1.config.releaseMs), 12);
    await kit(page, k => k.undo());
    assert.equal(await release.inputValue(), '0');
    await page.close();
  });

  it('a sampler plays its sound; pointing it at another sound sends new samples without recompiling', async () => {
    const page = await ready();
    const tone = await addWav(page, 'tone.wav', 0.5);
    const quiet = await addWav(page, 'quiet.wav', 0);
    assert.equal(
      await kit(
        page,
        k =>
          k.commit([
            {
              op: 'addNode',
              node: {
                id: 'sampler1',
                type: 'den.samplePlayer',
                config: { sound: 'assets/tone.wav', loop: true },
              },
            },
            {
              op: 'connect',
              from: { node: 'sampler1', port: 'out' },
              to: { node: 'out1', port: 'left' },
              replace: true,
            },
          ]).ok,
      ),
      true,
    );
    assert.equal(tone, 'assets/tone.wav');
    await settle(page);
    assert.ok((await outputPeak(page, 200)) < 0.001, 'silent until its gate is on');
    await kit(page, k =>
      k.commit([{ op: 'setValue', node: 'sampler1', port: 'gate', value: true }]),
    );
    await page.waitForTimeout(200);
    const playing = await outputPeak(page, 300);
    assert.ok(playing > 0.1, `the sampler plays its sound (peak ${playing})`);
    // Another sound: no new program, new samples, and the held gate plays them from their start.
    const before = await kit(page, k => ({
      hash: k.engine.currentHash,
      created: k.engine.stats.created,
    }));
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'sampler1', key: 'sound', value: 'assets/quiet.wav' }]),
    );
    await settle(page);
    assert.deepEqual(
      await kit(page, k => ({ hash: k.engine.currentHash, created: k.engine.stats.created })),
      before,
    );
    assert.ok((await outputPeak(page, 300)) < 0.001, `now ${quiet} plays`);
    // Back to the tone with the gate still on: it plays again, still without recompiling.
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'sampler1', key: 'sound', value: 'assets/tone.wav' }]),
    );
    await settle(page);
    assert.ok((await outputPeak(page, 300)) > 0.1, 'the tone again');
    assert.equal(await kit(page, k => k.engine.stats.created), before.created);
    await page.close();
  });

  it('starts two loops together and keeps their channels when a later patch fails to compile', async () => {
    const page = await ready();
    await addWav(page, 'left.wav', 0.25, 96000);
    await addWav(page, 'right.wav', 0.5, 96000);
    await addWav(page, 'quiet.wav', 0);
    const added = await kit(
      page,
      k =>
        k.commit(
          ['left', 'right'].flatMap(side => [
            {
              op: 'addNode',
              node: {
                id: side,
                type: 'den.samplePlayer',
                config: { sound: 'assets/' + side + '.wav', loop: true },
                values: { gate: true },
              },
            },
            {
              op: 'connect',
              from: { node: side, port: 'out' },
              to: { node: 'out1', port: side },
              replace: true,
            },
          ]),
        ).ok,
    );
    assert.ok(added);
    await page.waitForFunction(() => {
      const k = (window as unknown as K).__kit;
      return k.compile.value.is === 'ok' && k.engine.currentHash === k.generated.value.hash;
    });
    await kit(page, k => k.engine.settled());
    await page.waitForTimeout(100);
    const [left, right] = (await recordOutput(page, 4800)).patch;
    assert.ok(Math.max(...left) > 0.24);
    // The two files have the same waveform except for level and 16-bit rounding.
    assert.ok(left.every((sample, i) => Math.abs(2 * sample - right[i]!) < 0.0001));

    const removed = await kit(page, k => {
      const first = k.generated.value.assets[0].node;
      const bad = k.commit([
        { op: 'removeNode', id: first },
        { op: 'removeAsset', id: 'assets/' + first + '.wav' },
        {
          op: 'addNode',
          node: {
            id: 'broken',
            type: 'kit.codebox',
            code: "import { defineSubgraph, type Node } from '@unworklet/core'; export default defineSubgraph(() => ({ tick(i: { in: Node<'f32'> }) { return { out: missing } } }));",
          },
        },
        { op: 'connect', from: { node: 'broken', port: 'out' }, to: { node: 'out1', port: first } },
      ]);
      if (!bad.ok) throw new Error(bad.error.message);
      return first;
    });
    assert.equal((await waitCompiled(page)).status, 'error');
    assert.ok(
      await page.evaluate(
        first =>
          (window as unknown as K).__kit.commit([
            {
              op: 'setConfig',
              node: first === 'left' ? 'right' : 'left',
              key: 'sound',
              value: 'assets/quiet.wav',
            },
          ]).ok,
        removed,
      ),
    );
    await kit(page, k => k.engine.settled());
    const channels = (await recordOutput(page, 4800)).patch;
    assert.ok(
      Math.max(...channels[removed === 'left' ? 0 : 1]) > 0.24,
      'the removed Sampler still plays',
    );
    assert.ok(
      channels[removed === 'left' ? 1 : 0].every(sample => sample === 0),
      'the remaining Sampler plays the new file',
    );
    await page.close();
  });

  it('a sound longer than 1.4 s plays to its end after one recompile; a shorter one after it needs none', async () => {
    const page = await ready();
    await addWav(page, 'short.wav', 0.5);
    // Three seconds: silent for two, then a tone, so that only frames past 1.4 s are heard.
    await addWav(page, 'long.wav', 0.5, 144000, 96000);
    assert.equal(
      await kit(
        page,
        k =>
          k.commit([
            {
              op: 'addNode',
              node: {
                id: 'sampler1',
                type: 'den.samplePlayer',
                config: { sound: 'assets/short.wav', loop: false },
              },
            },
            {
              op: 'connect',
              from: { node: 'sampler1', port: 'out' },
              to: { node: 'out1', port: 'left' },
              replace: true,
            },
          ]).ok,
      ),
      true,
    );
    await settle(page);
    const holds = () => kit(page, k => k.generated.value.assets[0].capacity);
    assert.equal(await holds(), 65536);
    const created = await kit(page, k => k.engine.stats.created);
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'sampler1', key: 'sound', value: 'assets/long.wav' }]),
    );
    await page.waitForFunction(
      () => (window as unknown as K).__kit.generated.value.assets[0].capacity >= 144000,
      null,
      { timeout: 30000 },
    );
    await settle(page);
    assert.equal(await holds(), 147456);
    assert.ok(
      (await kit(page, k => k.engine.stats.created)) > created,
      'the longer sound recompiles',
    );
    await kit(page, k =>
      k.commit([{ op: 'setValue', node: 'sampler1', port: 'gate', value: true }]),
    );
    assert.ok((await outputPeak(page, 1500)) < 0.001, 'silent for its first two seconds');
    await page.waitForTimeout(600);
    const tail = await outputPeak(page, 400);
    assert.ok(tail > 0.1, `the tone past 1.4 s plays (peak ${tail})`);
    // Back to the short sound: it fits, so no recompile and the resident stays as it is.
    const after = await kit(page, k => k.engine.stats.created);
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'sampler1', key: 'sound', value: 'assets/short.wav' }]),
    );
    await settle(page);
    assert.equal(await kit(page, k => k.engine.stats.created), after);
    assert.equal(await holds(), 147456);
    await page.close();
  });

  it("other contents in a sound's place, longer than its Sampler holds, recompile once", async () => {
    const page = await ready();
    await addWav(page, 'short.wav', 0.5);
    const long = await page.evaluate(
      async wav => {
        const k = (window as unknown as K).__kit;
        const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
        const meta = await k.addAssetFile(new File([bytes], 'long.wav', { type: 'audio/wav' }));
        return { hash: meta.hash as string, bytes: meta.bytes as number };
      },
      wav(0.5, 144000),
    );
    // Another Sampler plays the long sound, so its length is already known when it takes the short one's place.
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: { id: 'sampler1', type: 'den.samplePlayer', config: { sound: 'assets/short.wav' } },
        },
        {
          op: 'addNode',
          node: { id: 'sampler2', type: 'den.samplePlayer', config: { sound: 'assets/long.wav' } },
        },
        {
          op: 'connect',
          from: { node: 'sampler1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
        {
          op: 'connect',
          from: { node: 'sampler2', port: 'out' },
          to: { node: 'out1', port: 'right' },
          replace: true,
        },
      ]),
    );
    const holds = (node: string) =>
      page.evaluate(
        node =>
          (window as unknown as K).__kit.generated.value.assets.find(
            (a: { node?: string }) => a.node === node,
          ).capacity as number,
        node,
      );
    await page.waitForFunction(
      () =>
        (window as unknown as K).__kit.generated.value.assets.some(
          (a: { capacity: number }) => a.capacity >= 144000,
        ),
      null,
      { timeout: 30000 },
    );
    await settle(page);
    assert.equal(await holds('sampler1'), 65536);
    assert.equal(await holds('sampler2'), 147456);
    const created = await kit(page, k => k.engine.stats.created);
    const replaced = await page.evaluate(
      contents =>
        (window as unknown as K).__kit.commit([
          { op: 'replaceAsset', id: 'assets/short.wav', contents },
        ]).ok,
      long,
    );
    assert.equal(replaced, true);
    await page.waitForFunction(
      () =>
        (window as unknown as K).__kit.generated.value.assets.every(
          (a: { capacity: number }) => a.capacity >= 144000,
        ),
      null,
      { timeout: 30000 },
    );
    await settle(page);
    assert.equal(await holds('sampler1'), 147456);
    assert.ok((await kit(page, k => k.engine.stats.created)) > created, 'it recompiles');
    await page.close();
  });

  it('a sampler whose gate is on, and a codebox, play their sounds when the work opens again', async () => {
    const page = await ready();
    await addWav(page, 'tone.wav', 0.5);
    const placed = await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'sampler1',
            type: 'den.samplePlayer',
            config: { sound: 'assets/tone.wav', loop: true },
            values: { gate: true },
          },
        },
        {
          op: 'connect',
          from: { node: 'sampler1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    assert.equal(placed.ok, true, JSON.stringify(placed.error));
    await settle(page);
    assert.ok((await outputPeak(page, 300)) > 0.1, 'the sampler plays before the work is closed');
    const reopen = async () => {
      await kit(page, k => k.saveNow());
      await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
      await reloadKit(page);
      await page.waitForFunction(() => (window as unknown as K).__kit !== undefined, null, {
        timeout: 60000,
      });
      await page.click('[data-testid=start-overlay]');
      await waitCompiled(page);
      await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode, null, {
        timeout: 60000,
      });
      await page.evaluate(() => (window as unknown as K).__kit.engine.settled());
      await page.waitForTimeout(300);
    };
    await reopen();
    assert.equal(await kit(page, k => k.doc.value.nodes.sampler1.values.gate), true);
    const sampler = await outputPeak(page, 500);
    assert.ok(sampler > 0.1, `the sampler plays when the work opens again (peak ${sampler})`);
    // A codebox reads the asset when the work opens again, too.
    const boxed = await page.evaluate(
      code =>
        (window as unknown as K).__kit.commit([
          { op: 'removeNode', id: 'sampler1' },
          { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
          {
            op: 'connect',
            from: { node: 'box1', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]),
      TONE_BOX,
    );
    assert.equal(boxed.ok, true, JSON.stringify(boxed.error));
    await settle(page);
    await reopen();
    const box = await outputPeak(page, 500);
    assert.ok(box > 0.1, `the codebox plays when the work opens again (peak ${box})`);
    await page.close();
  });

  it('sound files dropped on the patch become Samplers that play them, where they were dropped; one undo takes the drop back', async () => {
    const page = await ready();
    const samplers = () =>
      kit(page, k =>
        Object.values<any>(k.doc.value.nodes)
          .filter(n => n.type === 'den.samplePlayer')
          .map(n => ({ id: n.id, label: n.label, config: n.config, pos: n.pos })),
      );
    const sounds = () =>
      kit(page, k => Object.keys(k.doc.value.files).filter(p => p.startsWith('assets/')));
    const box = (await page.locator('[data-testid=sound-view]').boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await dropOnPatch(
      page,
      [
        { name: 'tone.wav', amplitude: 0.5 },
        { name: 'quiet.wav', amplitude: 0 },
      ],
      at,
    );
    await page.waitForFunction(
      () =>
        Object.values<any>((window as unknown as K).__kit.doc.value.nodes).filter(
          n => n.type === 'den.samplePlayer',
        ).length === 2,
    );
    const made = await samplers();
    assert.deepEqual(
      made.map((n: any) => [n.label, n.config]),
      [
        ['tone', { sound: 'assets/tone.wav', loop: false, releaseMs: 5 }],
        ['quiet', { sound: 'assets/quiet.wav', loop: false, releaseMs: 5 }],
      ],
    );
    assert.deepEqual(await sounds(), ['assets/tone.wav', 'assets/quiet.wav']);
    // The first lands where the files were dropped (drawn there), the next below it; both are selected.
    const drawn = (await page.locator(`.vue-flow__node[data-id="${made[0].id}"]`).boundingBox())!;
    assert.ok(
      at.x >= drawn.x && at.x <= drawn.x + drawn.width && at.y >= drawn.y - 24,
      `the Sampler is drawn at the drop: ${JSON.stringify({ at, drawn })}`,
    );
    assert.equal(
      await page
        .locator(`.vue-flow__node[data-id="${made[0].id}"]`)
        .innerText()
        .then(t => /tone/.test(t)),
      true,
    );
    assert.deepEqual([made[1].pos.x - made[0].pos.x, made[1].pos.y - made[0].pos.y], [0, 144]);
    assert.deepEqual(
      await kit(page, k => k.selection.value),
      made.map((n: any) => n.id),
    );
    // The dropped sound plays, with no step in between.
    const tone = made[0].id as string;
    await page.evaluate(
      tone =>
        (window as unknown as K).__kit.commit([
          {
            op: 'connect',
            from: { node: tone, port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
          { op: 'setConfig', node: tone, key: 'loop', value: true },
        ]),
      tone,
    );
    await settle(page);
    await page.evaluate(
      tone =>
        (window as unknown as K).__kit.commit([
          { op: 'setValue', node: tone, port: 'gate', value: true },
        ]),
      tone,
    );
    await page.waitForTimeout(200);
    const playing = await outputPeak(page, 300);
    assert.ok(playing > 0.1, `the dropped sound plays (peak ${playing})`);
    // ⌘Z takes back the two steps made after the drop, then, in one step, the whole drop.
    await kit(page, k => k.undo());
    await kit(page, k => k.undo());
    assert.equal((await samplers()).length, 2);
    await kit(page, k => k.undo());
    assert.deepEqual(await samplers(), []);
    assert.deepEqual(await sounds(), []);
    // A file that is not a sound is left out with a reason.
    await page.evaluate(at => {
      const dt = new DataTransfer();
      dt.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }));
      document.querySelector('[data-testid=sound-view] .vue-flow__pane')!.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          clientX: at.x,
          clientY: at.y,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, at);
    await page.waitForSelector('[data-testid=toast]:has-text("is not a sound file")');
    assert.deepEqual(await sounds(), []);
    await page.close();
  });

  it('a codebox plays an audio asset through @den-kit/assets', async () => {
    const page = await ready();
    await addWav(page, 'tone.wav', 0.5);
    const code = TONE_BOX;
    const r = await page.evaluate(
      code =>
        (window as unknown as K).__kit.commit([
          { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
          {
            op: 'connect',
            from: { node: 'box1', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]),
      code,
    );
    assert.equal(r.ok, true, JSON.stringify(r.error));
    await settle(page);
    const status = await kit(page, k => ({
      status: k.compile.value.is,
      issues: k.compileIssues.value,
    }));
    assert.equal(status.status, 'ok', JSON.stringify(status));
    const peak = await outputPeak(page, 400);
    assert.ok(peak > 0.1, `the codebox plays the asset (peak ${peak})`);
    await page.close();
  });

  it('a codebox reading a path that is not in the work is marked on the patch and in its Problems', async () => {
    const page = await ready();
    await addWav(page, 'Kick.wav', 0.5);
    const code = (
      path: string,
    ) => `import { defineSubgraph, f64, state, type Node } from '@unworklet/core';
import { audio } from '@den-kit/assets';

export default defineSubgraph((config: { sampleRate: number }) => {
  const tone = audio('${path}');
  const position = state.f64(0).named('position');
  return {
    tick(i: { in: Node<'f32'> }) {
      const p = position.read();
      position.write(p.add(1).mod(f64(tone.length()).max(1)));
      return { out: tone.read(0, p) };
    },
  };
});
`;
    let added = false;
    for (const [path, near] of [
      ['assets/kick.wav', 'assets/Kick.wav'],
      ['Kick.wav', 'assets/Kick.wav'],
    ] as const) {
      const ops: unknown[] = added
        ? [{ op: 'setCode', node: 'box1', code: code(path) }]
        : [
            {
              op: 'addNode',
              node: { id: 'box1', type: 'kit.codebox', code: code(path), pos: { x: 0, y: 600 } },
            },
            {
              op: 'connect',
              from: { node: 'box1', port: 'out' },
              to: { node: 'out1', port: 'left' },
              replace: true,
            },
          ];
      added = true;
      const r: { ok: boolean; error?: unknown } = await page.evaluate(
        ops => (window as unknown as K).__kit.commit(ops),
        ops,
      );
      assert.equal(r.ok, true, JSON.stringify(r.error));
      await settle(page);
      const issues = await kit(page, k =>
        k.issues.value.filter((i: { node?: string }) => i.node === 'box1'),
      );
      assert.equal(issues.length, 1, JSON.stringify(issues));
      assert.equal(issues[0].code, 'missing-asset');
      assert.equal(issues[0].line, 5);
      assert.ok(issues[0].message.includes(`"${path}"`), issues[0].message);
      assert.ok(issues[0].message.includes(`"${near}"`), issues[0].message);
      await page.locator('.vue-flow__node[data-id="box1"] .badge').waitFor();
      await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
      const problem = page.locator('[data-testid=codebox-issue]').first();
      await problem.waitFor();
      assert.match(await problem.innerText(), /L5[\s\S]*not in the work/);
      await page.keyboard.press('Escape');
      await page.locator('[data-testid=codebox-editor]').waitFor({ state: 'detached' });
    }
    await page.close();
  });

  it('broken audio (NaN) is reported and muted before the speakers', async () => {
    const page = await ready();
    const code = `import { defineSubgraph, f32, type Node } from '@unworklet/core';

export default defineSubgraph(() => ({
  tick(i: { in: Node<'f32'> }) {
    return { out: f32(0).div(f32(0)) };
  },
}));
`;
    await page.evaluate(
      code =>
        (window as unknown as K).__kit.commit([
          { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
          {
            op: 'connect',
            from: { node: 'box1', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]),
      code,
    );
    await settle(page);
    await page.waitForFunction(
      () => (window as unknown as K).__kit.engine.stats.healthEvents > 0,
      null,
      { timeout: 15000 },
    );
    const peak = await outputPeak(page, 300);
    assert.ok(Number.isFinite(peak) && peak <= 0.99, `post-safety peak ${peak}`);
    assert.ok(
      await kit(page, k =>
        k.toasts.value.some((t: { text: string }) => /runaway|NaN/.test(t.text)),
      ),
    );
    await page.close();
  });
});
