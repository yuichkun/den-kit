// Runs one canvas: the user's module draws on an OffscreenCanvas every
// frame. The module default-exports draw(ctx, f) or { setup(ctx, f), draw(ctx, f),
// pointer(e, f) }. With pointer, the canvas takes the mouse while the plugin plays:
// e is a press, a move, a release, a wheel turn, a double click or the mouse
// leaving, at e.x, e.y in the canvas; f.set / f.setNorm move controls the way a hand
// on them would (the page makes one press one undo step).
// The code runs on den-kit's own origin, so it gets nothing but computing and drawing:
// storage, sockets and every other way out are taken away before it loads, and the
// host's policy for this script (canvas-policy.ts) lets it load no script but its own.
/// <reference lib="webworker" />
import {
  NO_POINTER,
  CANVAS_CURSORS,
  overlayPending,
  writeControl,
  type CanvasControls,
  type CanvasFrame,
  type CanvasPointer,
  type CanvasPointerEvent,
  type CanvasRange,
  type CanvasValue,
  type PendingWrites,
} from './canvas-api.ts';
import { COMPUTE_GLOBALS, lockDown } from '../work/lockdown.ts';
import { syntaxErrorLine } from './canvas-syntax.ts';

interface Frame {
  t: number;
  dt: number;
  w: number;
  h: number;
  level: number;
  peak: number;
  wave: Float32Array;
  spectrum: Float32Array;
  props: Record<string, unknown>;
  state: Record<string, unknown>;
  pointer: CanvasPointer;
  value(id: string): number;
  norm(id: string): number;
  xy(id: string): { x: number; y: number };
  on(id: string): boolean;
  color(token: string): string;
  range(id: string): CanvasRange;
  set(id: string, value: CanvasValue): void;
  setNorm(id: string, n: number): void;
  cursor(name: string): void;
}
type Draw = (ctx: OffscreenCanvasRenderingContext2D, f: Frame) => void;
type Pointer = (e: CanvasPointerEvent, f: Frame) => void;
type FrameMessage = { type: 'frame' } & CanvasFrame;
/** What a mouse event before the first frame sees of time and the sound. */
const QUIET: CanvasFrame = {
  t: 0,
  dt: 1 / 60,
  level: 0,
  peak: 0,
  wave: new Float32Array(256),
  spectrum: new Float32Array(64),
  values: {},
  norms: {},
  ranges: {},
  acked: 0,
  colors: {},
  pointer: NO_POINTER,
};

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let draw: Draw | null = null;
let setup: Draw | null = null;
let pointer: Pointer | null = null;
let size = { w: 1, h: 1, ratio: 1 };
let props: Record<string, unknown> = {};
let state: Record<string, unknown> = {};
let ready = false;
let needsSetup = true;
let currentLoad = 0;
/** The latest frame's data, with the controls as the latest message (a frame or a mouse event) had them. */
let last: CanvasFrame | null = null;
/** Writes the page has not taken in yet (see overlayPending), and how many the canvas has made. */
const pending: PendingWrites = new Map();
let writes = 0;
let cursor = 'default';

// Before the drawing code loads, the worker keeps only computing and drawing: no storage,
// no way to send or receive, no device (src/work/lockdown.ts). The host's policy for
// this script (canvas-policy.ts) stops what import() would load.
lockDown([
  ...COMPUTE_GLOBALS,
  'OffscreenCanvas',
  'OffscreenCanvasRenderingContext2D',
  'ImageBitmapRenderingContext',
  'WebGLRenderingContext',
  'WebGL2RenderingContext',
  'CanvasGradient',
  'CanvasPattern',
  'Path2D',
  'ImageData',
  'ImageBitmap',
  'createImageBitmap',
  'TextMetrics',
  'DOMMatrix',
  'DOMMatrixReadOnly',
  'DOMPoint',
  'DOMPointReadOnly',
  'DOMRect',
  'DOMRectReadOnly',
  'DOMQuad',
]);

/** Prefer the blob module's stack. Chromium can omit it when rejecting the module's syntax. */
function lineOf(error: unknown, source?: string): number | undefined {
  const m = /blob:[^\s)]*:(\d+):\d+/.exec(error instanceof Error ? (error.stack ?? '') : '');
  if (m) return Number(m[1]);
  if (source !== undefined && error instanceof SyntaxError) return syntaxErrorLine(source);
}
const fail = (error: unknown, where: string, loadId?: number, source?: string) => {
  ready = false;
  postMessage({
    type: 'error',
    loadId,
    message: `${where}: ${error instanceof Error ? error.message : String(error)}`,
    line: lineOf(error, source),
  });
};

