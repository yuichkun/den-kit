// Web APIs a recording uses that TypeScript's DOM library does not describe.

/** An element a video of the page can be restricted to (Element Capture). */
declare class RestrictionTarget {
  static fromElement(element: Element): Promise<RestrictionTarget>;
}
/** The track of a video of the page itself. */
declare class BrowserCaptureMediaStreamTrack extends MediaStreamTrack {
  restrictTo(target: RestrictionTarget | null): Promise<void>;
}
/** What reads the frames of a video track one by one is made from the track. */
interface MediaStreamTrackProcessorInit {
  track: MediaStreamTrack;
}
interface VideoFrame {
  /** What is known about the frame apart from its picture; `captureTime` is on the page's clock. */
  metadata?(): { captureTime?: number };
}
