// A video of den-kit's own tab and of nothing else, in a browser: the browser asks the person to share this
// tab, and a Capture Handle check makes sure that what was shared is den-kit's own tab. A browser that
// cannot say whose tab a video is of only says that it is a tab.
import { randomId } from '../src/work/schema.ts';

/**
 * The video, or why there is none: the person said no, shared something that is not this tab, the browser
 * shared no picture, or it failed.
 */
export type OwnTab =
  | { is: 'shared'; stream: MediaStream; track: MediaStreamTrack }
  | { is: 'declined' | 'other' | 'empty' }
  | { is: 'error'; error: unknown };

export function canShareTab(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );
}

/** Asks for the video after the person's click. `video` says how large and how fast it is. */
export async function ownTab(video: MediaTrackConstraints): Promise<OwnTab> {
  const handle = randomId('den-kit');
  try {
    (
      navigator.mediaDevices as MediaDevices & { setCaptureHandleConfig?(c: unknown): void }
    ).setCaptureHandleConfig?.({ handle, exposeOrigin: false, permittedOrigins: ['*'] });
  } catch {
    /* not in this browser */
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video,
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
    } as DisplayMediaStreamOptions);
  } catch (error) {
    return (error as { name?: string })?.name === 'NotAllowedError'
      ? { is: 'declined' }
      : { is: 'error', error };
  }
  const track = stream.getVideoTracks()[0];
  if (!track) return { is: 'empty' };
  // Only den-kit's own tab. Where the browser reports capture handles, the tab is den-kit's when it carries
  // the handle set above: another tab carries another one, or none. Where it reports none, a tab is all
  // that can be told.
  const told = track as MediaStreamTrack & { getCaptureHandle?(): { handle?: string } | null };
  const surface = (track.getSettings() as { displaySurface?: string }).displaySurface;
  const own = told.getCaptureHandle
    ? told.getCaptureHandle()?.handle === handle
    : surface === undefined || surface === 'browser';
  if (!own) {
    track.stop();
    return { is: 'other' };
  }
  return { is: 'shared', stream, track };
}
