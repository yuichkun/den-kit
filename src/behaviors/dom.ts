// Input from the page to a behavior: pointer, wheel, keys and double-click on an
// element, turned into the values the behaviors take. The ready-made controls
// and code parts both listen through this, so they respond the same way.
// A press ends when its pointer is let go, also when the page never hears the
// release: a move with the main button up, or the browser taking the pointer
// capture away, ends it as the release would.
import type { KeyInput, PointerInput, WheelInput } from './events.ts';

/** What a behavior may take. */
export interface InputTaker {
  pointerDown?(input: PointerInput): void;
  pointerMove?(input: PointerInput): void;
  pointerUp?(input?: Partial<PointerInput>): void;
  wheel?(input: WheelInput): void;
  keyDown?(input: KeyInput): boolean;
  keyUp?(input: KeyInput): boolean;
  doubleClick?(): void;
  /** The box the pointer moves in, measured when a press starts. */
  fit?(width: number, height: number): void;
  /** Focus left: let go of whatever keys hold. */
  releaseAll?(): void;
}

export interface ListenOptions {
  /** The part of the element that takes the pointer (default: the element itself). */
  target?: HTMLElement;
  /** Screen axes by default; local axes follow the target's rotation and scale. */
  coordinates?: 'screen' | 'local';
  /** The box the behavior gets, measured in the chosen coordinates. */
  box?: (rect: DOMRect) => { width: number; height: number };
}

/** What `notchesOf` reads of a wheel event. */
export interface WheelDeltas {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  /** The legacy count Chromium gives: 120 a notch, divided by the device pixel ratio. */
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}
/** A notch in `wheelDeltaX` and `wheelDeltaY` at a device pixel ratio of 1. */
export const WHEEL_DELTA = 120;
/** A notch in `deltaX` and `deltaY`, for an event without `wheelDelta`: in pixels and in lines (Firefox). A page is a notch. */
export const NOTCH_PX = 100;
export const NOTCH_LINES = 3;

/**
 * Chromium's events where `wheelDelta` is `deltaY` times a fixed amount, rounded toward zero:
 * touchpads and wheels that come through Chromium's own events (-1: 120 px a notch) and a
 * macOS trackpad (-3: 40 points a notch). For these, `deltaY` keeps what the rounding drops.
 * A `wheelDelta` rounded to 0 fits both; a macOS trackpad moves whole points, so its
 * `wheelDelta` is 0 only at a device pixel ratio above 3, and the first is taken.
 */
const EXACT: Array<[times: number, perNotch: number]> = [
  [-1, 120],
  [-3, 40],
];

/**
 * How many notches a wheel event is worth along each axis, signed as `deltaX` and `deltaY`
 * (down and right are positive). Chromium's `wheelDelta` counts each notch of a mouse wheel
 * as one, without the acceleration that macOS adds to `deltaY`, and a trackpad's small
 * events as fractions of one; an event without it is read from `deltaY` by its `deltaMode`.
 */
export function notchesOf(e: WheelDeltas, pixelRatio = 1): { x: number; y: number } {
  const axis = (delta: number, legacy?: number) => {
    if (delta === 0) return 0;
    if (legacy !== undefined) {
      for (const [times, perNotch] of EXACT)
        if (legacy === Math.trunc(times * delta)) return (delta * pixelRatio) / perNotch;
      // The browser's own events point wheelDelta the other way from delta; an event made
      // by script carries its delta there instead.
      if (Math.sign(legacy) === -Math.sign(delta)) return (-legacy * pixelRatio) / WHEEL_DELTA;
    }
    return e.deltaMode === 1 ? delta / NOTCH_LINES : e.deltaMode === 2 ? delta : delta / NOTCH_PX;
  };
  return { x: axis(e.deltaX, e.wheelDeltaX), y: axis(e.deltaY, e.wheelDeltaY) };
}

const keyOf = (e: KeyboardEvent): KeyInput => ({
  key: e.key,
  code: e.code,
  shift: e.shiftKey,
  repeat: e.repeat,
  command: e.metaKey || e.ctrlKey || e.altKey,
});

