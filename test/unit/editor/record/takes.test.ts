// Starting a recording (takes.ts): the sound runs first, the sound alone becomes a WAV file, and a video
// that cannot start says why. Making the video needs a browser's encoders (docs/development.md, "Checks and
// tests").
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ref } from 'vue';
import { availability, type Environment, type Feature } from '../../../../src/host/availability.ts';
import type { Host, PageVideo } from '../../../../src/host/index.ts';
import type { Heard } from '../../../../src/sound/tap.ts';
import { NotStarted } from '../../../../src/editor/record/recorder.ts';
import { beginTake } from '../../../../src/editor/record/takes.ts';
import { videoTake } from '../../../../src/editor/record/video-take.ts';

vi.mock('../../../../src/editor/record/video-take.ts', () => ({ videoTake: vi.fn() }));

/** A window of 1280 × 800 CSS pixels on a screen of one pixel each. */
beforeEach(() => {
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('devicePixelRatio', 1);
});
afterEach(() => vi.unstubAllGlobals());

function session(video: PageVideo | null, more: Partial<Environment> = {}, running = true) {
  let heard: (piece: Heard) => void = () => {};
  const stop = vi.fn(async () => {});
  const listen = vi.fn((to: (piece: Heard) => void) => {
    heard = to;
    return stop;
  });
  const environment: Environment = {
    host: (video ? { video } : {}) as Host,
    browser: { videoFile: 'yes', elementCapture: true },
    account: ['recording-unmarked'],
    ...more,
  };
  return {
    play: (left: number[], right: number[]) =>
      heard({ channels: [Float32Array.from(left), Float32Array.from(right)], madeAt: 0 }),
    stop,
    listen,
    engine: { listen } as never,
    engineMessage: ref('The audio device is busy.'),
    ensureAudio: vi.fn(async () => running),
    feature: <F extends Feature>(feature: F) => availability(feature, environment),
  };
}
const refusal = (begin: Promise<unknown>) =>
  begin.then(
    () => null,
    (error: unknown) => (error instanceof NotStarted ? [error.kind, error.message] : error),
  );