function frameOf(m: CanvasFrame): Frame {
  return {
    t: m.t,
    dt: m.dt,
    w: size.w,
    h: size.h,
    level: m.level,
    peak: m.peak,
    wave: m.wave,
    spectrum: m.spectrum,
    props,
    state,
    pointer: m.pointer,
    value: id => {
      const v = m.values[id];
      return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : v ? v.x : 0;
    },
    norm: id => m.norms[id] ?? 0,
    xy: id => {
      const v = m.values[id];
      return v && typeof v === 'object' ? v : { x: 0.5, y: 0.5 };
    },
    on: id => {
      const v = m.values[id];
      return typeof v === 'boolean' ? v : typeof v === 'number' ? v >= 0.5 : false;
    },
    color: token => m.colors[token] ?? token,
    range: id => m.ranges[id] ?? { min: 0, max: 1, log: false, unit: '' },
    set: (id, value) => write(m, id, writeControl(m, id, value)),
    setNorm: (id, n) => write(m, id, writeControl(m, id, n, true)),
    cursor: name => {
      if (!(CANVAS_CURSORS as readonly string[]).includes(name))
        throw new Error(`f.cursor: use one of ${CANVAS_CURSORS.join(', ')}.`);
      if (name !== cursor) {
        cursor = name;
        postMessage({ type: 'cursor', cursor });
      }
    },
  };
}

function write(m: CanvasFrame, id: string, values: Record<string, number | boolean>) {
  const n = ++writes;
  pending.set(id, { value: m.values[id]!, write: n });
  postMessage({ type: 'set', id, values, write: n });
}

/** Size the canvas; false when it already has this size (sizing it again would wipe its picture and its context). */
function resize(w: number, h: number, ratio: number): boolean {
  const next = { w: Math.max(1, w), h: Math.max(1, h), ratio: Math.max(0.1, ratio) };
  const width = Math.max(1, Math.round(next.w * next.ratio)),
    height = Math.max(1, Math.round(next.h * next.ratio));
  if (!canvas || !ctx) {
    size = next;
    return true;
  }
  if (next.w === size.w && next.h === size.h && canvas.width === width && canvas.height === height)
    return false;
  size = next;
  canvas.width = width;
  canvas.height = height;
  ctx.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
  return true;
}

async function load(code: string, loadId: number) {
  currentLoad = loadId;
  ready = false;
  draw = null;
  setup = null;
  pointer = null;
  state = {};
  pending.clear();
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    const mod = await import(/* @vite-ignore */ url);
    if (loadId !== currentLoad) return;
    const exported = mod.default;
    if (typeof exported === 'function') draw = exported;
    else if (exported && typeof exported.draw === 'function') {
      draw = exported.draw.bind(exported);
      setup = typeof exported.setup === 'function' ? exported.setup.bind(exported) : null;
      pointer = typeof exported.pointer === 'function' ? exported.pointer.bind(exported) : null;
    } else throw new Error('export default must be draw(ctx, f) or { setup, draw, pointer }');
    needsSetup = true;
    ready = true;
    postMessage({ type: 'loaded', loadId, interactive: !!pointer });
  } catch (error) {
    if (loadId !== currentLoad) return;
    fail(error, 'Loading', loadId, code);
  } finally {
    URL.revokeObjectURL(url);
  }
}

onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    canvas = m.canvas;
    ctx = canvas!.getContext('2d');
    resize(m.w, m.h, m.ratio);
    props = m.props ?? {};
    await load(m.code, m.loadId);
  } else if (m.type === 'code') {
    props = m.props ?? {};
    await load(m.code, m.loadId);
  } else if (m.type === 'props') {
    props = m.props ?? {};
    // setup may shape f.state by the props (how many of something to keep, say).
    needsSetup = true;
  } else if (m.type === 'resize') {
    if (resize(m.w, m.h, m.ratio)) needsSetup = true;
  } else if (m.type === 'snapshot') {
    // A picture of what the canvas shows now (the page cannot read a canvas it gave away).
    try {
      postMessage({
        type: 'snapshot',
        seq: m.seq,
        blob: canvas ? await canvas.convertToBlob({ type: 'image/png' }) : null,
      });
    } catch {
      postMessage({ type: 'snapshot', seq: m.seq, blob: null });
    }
  } else if (m.type === 'pointer') {
    // The event carries the controls as the page has them now: the last frame may be from before an
    // undo or a redo (or from before a frame could be sent at all). The pointer state follows every
    // event, so the next frame draws the mouse where it is.
    const ev = m.event as CanvasPointerEvent;
    const c = m.controls as CanvasControls;
    overlayPending(c, pending, c.acked);
    last = {
      ...(last ?? QUIET),
      values: c.values,
      norms: c.norms,
      ranges: c.ranges,
      acked: c.acked,
      pointer: m.pointer as CanvasPointer,
    };
    if (ready && pointer) {
      try {
        pointer(ev, frameOf(last));
      } catch (error) {
        fail(error, 'Pointer');
      }
    }
    postMessage({ type: 'handled', seq: m.seq });
  } else if (m.type === 'frame') {
    const fm = m as FrameMessage;
    overlayPending(fm, pending, fm.acked);
    last = { ...fm, pointer: fm.pointer ?? NO_POINTER };
    if (!ready || !ctx || !draw) {
      postMessage({ type: 'drawn' });
      return;
    }
    const f = frameOf(last);
    try {
      if (needsSetup) {
        // Start each setup from the scaled context, including after a props change.
        // A resize clears the save stack, so the first restore then does nothing.
        ctx.restore();
        ctx.save();
        setup?.(ctx, f);
        needsSetup = false;
      }
      ctx.save();
      try {
        draw(ctx, f);
      } finally {
        ctx.restore();
      }
    } catch (error) {
      fail(error, 'Drawing');
    }
    postMessage({ type: 'drawn' });
  }
};
