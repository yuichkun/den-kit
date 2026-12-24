// Pictures of den-kit's tab, for the AI (the ScreenCapture interface) in a
// browser: the person lets the AI see the screen (a click; the browser asks to
// share this tab, and shows that it is shared), and den-kit keeps the tab's
// video (own-tab.ts) and takes a frame when the AI looks.
import { cropRect } from '../src/ai/seeing.ts';
import type { Absent, ScreenCapture } from '../src/host/index.ts';
import { absent } from '../src/host/part.ts';
import { pictureBytes } from '../src/screen/encode.ts';
import { canShareTab, ownTab } from './own-tab.ts';

export function tabCapture(): ScreenCapture | Absent {
  if (!canShareTab())
    return absent({
      reason: 'This browser cannot share a tab (Chrome or Edge on a computer can).',
    });
  let track: MediaStreamTrack | null = null;
  let video: HTMLVideoElement | null = null;
  const ended = new Set<() => void>();
  const release = () => {
    track = null;
    if (video) {
      video.srcObject = null;
      video = null;
    }
  };
  async function frame(): Promise<ImageBitmap> {
    const Capture = (
      globalThis as unknown as {
        ImageCapture?: new (t: MediaStreamTrack) => { grabFrame(): Promise<ImageBitmap> };
      }
    ).ImageCapture;
    if (Capture && track) {
      try {
        return await new Capture(track).grabFrame();
      } catch {
        /* fall back to the video */
      }
    }
    if (!video || !video.videoWidth) throw new Error('No picture from the shared tab yet.');
    return createImageBitmap(video);
  }
  return {
    source: 'tab',
    asking: 'Choose “this tab” in the browser’s dialog.',
    title: on =>
      on
        ? 'The AI can see this tab as you see it when it looks (click to stop sharing)'
        : 'Let the AI see the screen as you see it (the browser asks to share this tab)',
    async start() {
      const tab = await ownTab({ frameRate: 4 });
      switch (tab.is) {
        case 'declined':
          return {
            is: 'refused',
            message: 'Not shared: the AI sees the plugin re-drawn and the patch in words.',
          };
        case 'other':
          return {
            is: 'refused',
            message:
              'That was not this tab: den-kit only looks at its own tab. Try again and pick “this tab”.',
          };
        case 'empty':
          return { is: 'error', message: 'The browser shared no picture.' };
        case 'error': {
          const why = tab.error instanceof Error ? tab.error.message : String(tab.error);
          return { is: 'error', message: `Could not share the tab: ${why}` };
        }
      }
      const { stream, track: got } = tab;
      got.addEventListener('ended', () => {
        release();
        for (const listener of ended) listener();
      });
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = stream;
      try {
        await v.play();
      } catch {
        /* frames still come through ImageCapture */
      }
      track = got;
      video = v;
      return true;
    },
    stop() {
      track?.stop();
      release();
    },
    async picture(rect, maxSide) {
      if (!track) throw new Error('The screen is not shared.');
      const shot = await frame();
      try {
        const c = cropRect(
          { width: shot.width, height: shot.height },
          { width: window.innerWidth, height: window.innerHeight },
          rect,
          maxSide,
        );
        const canvas = document.createElement('canvas');
        canvas.width = c.dw;
        canvas.height = c.dh;
        canvas.getContext('2d')!.drawImage(shot, c.sx, c.sy, c.sw, c.sh, 0, 0, c.dw, c.dh);
        return {
          data: pictureBytes(canvas, 'image/jpeg', 0.85),
          mime: 'image/jpeg',
          width: c.dw,
          height: c.dh,
          source: 'tab',
        };
      } finally {
        shot.close();
      }
    },
    onEnded(listener) {
      ended.add(listener);
      return () => ended.delete(listener);
    },
  };
}
