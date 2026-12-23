// Test the lifetime of both picture sources without needing an encoder or a sharing dialog.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { panelVideo } from '../../../../src/screen/panel-video.ts';
import { pictures, type Shown } from '../../../../src/editor/record/pictures.ts';

vi.mock('../../../../src/screen/panel-video.ts', () => ({ panelVideo: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const drawn = { width: 640, height: 360 };
function capture() {
  const track = Object.assign(new EventTarget(), {
    enabled: true,
    stop: vi.fn(),
  }) as unknown as MediaStreamTrack;
  const page = { close: vi.fn() };
  const open = vi.fn();
  vi.stubGlobal(
    'MediaStreamTrackProcessor',
    class {
      readable = new ReadableStream({
        start(controller) {
          open(track.enabled);
          controller.enqueue(page);
          controller.close();
        },
      });
    },
  );
  return { track, page, open };
}

function direct() {
  const canvas = Object.assign(new EventTarget(), { isConnected: true });
  let resolve!: () => void;
  const closed = new Promise<void>(end => {
    resolve = end;
  });
  const stop = () => {
    canvas.isConnected = false;
    resolve();
  };
  vi.mocked(panelVideo).mockResolvedValueOnce({
    canvas: canvas as HTMLCanvasElement,
    closed,
    stop,
  });
  vi.stubGlobal(
    'VideoFrame',
    class {
      displayWidth = 1920;
      displayHeight = 1080;
      close() {}
    },
  );
  return (timeStamp: number) =>
    canvas.dispatchEvent(
      Object.defineProperty(new Event('paint'), 'timeStamp', { value: timeStamp }),
    );
}

describe('recorded pictures', () => {
  it('uses only the page for a window recording', async () => {
    const { track, page } = capture();
    const source = await pictures(track, drawn);
    expect(panelVideo).not.toHaveBeenCalled();
    expect(source.size).toEqual(drawn);
    expect(source.first).toBe(page);
    source.stop();
    expect(track.stop).toHaveBeenCalled();
  });

  it('keeps enough history for sound at high refresh rates, and stops with the take', async () => {
    const { track, open } = capture();
    const paint = direct();
    const source = await pictures(track, drawn, {} as Element);
    expect(source.size).toEqual({ width: 1920, height: 1080 });
    expect(track.enabled).toBe(false);
    const times: number[] = [];
    const following = source.follow(({ at }) => times.push(at));
    for (let i = 0; i < 144; i++) paint((1000 * i) / 144);
    expect(times.length).toBeGreaterThanOrEqual(30);
    expect(times.length).toBeLessThanOrEqual(60);
    const count = times.length;
    source.stop();
    paint(2000);
    await following;
    expect(times).toHaveLength(count);
    expect(track.stop).toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('resumes the same restricted page track when direct drawing stops', async () => {
    const { track, page, open } = capture();
    direct();
    const source = await pictures(track, drawn, {} as Element);
    const frames: Shown[] = [];
    const following = source.follow(frame => frames.push(frame));
    track.dispatchEvent(new Event('mute'));
    await following;
    expect(open).toHaveBeenCalledWith(true);
    expect(frames[0]?.frame).toBe(page);
    expect(track.stop).not.toHaveBeenCalled();
    source.stop();
  });
});
