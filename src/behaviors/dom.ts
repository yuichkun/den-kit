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
  /** The box the behavior gets, from the target's (default: the target's own size on screen). */
  box?: (rect: DOMRect) => { width: number; height: number };
}

/** Scrolling that makes one wheel notch: a mouse notch in pixels (Chromium) and in lines (Firefox). */
export const NOTCH_PX = 100;
export const NOTCH_LINES = 3;

/** How many notches a wheel event's `deltaY` is worth, by its `deltaMode`: a trackpad's small events are fractions of one. */
export function notchesOf(deltaY: number, deltaMode = 0): number {
  const notches =
    deltaMode === 1 ? deltaY / NOTCH_LINES : deltaMode === 2 ? deltaY : deltaY / NOTCH_PX;
  return Math.abs(notches);
}

const keyOf = (e: KeyboardEvent): KeyInput => ({
  key: e.key,
  code: e.code,
  shift: e.shiftKey,
  repeat: e.repeat,
  command: e.metaKey || e.ctrlKey || e.altKey,
});

/** Feed an element's input to a behavior; returns a function that stops it. The element takes keyboard focus when pressed. */
export function listen(
  element: HTMLElement,
  behavior: InputTaker,
  options: ListenOptions = {},
): () => void {
  const target = options.target ?? element;
  const at = (e: PointerEvent): PointerInput => {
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
    const r = target.getBoundingClientRect();
    const box = options.box?.(r) ?? { width: r.width, height: r.height };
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
    if (!behavior.wheel || e.deltaY === 0) return;
    e.preventDefault();
    behavior.wheel({
      up: e.deltaY < 0,
      shift: e.shiftKey,
      notches: notchesOf(e.deltaY, e.deltaMode),
    });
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
