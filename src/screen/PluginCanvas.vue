<script setup lang="ts">
// A canvas: its code draws on a canvas every frame, in a worker
// (canvas.worker.ts), fed with the time, the plugin's sound, the controls' values
// and ranges, the look's colours and the mouse. A canvas that exports pointer()
// takes the mouse while the plugin plays and can move controls (f.set): what it
// writes during one press, or one burst of wheel turns, is one gesture, so one
// ⌘Z takes it back, as with a knob. A broken or slow canvas shows its error in its
// box in the editor and leaves its space blank on the start screen.
import { inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { COLOR_TOKENS, tokenVar, type CanvasElement } from '../work/ui.ts';
import { NOTCH_PX, notchesOf } from '../behaviors/index.ts';
import { toUnit } from './format.ts';
import { PIXEL_RATIO } from './pixel-ratio.ts';
import { TAP } from './meters.ts';
import {
  NO_POINTER,
  CANVAS_CURSORS,
  type CanvasControls,
  type CanvasPointer,
  type CanvasPointerEvent,
  type CanvasPointerType,
} from './canvas-api.ts';
import {
  CANVAS_RUNNERS,
  CanvasRunner,
  SHOW_CANVAS_ERRORS,
  type CanvasFrame,
} from './canvas-runtime.ts';
import type { WidgetSpec } from './spec.ts';

const props = defineProps<{
  element: CanvasElement;
  controls: Record<string, WidgetSpec>;
  /** The plugin plays (not editing, not a preview): the canvas may take the mouse and move controls. */ play?: boolean;
}>();
const emit = defineEmits<{
  (e: 'status', error: string | null, line?: number): void;
  /** The canvas moved a control, as part of `gesture` (one press, or one burst of wheel turns). */
  (e: 'set', id: string, values: Record<string, number | boolean>, gesture: string): void;
}>();
const tap = inject(TAP, null);
const showErrors = inject(SHOW_CANVAS_ERRORS, true);
const box = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const error = ref<string | null>(null);
/** The canvas has drawn a frame since it (re)started; its box says so in data-canvas-state (drawn, error or loading), which the look waits for. */
const drawn = ref(false);
const interactive = ref(false);
const cursor = ref('default');
let runner: CanvasRunner | null = null;
let raf = 0,
  last = 0,
  colorsAt = 0,
  observer: ResizeObserver | null = null;
let colors: Record<string, string> = {};
/** The canvas's writes taken in so far (they are numbered; see overlayPending). */
let acked = 0;

function size() {
  const el = canvas.value!;
  const rect = el.getBoundingClientRect();
  const w = props.element.rect.w,
    h = props.element.rect.h;
  // Its scale on screen, with the turn undone (the box measured bounds the turned canvas).
  const a = ((props.element.style?.rotate ?? 0) * Math.PI) / 180;
  const shown = rect.width / Math.max(1, w * Math.abs(Math.cos(a)) + h * Math.abs(Math.sin(a)));
  return {
    w,
    h,
    ratio: Math.min(4, Math.max(0.25, shown * devicePixelRatio)),
  };
}
function readColors() {
  const style = getComputedStyle(canvas.value!);
  colors = Object.fromEntries(
    COLOR_TOKENS.map(t => [t, style.getPropertyValue(tokenVar(t)).trim() || '#888']),
  );
}
/** The controls as they are now (every frame and every mouse event carries them). */
function controls(): CanvasControls {
  const values: CanvasFrame['values'] = {},
    norms: Record<string, number> = {},
    ranges: CanvasFrame['ranges'] = {};
  for (const c of Object.values(props.controls)) {
    if (c.type === 'ui.xy') {
      values[c.id] = { x: Number(c.values.x ?? 0.5), y: Number(c.values.y ?? 0.5) };
      norms[c.id] = Number(c.values.x ?? 0.5);
      ranges[c.id] = { min: 0, max: 1, log: false, unit: '' };
      continue;
    }
    const v = c.values.value;
    if (v === undefined) continue;
    values[c.id] = v;
    const min = Number(c.config.min ?? 0),
      max = Number(c.config.max ?? 1),
      log = c.config.scale === 'log';
    ranges[c.id] = { min, max, log, unit: String(c.config.unit ?? '') };
    norms[c.id] = typeof v === 'boolean' ? (v ? 1 : 0) : toUnit(v, min, max, log);
  }
  return { values, norms, ranges, acked };
}
function frame(t: number): CanvasFrame {
  const wave = new Float32Array(256),
    spectrum = new Float32Array(64);
  const m = tap?.read(wave, spectrum) ?? { level: 0, peak: 0 };
  const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60;
  last = t;
  return {
    t: t / 1000,
    dt,
    level: m.level,
    peak: m.peak,
    wave,
    spectrum,
    ...controls(),
    colors,
    pointer: pointerState(),
  };
}
function tick(t: number) {
  raf = requestAnimationFrame(tick);
  if (!runner || runner.stopped || !canvas.value) return;
  if (t - colorsAt > 500) {
    readColors();
    colorsAt = t;
  }
  runner.frame(() => frame(t));
}

// ---- the mouse ---------------------------------------------------------------------------
let pointer: Omit<CanvasPointer, 'down'> = NO_POINTER;
/**
 * The gesture the canvas's writes belong to: a press (it ends once the worker has
 * handled the release), or loose writes (wheel turns, drawing) that end after a
 * pause. Writes that share a gesture merge into one undo step; ending one sends
 * nothing (sending the last values again could land after a ⌘Z and redo it).
 */
type Gesture =
  | { kind: 'pressed'; key: string; pointerId: number }
  | { kind: 'releasing'; key: string; seq: number }
  | { kind: 'loose'; key: string; timer: ReturnType<typeof setTimeout> };
let gesture: Gesture | null = null;
let gestures = 0;
const QUIET_MS = 400;
function pointerState(type?: CanvasPointerType): CanvasPointer {
  return { ...pointer, down: gesture?.kind === 'pressed' && type !== 'up' };
}
function gestureKey() {
  return `canvas-${props.element.id}-${++gestures}-${Date.now()}`;
}
function setGesture(next: Gesture | null) {
  if (gesture?.kind === 'loose') clearTimeout(gesture.timer);
  gesture = next;
}
function resetInput() {
  if (gesture?.kind === 'pressed' && box.value?.hasPointerCapture(gesture.pointerId))
    box.value.releasePointerCapture(gesture.pointerId);
  setGesture(null);
  pointer = NO_POINTER;
}
function onSet(id: string, values: Record<string, number | boolean>, write: number) {
  // Taken in, whether or not it lands (the plugin may have stopped playing): from here on the canvas reads the page's values.
  acked = Math.max(acked, write);
  if (!props.play) return;
  const key = gesture?.key ?? gestureKey();
  if (!gesture || gesture.kind === 'loose')
    setGesture({ kind: 'loose', key, timer: setTimeout(() => setGesture(null), QUIET_MS) });
  emit('set', id, values, key);
}
function onHandled(seq: number) {
  if (gesture?.kind === 'releasing' && gesture.seq === seq) setGesture(null);
}

/** The event's point in the canvas's own pixels (the canvas may be scaled with the plugin, and turned). */
function local(e: MouseEvent): { x: number; y: number } {
  const r = box.value!.getBoundingClientRect();
  const w = props.element.rect.w,
    h = props.element.rect.h;
  const deg = props.element.style?.rotate ?? 0;
  if (!deg)
    return {
      x: ((e.clientX - r.left) / Math.max(1e-6, r.width)) * w,
      y: ((e.clientY - r.top) / Math.max(1e-6, r.height)) * h,
    };
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  const k = r.width / Math.max(1e-6, w * Math.abs(c) + h * Math.abs(s));
  const dx = (e.clientX - (r.left + r.width / 2)) / k,
    dy = (e.clientY - (r.top + r.height / 2)) / k;
  return { x: w / 2 + dx * c + dy * s, y: h / 2 - dx * s + dy * c };
}
function send(
  type: CanvasPointerType,
  e: MouseEvent,
  extra: { dx?: number; dy?: number; over?: boolean } = {},
): number {
  const p = local(e);
  const dx = extra.dx ?? p.x - pointer.x,
    dy = extra.dy ?? p.y - pointer.y;
  pointer = {
    x: p.x,
    y: p.y,
    over: extra.over ?? pointer.over,
    shift: e.shiftKey,
    alt: e.altKey,
    meta: e.metaKey || e.ctrlKey,
  };
  const event: CanvasPointerEvent = {
    type,
    x: p.x,
    y: p.y,
    dx,
    dy,
    shift: e.shiftKey,
    alt: e.altKey,
    meta: e.metaKey || e.ctrlKey,
  };
  return runner?.pointer(event, pointerState(type), controls) ?? -1;
}
const live = () => props.play && interactive.value && runner && !runner.stopped;
function down(e: PointerEvent) {
  if (!live() || e.button !== 0) return;
  if (gesture?.kind === 'pressed' && gesture.pointerId !== e.pointerId) return;
  e.preventDefault();
  e.stopPropagation();
  // The focus moves as on a click, which the default prevented above would not do: off a text field (the AI prompt,
  // say) to the nearest ancestor that takes it, so the computer keys play again. Only a first finger moves it.
  if (e.isPrimary) {
    const holder = box.value!.parentElement?.closest<HTMLElement>('[tabindex]');
    if (holder) holder.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  box.value!.setPointerCapture(e.pointerId);
  setGesture({ kind: 'pressed', key: gestureKey(), pointerId: e.pointerId });
  send('down', e, { over: true, dx: 0, dy: 0 });
}
function move(e: PointerEvent) {
  if (gesture?.kind === 'pressed') {
    if (gesture.pointerId !== e.pointerId) return;
    // As in behaviors/dom.ts, a move with the main button up stands in for a lost release.
    if ((e.buttons & 1) === 0) return up(e);
  }
  if (live()) send('move', e, { over: true });
}
function up(e: PointerEvent) {
  if (gesture?.kind !== 'pressed' || gesture.pointerId !== e.pointerId) return;
  if (!live()) return resetInput();
  // The worker sees the button up, but its writes still belong to this press until onHandled.
  const seq = send('up', e);
  setGesture(seq < 0 ? null : { kind: 'releasing', key: gesture.key, seq });
}
function leave(e: PointerEvent) {
  if (live() && gesture?.kind !== 'pressed') send('leave', e, { over: false });
}
function wheel(e: WheelEvent) {
  if (!live()) return;
  e.preventDefault();
  // In notches, as the knobs and sliders count the wheel (src/behaviors/dom.ts): 100 a notch.
  const n = notchesOf(e, devicePixelRatio);
  send('wheel', e, { dx: n.x * NOTCH_PX, dy: n.y * NOTCH_PX, over: true });
}
function dbl(e: MouseEvent) {
  if (live()) {
    e.preventDefault();
    send('double', e, { over: true });
  }
}

// A canvas can be handed to a worker only once: every (re)start renders a fresh one.
const generation = ref(0);
async function start() {
  resetInput();
  runner?.stop();
  runner = null;
  acked = 0;
  error.value = null;
  drawn.value = false;
  interactive.value = false;
  cursor.value = 'default';
  generation.value++;
  await nextTick();
  const el = canvas.value;
  if (!el) return;
  observer?.disconnect();
  observer = new ResizeObserver(() => runner?.resize(size()));
  observer.observe(el);
  readColors();
  runner = new CanvasRunner(el, props.element.code, props.element.props, size(), {
    status: s => {
      error.value = s.error ? `${s.error}${s.line ? ` (line ${s.line})` : ''}` : null;
      emit('status', s.error, s.line);
      if (!s.error) return;
      resetInput();
      // A stopped canvas takes no more mouse: the controls under it play, with the usual cursor.
      interactive.value = false;
      cursor.value = 'default';
    },
    loaded: on => {
      interactive.value = on;
    },
    set: onSet,
    cursor: c => {
      if ((CANVAS_CURSORS as readonly string[]).includes(c)) cursor.value = c;
    },
    handled: onHandled,
    drawn: () => {
      drawn.value = true;
    },
  });
  CANVAS_RUNNERS.set(el, runner);
}
onMounted(() => {
  void start();
  raf = requestAnimationFrame(tick);
  box.value?.addEventListener('wheel', wheel, { passive: false });
});
onBeforeUnmount(() => {
  resetInput();
  cancelAnimationFrame(raf);
  observer?.disconnect();
  runner?.stop();
  box.value?.removeEventListener('wheel', wheel);
});
watch(
  () => props.element.code,
  () => {
    void start();
  },
);
watch(
  () => JSON.stringify(props.element.props),
  () => {
    // A canvas stopped by an error starts over: the new props may be what fixes it.
    if (error.value) void start();
    else runner?.setProps(props.element.props);
  },
);
watch(
  () => [props.element.rect.w, props.element.rect.h],
  () => runner?.resize(size()),
);
watch(
  () => props.play,
  play => {
    if (!play) resetInput();
  },
);

// A plugin scale or display density change does not resize the canvas's layout box.
watch(inject(PIXEL_RATIO)!, () => runner?.resize(size()), { flush: 'post' });
</script>

<template>
  <div
    ref="box"
    class="canvas-box"
    :class="{ live: play && interactive }"
    :style="play && interactive ? { cursor } : undefined"
    :data-canvas-error="error ?? undefined"
    :data-canvas-state="error ? 'error' : drawn ? 'drawn' : 'loading'"
    :data-interactive="interactive ? '' : undefined"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @pointercancel="up"
    @lostpointercapture="up"
    @pointerleave="leave"
    @dblclick="dbl"
  >
    <canvas v-show="showErrors || !error" :key="generation" ref="canvas" class="surface" />
    <div v-if="showErrors && error" class="error" data-testid="canvas-error">{{ error }}</div>
  </div>
</template>

<style scoped>
.canvas-box {
  position: absolute;
  inset: 0;
}
/* Only a canvas that handles the mouse catches it, and only while the plugin plays; otherwise the controls under it play. */
.canvas-box.live {
  pointer-events: auto;
  touch-action: none;
}
.canvas-box :deep(canvas) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.error {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 4px;
  padding: 3px 6px;
  border-radius: 4px;
  background: #300c;
  color: #ffb3b3;
  font:
    11px/1.3 ui-monospace,
    Menlo,
    monospace;
  white-space: pre-wrap;
  max-height: 60%;
  overflow: hidden;
}
</style>
