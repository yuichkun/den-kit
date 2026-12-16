// Pictures of den-kit as the person sees it, for the AI. Sharing starts
// off and needs the person's explicit click; the host takes the pictures
// (src/host, ScreenCapture) and may ask the person first. Stopping sharing
// prevents new pictures and discards those still being prepared. Nothing leaves
// the page except the pictures sent to the AI with a request.
import { shallowRef } from 'vue';
import type { Availability } from '../host/availability.ts';
import type { PageRect, Picture, ScreenCapture } from '../host/index.ts';

export type { PageRect, Picture };

/**
 * Where sharing stands. Asking comes with what the host says while it asks the person, and refused and
 * error with why sharing did not start. Where den-kit cannot take pictures it stays off.
 */
export type ShareState =
  | { is: 'off' | 'on' }
  | { is: 'asking' | 'refused' | 'error'; message: string };

export class ScreenShare {
  readonly state = shallowRef<ShareState>({ is: 'off' });
  /** Tests: pictures come from here instead of the host. */
  stub: ((rect: PageRect, maxSide: number) => Promise<Picture>) | null = null;
  private readonly seeing: Availability<'screenForAI'>;
  private epoch = 0;

  constructor(seeing: Availability<'screenForAI'>) {
    this.seeing = seeing;
    this.capture?.onEnded(() => this.ended());
  }

  /** What takes the pictures; null where den-kit cannot take any. */
  private get capture(): ScreenCapture | null {
    return this.seeing.is === 'available' ? this.seeing.screenCapture : null;
  }

  /** Whether den-kit can take pictures here. Where it cannot, `title` says why. */
  get supported(): boolean {
    return this.seeing.is === 'available';
  }

  /** Where pictures come from now (null: nowhere: the person has not shared the screen). */
  get source(): 'tab' | 'shell' | null {
    if (this.stub) return 'tab';
    return this.state.value.is === 'on' ? (this.capture?.source ?? null) : null;
  }

  /** What the share button says. */
  title(): string {
    return this.seeing.is === 'available'
      ? this.seeing.screenCapture.title(this.state.value.is === 'on')
      : this.seeing.says.reason;
  }

  /** Enable sharing from an explicit click. */
  async start(): Promise<boolean> {
    if (this.source) return true;
    const capture = this.capture;
    if (!capture) return false;
    if (capture.asking) this.state.value = { is: 'asking', message: capture.asking };
    const started = await capture.start();
    if (started !== true) {
      this.state.value = started;
      return false;
    }
    this.epoch++;
    this.state.value = { is: 'on' };
    return true;
  }

  /** Stop sharing (the browser's own "Stop sharing" ends it too). */
  stop() {
    this.capture?.stop();
    this.ended();
  }

  private ended() {
    this.epoch++;
    this.state.value = { is: 'off' };
  }

  /** A picture of a part of the page (CSS pixels), as the person sees it, at most maxSide pixels on its long side. */
  async picture(rect: PageRect, maxSide = 1280): Promise<Picture> {
    if (this.stub) return this.stub(rect, maxSide);
    const capture = this.capture;
    if (this.state.value.is !== 'on' || !capture) throw new Error('The screen is not shared.');
    const epoch = this.epoch;
    const wanted = () => this.state.value.is === 'on' && this.epoch === epoch;
    const picture = await capture.picture(rect, maxSide, wanted);
    if (!wanted()) throw new Error('The screen is not shared.');
    return picture;
  }
}
