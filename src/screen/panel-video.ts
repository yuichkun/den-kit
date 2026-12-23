// The live panel can draw into a video-sized canvas while the same controls still take input
// in the editor. A code part has a separate browsing context, so it needs page capture instead.
import { onMounted, onBeforeUnmount, provide, ref, type InjectionKey, type Ref } from 'vue';
import { withDeadline } from '../work/deadline.ts';

export const VIDEO_RATIO: InjectionKey<Readonly<Ref<number | null>>> = Symbol('panel-video');
const panels = new WeakMap<Element, { panel: HTMLElement; ratio: Ref<number | null> }>();

export function usePanelVideo(element: Ref<HTMLElement | null>) {
  const ratio = ref<number | null>(null);
  provide(VIDEO_RATIO, ratio);
  onMounted(() => {
    const panel = element.value!;
    const screen = panel.parentElement!;
    panels.set(screen, { panel, ratio });
    onBeforeUnmount(() => panels.delete(screen));
  });
  return ratio;
}

// HTML-in-Canvas and state-preserving moves are not in every browser or DOM library.
interface Movable {
  moveBefore(node: Node, before: Node | null): void;
}
interface DrawableCanvas extends HTMLCanvasElement, Movable {
  content: string;
  requestPaint(): void;
}
interface Drawing extends CanvasRenderingContext2D {
  drawElementImage(element: Element, x: number, y: number, w: number, h: number): void;
}

const separate = (panel: HTMLElement) => panel.querySelector('iframe, [data-code-part]');

/** A preview of the recording uses the same fit when the whole panel can be drawn. */
export function canDrawPanel(screen: Element | null): boolean {
  const live = screen && panels.get(screen);
  return (
    !!live &&
    !separate(live.panel) &&
    'content' in HTMLCanvasElement.prototype &&
    'requestPaint' in HTMLCanvasElement.prototype &&
    'moveBefore' in Element.prototype &&
    'drawElementImage' in CanvasRenderingContext2D.prototype
  );
}

export interface PanelVideo {
  canvas: HTMLCanvasElement;
  closed: Promise<void>;
  stop(): void;
}

/** Start only if the browser can draw the whole work. A failed first paint leaves the panel as it was. */
export async function panelVideo(
  screen: Element,
  fit: (width: number, height: number) => { width: number; height: number },
  signal?: AbortSignal,
): Promise<PanelVideo | null> {
  const live = panels.get(screen);
  if (!live || live.ratio.value !== null || !screen.isConnected) return null;
  const { panel, ratio } = live;
  if (!canDrawPanel(screen)) return null;
  const canvas = document.createElement('canvas') as DrawableCanvas;
  canvas.setAttribute('content', 'drawable');
  if (canvas.content !== 'drawable') return null;
  const ctx = canvas.getContext('2d', { alpha: false }) as Drawing | null;
  if (!ctx?.drawElementImage) return null;
  const { offsetWidth: w, offsetHeight: h } = panel;
  if (!w || !h) return null;
  const { width, height } = fit(w, h);
  canvas.width = width;
  canvas.height = height;
  canvas.style.cssText = 'display:block;width:100%;height:100%';
  let ready!: (ok: boolean) => void;
  const painted = new Promise<boolean>(resolve => {
    ready = resolve;
  });
  let frame = 0;
  let paints = 0;
  let close!: () => void;
  const closed = new Promise<void>(resolve => {
    close = resolve;
  });
  const stop = () => {
    ready(false);
    close();
    cancelAnimationFrame(frame);
    canvas.removeEventListener('paint', draw);
    signal?.removeEventListener('abort', stop);
    if (!canvas.parentNode) return;
    if (panel.parentNode === canvas) {
      if (canvas.isConnected) (screen as Element & Movable).moveBefore(panel, canvas);
      else screen.insertBefore(panel, canvas);
    }
    canvas.remove();
    panel.removeAttribute('drawable');
    ratio.value = null;
  };
  const draw = () => {
    try {
      if (
        !canvas.isConnected ||
        separate(panel) ||
        panel.offsetWidth !== w ||
        panel.offsetHeight !== h
      )
        return stop();
      ctx.clearRect(0, 0, width, height);
      ctx.drawElementImage(panel, 0, 0, width, height);
      // Give transferred canvases a frame to draw after their backing size changes.
      if (++paints === 2) ready(true);
    } catch {
      stop();
    }
  };
  // A worker can change a canvas without invalidating any of its parent's styles.
  const paint = () => {
    if (!canvas.isConnected) return stop();
    canvas.requestPaint();
    frame = requestAnimationFrame(paint);
  };
  try {
    signal?.throwIfAborted();
    screen.appendChild(canvas);
    panel.setAttribute('drawable', '');
    canvas.moveBefore(panel, null);
    ratio.value = width / w;
    signal?.addEventListener('abort', stop);
    canvas.addEventListener('paint', draw);
    paint();
    if (await withDeadline(1500, () => painted)) return { canvas, stop, closed };
  } catch {
    // The restricted page track can still supply pictures.
  }
  stop();
  return null;
}