/** A viewport point in the target's padding box, including transforms on its ancestors. */
export function localPoint(target: HTMLElement, clientX: number, clientY: number) {
  // offsetX/Y are relative to the event target. Ask the browser to measure against this
  // element when the press hit a child, or pointer capture belongs to another element.
  // The target's window supplies the page zoom for converting CSS pixels to local offsets.
  const probe = new PointerEvent('den-kit-measure-point', {
    view: target.ownerDocument.defaultView,
    clientX,
    clientY,
  });
  let x = 0,
    y = 0;
  target.addEventListener(
    probe.type,
    () => {
      x = probe.offsetX;
      y = probe.offsetY;
    },
    { once: true },
  );
  target.dispatchEvent(probe);
  return { x, y };
}

/** Feed an element's input to a behavior; returns a function that stops it. The element takes keyboard focus when pressed. */
export function listen(
  element: HTMLElement,
  behavior: InputTaker,
  options: ListenOptions = {},
): () => void {
  const target = options.target ?? element;
  const local = options.coordinates === 'local';
  const at = (e: PointerEvent): PointerInput => {
    if (local) {
      const p =
        e.target === target
          ? { x: e.offsetX, y: e.offsetY }
          : localPoint(target, e.clientX, e.clientY);
      return { ...p, shift: e.shiftKey, pointer: e.pointerId };
    }
    const r = target.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, shift: e.shiftKey, pointer: e.pointerId };
  };
  /** The pointers pressed on the target and not yet let go. */
  const held = new Set<number>();
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    held.add(e.pointerId);
    try {
      target.setPointerCapture?.(e.pointerId);
    } catch {
      // A pointer the browser no longer tracks (it was let go meanwhile): the press still counts.
    }
    const r = local
      ? new DOMRect(0, 0, target.clientWidth, target.clientHeight)
      : target.getBoundingClientRect();
    const box = options.box?.(r) ?? r;
    behavior.fit?.(box.width, box.height);
    behavior.pointerDown?.(at(e));
    // Only a first finger takes the focus: taken by a second one, it would make the control the first
    // one holds let go.
    if (e.isPrimary) element.focus({ preventScroll: true });
  };
  const up = (e: PointerEvent) => {
    held.delete(e.pointerId);
    behavior.pointerUp?.(at(e));
  };
  const move = (e: PointerEvent) => {
    // The main button (a mouse's left, a pen's tip, a finger's touch) is up: the release was lost.
    if (held.has(e.pointerId) && (e.buttons & 1) === 0) return up(e);
    behavior.pointerMove?.(at(e));
  };
  // The capture goes after a release too, when the pointer is no longer held.
  const lost = (e: PointerEvent) => {
    if (held.has(e.pointerId)) up(e);
  };
  const wheel = (e: WheelEvent) => {
    if (!behavior.wheel) return;
    const n = notchesOf(e, devicePixelRatio);
    // Shift turns a mouse wheel sideways on macOS: Shift+wheel is still the fine wheel.
    const along = n.y !== 0 ? n.y : e.shiftKey ? n.x : 0;
    if (along === 0) return;
    e.preventDefault();
    behavior.wheel({ up: along < 0, shift: e.shiftKey, notches: Math.abs(along) });
  };
  // A key the control takes is the control's alone: the page's shortcuts do not see it.
  const keydown = (e: KeyboardEvent) => {
    if (behavior.keyDown?.(keyOf(e))) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const keyup = (e: KeyboardEvent) => {
    if (behavior.keyUp?.(keyOf(e))) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const dblclick = (e: MouseEvent) => {
    if (!behavior.doubleClick) return;
    e.preventDefault();
    behavior.doubleClick();
  };
  const blur = () => behavior.releaseAll?.();
  if (element.tabIndex < 0) element.tabIndex = 0;
  const on: Array<[EventTarget, string, EventListener, AddEventListenerOptions?]> = [
    [target, 'pointerdown', down as EventListener],
    [target, 'pointermove', move as EventListener],
    [target, 'pointerup', up as EventListener],
    [target, 'pointercancel', up as EventListener],
    [target, 'lostpointercapture', lost as EventListener],
    [target, 'wheel', wheel as EventListener, { passive: false }],
    [target, 'dblclick', dblclick as EventListener],
    [element, 'keydown', keydown as EventListener],
    [element, 'keyup', keyup as EventListener],
    [element, 'blur', blur],
  ];
  for (const [t, type, fn, opts] of on) t.addEventListener(type, fn, opts);
  return () => {
    for (const [t, type, fn] of on) t.removeEventListener(type, fn);
  };
}
