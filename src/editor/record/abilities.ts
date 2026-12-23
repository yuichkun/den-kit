// What the browser den-kit runs in can do for a recording (src/host/availability.ts, Browser).
import { withDeadline } from '../../work/deadline.ts';
import { AUDIO, videoConfig } from './format.ts';

/** Whether it can make a video of one element of the page alone (Element Capture). */
export function elementCapture(): boolean {
  return (
    typeof RestrictionTarget !== 'undefined' &&
    typeof BrowserCaptureMediaStreamTrack !== 'undefined' &&
    'restrictTo' in BrowserCaptureMediaStreamTrack.prototype
  );
}

/**
 * Whether it can make an MP4 file of a video with sound: read the frames of a video, and encode H.264 at
 * the sizes den-kit records and AAC. The AAC encoder is the computer's own, and not every computer has one.
 */
export async function videoFile(): Promise<'yes' | 'no' | 'failed'> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined' ||
    typeof MediaStreamTrackProcessor === 'undefined'
  )
    return 'no';
  try {
    const checks = await withDeadline(15_000, () =>
      Promise.all([
        VideoEncoder.isConfigSupported(videoConfig(1920, 1200)),
        VideoEncoder.isConfigSupported(videoConfig(1280, 720)),
        AudioEncoder.isConfigSupported(AUDIO),
      ]),
    );
    return checks.every(check => check.supported) ? 'yes' : 'no';
  } catch {
    return 'failed';
  }
}
