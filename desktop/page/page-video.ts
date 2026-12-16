// A video of the app's own window for a recording (the PageVideo interface): the app answers the page's
// request with the window itself (desktop/window-rules.ts), so nobody is asked and nothing else can be shown.
import type { PageVideo } from '../../src/host/index.ts';

export function pageVideo(): PageVideo {
  return {
    async start() {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          // No larger than the window is drawn: the picture would be enlarged to fill what is asked for.
          video: {
            frameRate: 30,
            width: { max: Math.round(innerWidth * devicePixelRatio) },
            height: { max: Math.round(innerHeight * devicePixelRatio) },
          },
          audio: false,
        });
        const track = stream.getVideoTracks()[0];
        return track ?? { is: 'error', message: 'The app gave no picture of its window.' };
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return { is: 'error', message: `Could not record the window: ${why}` };
      }
    },
  };
}
