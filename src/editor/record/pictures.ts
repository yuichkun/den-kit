// The host's own-page track grants and ends a recording. A live panel can supply higher-resolution
// pictures directly; if that stops working, continue on the same restricted track.
import { panelVideo } from '../../screen/panel-video.ts';
import { withDeadline } from '../../work/deadline.ts';
import { FPS, panelSize, videoSize } from './format.ts';
import { NotStarted } from './recorder.ts';

type Size = { width: number; height: number };
export interface Shown {
  frame: VideoFrame;
  /** When the picture was shown, on the page clock. */
  at: number;
}

export async function pictures(
  track: MediaStreamTrack,
  drawn: Size,
  panel?: Element,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const direct = panel && !track.muted ? await panelVideo(panel, panelSize, signal) : null;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  const readPage = () => {
    reader ??= (
      new MediaStreamTrackProcessor({ track }).readable as ReadableStream<VideoFrame>
    ).getReader();
    return reader.read();
  };
  let stopped = false;
  function stop() {
    stopped = true;
    if (direct) {
      track.removeEventListener('mute', direct.stop);
      direct.stop();
    }
    void reader?.cancel().catch(() => {});
    track.stop();
  }
  const snapshot = (canvas: HTMLCanvasElement, at: number) =>
    new VideoFrame(canvas, { timestamp: Math.round(at * 1000) });
  let first: VideoFrame | undefined;
  if (direct && track.muted) direct.stop();
  if (direct?.canvas.isConnected) {
    try {
      first = snapshot(direct.canvas, performance.now());
      track.addEventListener('mute', direct.stop);
      // The person can still stop sharing. Don't ask the browser to deliver two videos.
      track.enabled = false;
    } catch {
      first?.close();
      first = undefined;
      direct.stop();
    }
  }
  const size = first
    ? { width: first.displayWidth, height: first.displayHeight }
    : videoSize(drawn.width, drawn.height);
  if (!first)
    first = await withDeadline(5000, readPage).then(
      result => result.value,
      () => undefined,
    );
  if (!first || signal?.aborted || track.readyState === 'ended') {
    first?.close();
    stop();
    throw new NotStarted(
      'error',
      'den-kit got no picture of its screen. Try again or choose Audio.',
    );
  }
  async function follow(show: (picture: Shown) => void) {
    if (direct?.canvas.isConnected) {
      // Keep enough history for the sound clock even on high-refresh displays.
      let last = -Infinity;
      const paint = (event: Event) => {
        const at = event.timeStamp;
        if (stopped || !direct.canvas.isConnected || at - last < 1000 / (2 * FPS) - 1) return;
        last = at;
        try {
          show({ frame: snapshot(direct.canvas, at), at });
        } catch {
          direct.stop();
        }
      };
      direct.canvas.addEventListener('paint', paint);
      await direct.closed;
      direct.canvas.removeEventListener('paint', paint);
    }
    if (stopped) return;
    if (direct && !track.enabled) track.enabled = true;
    for (;;) {
      const { value, done } = await readPage();
      if (stopped) return value?.close();
      if (done) return;
      show({ frame: value, at: value.metadata?.().captureTime ?? performance.now() });
    }
  }
  return { size, first, follow, stop };
}