describe('starting a recording', () => {
  it('starts the sound for a recording of the sound alone, and says why when it does not start', async () => {
    const off = session(null, {}, false);
    expect(await refusal(beginTake(off, { target: 'audio' }, vi.fn()))).toEqual([
      'error',
      'The audio device is busy.',
    ]);
    expect(off.listen).not.toHaveBeenCalled();
  });

  it('records the sound alone as a WAV file of what the speakers got', async () => {
    const from = session(null);
    const take = await beginTake(from, { target: 'audio' }, vi.fn());
    from.play([0.25, 0.5], [-0.25, -0.5]);
    from.play([0.75], [-0.75]);
    const { file, extension } = await take.finish();
    expect(from.stop).toHaveBeenCalledOnce();
    expect(extension).toBe('wav');
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect([...new Float32Array(bytes.slice(58).buffer)]).toEqual([
      0.25, -0.25, 0.5, -0.5, 0.75, -0.75,
    ]);
  });

  it('says why a video cannot be recorded here, without asking the host', async () => {
    const start = vi.fn();
    const from = session({ start }, { browser: { videoFile: 'no', elementCapture: true } });
    expect(await refusal(beginTake(from, { target: 'window', mark: true }, vi.fn()))).toEqual([
      'warn',
      'This computer cannot make MP4 video.',
    ]);
    const noHost = session(null);
    expect(await refusal(beginTake(noHost, { target: 'window', mark: true }, vi.fn()))).toEqual([
      'warn',
      'den-kit cannot record its screen here.',
    ]);
    expect(start).not.toHaveBeenCalled();
  });

  it('asks the host for the window as large as the browser can draw it: twice its size on the screen', async () => {
    const start = vi.fn<PageVideo['start']>(async () => ({ is: 'declined' }));
    await refusal(beginTake(session({ start }), { target: 'window', mark: true }, vi.fn()));
    expect(start).toHaveBeenCalledExactlyOnceWith({ width: 2560, height: 1600 });
    vi.stubGlobal('devicePixelRatio', 3);
    await refusal(beginTake(session({ start }), { target: 'window', mark: true }, vi.fn()));
    expect(start).toHaveBeenLastCalledWith({ width: 3840, height: 2400 });
  });

  it('allows for the full display but only expands after sharing and before starting sound', async () => {
    vi.stubGlobal('screen', { width: 1920, height: 1080 });
    const screen = {} as Element;
    const enterFullScreen = vi.fn(async () => {});
    const track = { stop: vi.fn() } as unknown as MediaStreamTrack;
    const start = vi.fn<PageVideo['start']>(async () => track);
    const from = session({ start }, {}, false);
    const choice = { target: 'ui' as const, screen, mark: true, enterFullScreen };
    start.mockResolvedValueOnce({ is: 'declined' });
    expect(await refusal(beginTake(from, choice, vi.fn()))).toEqual(['declined', '']);
    expect(enterFullScreen).not.toHaveBeenCalled();
    expect(await refusal(beginTake(from, choice, vi.fn()))).toEqual([
      'error',
      'The audio device is busy.',
    ]);
    expect(start).toHaveBeenLastCalledWith({ width: 3840, height: 2160 });
    expect(enterFullScreen).toHaveBeenCalledOnce();
    expect(enterFullScreen).toHaveBeenCalledBefore(from.ensureAudio);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('restricts the video to the plugin and measures it after it has filled the recording area', async () => {
    const rect = vi.fn(() => ({ width: 535, height: 301 }));
    const screen = { getBoundingClientRect: rect } as unknown as Element;
    const target = {};
    const fromElement = vi.fn(async () => target);
    vi.stubGlobal('RestrictionTarget', { fromElement });
    const restrictTo = vi.fn(async () => {});
    const track = { restrictTo, stop: vi.fn() } as unknown as MediaStreamTrack;
    const start = vi.fn(async () => track);
    vi.mocked(videoTake).mockImplementationOnce(async (_, source, { size }) => {
      expect(source).toBe(track);
      expect(fromElement).toHaveBeenCalledWith(screen);
      expect(restrictTo).toHaveBeenCalledWith(target);
      expect(rect).not.toHaveBeenCalled();
      rect.mockReturnValue({ width: 1280, height: 720 });
      expect(size()).toEqual({ width: 1920, height: 1080 });
      return { finish: vi.fn() };
    });
    await beginTake(session({ start }), { target: 'ui', screen, mark: false }, vi.fn());
    expect(start).toHaveBeenCalledExactlyOnceWith({ width: 2560, height: 1600 });
    expect(rect).toHaveBeenCalledOnce();
  });

  it('asks the host for the picture before it starts the sound, and lets go of it when the sound does not start', async () => {
    const track = { stop: vi.fn() } as unknown as MediaStreamTrack;
    const order: string[] = [];
    const from = session({ start: async () => (order.push('picture'), track) }, {}, false);
    from.ensureAudio.mockImplementation(async () => (order.push('sound'), false));
    expect(await refusal(beginTake(from, { target: 'window', mark: true }, vi.fn()))).toEqual([
      'error',
      'The audio device is busy.',
    ]);
    expect(order).toEqual(['picture', 'sound']);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('says nothing when the person declined, and what the host says when it refused or failed', async () => {
    const begin = (start: PageVideo['start']) =>
      refusal(beginTake(session({ start }), { target: 'window', mark: true }, vi.fn()));
    expect(await begin(async () => ({ is: 'declined' }))).toEqual(['declined', '']);
    expect(
      await begin(async () => ({ is: 'refused', message: 'den-kit records only its own screen.' })),
    ).toEqual(['warn', 'den-kit records only its own screen.']);
    expect(await begin(async () => ({ is: 'error', message: 'No picture.' }))).toEqual([
      'error',
      'No picture.',
    ]);
  });
});
