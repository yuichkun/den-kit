import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { click, delayOf } from '../../../../src/editor/record/aac-delay.ts';

/** The click as an encoder that puts `delay` samples before the sound gives it back. */
const late = (delay: number) => {
  const sound = click();
  const out = new Float32Array(sound.length + delay);
  out.set(sound, delay);
  return out;
};

describe("how late the sound comes out of the computer's AAC encoder", () => {
  it('is where the click comes out, past where it went in', () => {
    expect(delayOf(late(2112))).toBe(2112);
    expect(delayOf(late(1024))).toBe(1024);
  });

  it('is none when the click comes out where it went in, or does not come out at all', () => {
    expect(delayOf(click())).toBe(0);
    expect(delayOf(new Float32Array(8192))).toBe(0);
    expect(delayOf(new Float32Array(0))).toBe(0);
  });

  it('is none when what comes out says nothing believable', () => {
    expect(delayOf(late(4097))).toBe(0);
  });
});

describe('measuring the AAC delay for video', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['encoder', 'decoder'])(
    'releases a stalled %s and measures again on retry',
    async stage => {
      vi.resetModules();
      const { aacDelay } = await import('../../../../src/editor/record/aac-delay.ts');
      vi.useFakeTimers();
      const closeEncoder = vi.fn();
      const closeDecoder = vi.fn();
      let stalled = true;
      const sound = late(2112);
      vi.stubGlobal(
        'AudioData',
        class {
          close() {}
        },
      );
      vi.stubGlobal(
        'AudioEncoder',
        class {
          configure() {}
          encode() {}
          async flush() {
            if (stalled && stage === 'encoder') return new Promise<void>(() => {});
          }
          close = closeEncoder;
        },
      );
      vi.stubGlobal(
        'AudioDecoder',
        class {
          readonly output: AudioDecoderInit['output'];
          constructor(init: AudioDecoderInit) {
            this.output = init.output;
          }
          configure() {}
          async flush() {
            if (stalled && stage === 'decoder') return new Promise<void>(() => {});
            this.output({
              numberOfFrames: sound.length,
              copyTo: (target: Float32Array) => target.set(sound),
              close() {},
            } as unknown as AudioData);
          }
          close = closeDecoder;
        },
      );

      const first = aacDelay();
      expect(aacDelay()).toBe(first);
      const failure = expect(first).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(10_000);
      await failure;
      expect(closeEncoder).toHaveBeenCalledOnce();
      expect(closeDecoder).toHaveBeenCalledTimes(stage === 'decoder' ? 1 : 0);
      stalled = false;
      await expect(aacDelay()).resolves.toBe(2112);
      await expect(aacDelay()).resolves.toBe(2112);
      expect(closeEncoder).toHaveBeenCalledTimes(2);
      expect(closeDecoder).toHaveBeenCalledTimes(stage === 'decoder' ? 2 : 1);
    },
  );

  it('keeps zero delay when the device cannot measure AAC', async () => {
    vi.resetModules();
    const { aacDelay } = await import('../../../../src/editor/record/aac-delay.ts');
    vi.stubGlobal('AudioEncoder', undefined);
    await expect(aacDelay()).resolves.toBe(0);
  });
});
