// What every behavior sends, and the input it takes.

/** begin: a gesture starts; value: a new value; end: the gesture is over. */
export type BehaviorEvent<V> = { type: 'begin' } | { type: 'value'; value: V } | { type: 'end' };
export type Listener<V> = (event: BehaviorEvent<V>) => void;

/** A pointer (mouse, pen or touch) at a position, in pixels of the control's own box. */
export interface PointerInput {
  x: number;
  y: number;
  shift?: boolean;
  /** Which pointer: each finger on a touch screen is its own. */
  pointer?: number;
}
/** One wheel notch: up (toward the user's screen top) is positive. */
export interface WheelInput {
  up: boolean;
  shift?: boolean;
}
/** A key, as KeyboardEvent.key names it. */
export interface KeyInput {
  key: string;
  /** The physical key (KeyboardEvent.code): it keeps its name when Shift or Option change the key's. */
  code?: string;
  shift?: boolean;
  /** Held down and repeating. */
  repeat?: boolean;
  /** Pressed with Cmd, Ctrl or Alt: a shortcut of the app, which no control takes. */
  command?: boolean;
}

/**
 * Listeners, and the begin/value/end of one change. A gesture that starts while
 * another is open (a wheel notch or a key in the middle of a drag) is part of the
 * open one: its begin and end are not sent, so the drag stays one gesture.
 */
export class Emitter<V> {
  private listeners = new Set<Listener<V>>();
  /** How many gestures are open, the outer one and those inside it. */
  private open = 0;
  on(listener: Listener<V>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(event: BehaviorEvent<V>) {
    if (event.type === 'begin' && this.open++ > 0) return;
    if (event.type === 'end') {
      if (this.open === 0) return;
      if (--this.open > 0) return;
    }
    for (const listener of this.listeners) listener(event);
  }
  /** A change that is a gesture of its own (a key, a notch, a double-click). */
  once(value: V) {
    this.emit({ type: 'begin' });
    this.emit({ type: 'value', value });
    this.emit({ type: 'end' });
  }
}
