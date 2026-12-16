// Code parts (kind 'code') on the page: where they come from, and, for each
// part's frame, a way to get a picture of what it shows (a frame from another
// origin cannot be read; the part's page makes the picture itself and sends it).
// capture.ts draws the picture where the frame is.
import type { InjectionKey, Ref } from 'vue';
import type { PartAsset } from './part-assets.ts';
import type { Size } from '../work/ops.ts';

/** What a code part reported about itself. */
export interface CodePartReport {
  part: string;
  state: 'loading' | 'ready' | 'missing' | 'error';
  /** Its settings as the part declares them (the inspector shows them). */
  props?: Record<string, unknown>;
  interactive?: boolean;
  error?: string;
  /** Its last console lines and errors (newest last). */
  logs: string[];
  /** When it last (re)loaded (ms since epoch). */
  at?: number;
}

/** Where the code parts' pages come from, as their frames see it. */
export interface CodePartSource {
  readonly available: boolean;
  /** Embedded policy for frames that share a service worker with the work's boot page. */
  framePolicy?(origin: string): string;
  /** The address the parts' pages load from; null while there is none. */
  readonly baseUrl: Readonly<Ref<string | null>>;
  /**
   * Where the source stands for a part that has no page yet: whether it can ever give one, and what it says
   * meanwhile.
   */
  readonly status: Readonly<Ref<{ unavailable: boolean; message: string }>>;
  /** Bumped when the parts' files changed and their pages reload. */
  readonly reloads: Readonly<Ref<number>>;
  /** The devices the person allowed the parts (permission policy names: microphone, camera, midi). */
  readonly devices?: Readonly<Ref<readonly string[]>>;
  /** Wait for the initial file reads before mounting parts that only request a URL once. */
  readonly loadingAssets?: Readonly<Ref<ReadonlySet<string>>>;
  /** A stable record per asset until its bytes or availability change. */
  readonly assets?: Readonly<Ref<ReadonlyMap<string, PartAsset>>>;
  /** A file of the work (assets/…) served from the parts' own origin, or null where it is not. */
  fileUrl?(path: string): string | null;
  /** A text file of the work (assets/…): its text, or null. */
  fileText?(path: string): string | null;
  /** Start it (code parts on the plugin need it). */
  ensure(): Promise<unknown>;
  report(element: string, patch: Partial<CodePartReport> & { log?: string }): void;
}

export const POD: InjectionKey<CodePartSource | null> = Symbol('den-kit-pod');
export const CODE_FRAMES = new WeakMap<HTMLIFrameElement, () => Promise<string | null>>();

const PNG_DATA_PREFIX = 'data:image/png;base64,';
// The first 12 bytes of a PNG are its signature and the length of its IHDR chunk.
const PNG_PICTURE_PREFIX = `${PNG_DATA_PREFIX}iVBORw0KGgoAAAAN`;

/** Data URL budget for a PNG at the kit's rounded canvas size. */
export function codePictureLimit(size: Size): number {
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  const scanlineBytes = (4 * width + 1) * height;
  // PNG headers, IDAT chunks and compression blocks also take space on large canvases.
  const overhead = Math.max(1024, Math.ceil(scanlineBytes / 100));
  return PNG_DATA_PREFIX.length + 4 * Math.ceil((scanlineBytes + overhead) / 3);
}

export function readCodePicture(png: unknown, limit: number): string | null {
  return typeof png === 'string' && png.length <= limit && png.startsWith(PNG_PICTURE_PREFIX)
    ? png
    : null;
}

/** Font asset families and their current URLs, scoped to this plugin. */
export const WORK_FONTS: InjectionKey<Readonly<Ref<Record<string, string>>>> = Symbol('work-fonts');
