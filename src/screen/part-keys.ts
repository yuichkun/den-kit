// The keys a code part hands on to den-kit (src/screen/PluginCode.vue). While a part's frame has the
// focus, the keys a person presses go to the part, and the part sends den-kit the ones it did not use,
// so that clicking a part does not take den-kit's keyboard away. The part's code can send any key at
// any time, so den-kit takes one only when all of these hold:
// - the part's frame has the focus in den-kit's page;
// - a key that goes down comes while the page has a person's input from the last few seconds (the
//   browser's transient user activation, which a frame's code cannot make);
// - it is one of the few keys a person playing a part needs: the computer keys that play notes and
//   move the octave (behavior rule 8), ⌘Z / ⇧⌘Z / ⌘Y (Ctrl on other systems) and ⌘. that stops every
//   note. For den-kit's other shortcuts the person clicks outside the part first.
// den-kit passes on a key event of its own making for the key it took, not the fields the part sent.
import { Keyboard } from '../behaviors/index.ts';

/**
 * What a part's frame says about a key (the `key` message of pod-template/src/kit/runtime.ts): kind,
 * key, code, meta, ctrl, shift, alt and repeat, of any type, since the part's code writes them.
 */
export type PartKeyMessage = Record<string, unknown>;

/** What den-kit's page knows when the message comes. */
export interface PartKeyContext {
  /** The part's frame has the focus in den-kit's page. */
  focused: boolean;
  /** The page has a person's input from the last few seconds (navigator.userActivation.isActive). */
  active: boolean;
}

export type PartKeyEvent = KeyboardEventInit & { type: 'keydown' | 'keyup' };

/** The physical key of each computer key that plays a note or moves the octave (behavior rule 8). */
const NOTE_CODES: Readonly<Record<string, string>> = Object.fromEntries(
  [...'awsedftgyhujkolpzx', ';'].map(k => [k, k === ';' ? 'Semicolon' : `Key${k.toUpperCase()}`]),
);
/** The computer key of the keyboard behavior that a key name stands for, if any. */
function noteKey(key: string): string | null {
  const k = key.toLowerCase();
  const code = NOTE_CODES[k];
  if (!code) return null;
  const plays = new Keyboard(() => null).keyDown({
    key: k,
    code,
    shift: false,
    repeat: false,
    command: false,
  });
  return plays ? k : null;
}

/**
 * The keys den-kit takes from one code part: a function that gives the key event den-kit passes on to its
 * own page for a part's message, or null when it ignores it. A note's key that went down comes up whatever
 * it is called by then and whatever modifiers are held (Shift turns ";" into ":"), as the keyboard behavior
 * ends notes by the physical key. When the part loses the focus, `release` gives the keyups that end the
 * notes still held: the person lets go of the key outside the part, where its keyup names the key as the
 * keyboard layout does, not as den-kit passed it on.
 */
export interface PartKeys {
  (m: PartKeyMessage, context: PartKeyContext): PartKeyEvent | null;
  /** Notes taken down and not yet up. */
  readonly holding: boolean;
  /** The keyups for the notes taken down and not yet up; they count as up after. */
  release(): PartKeyEvent[];
}

export function partKeys(): PartKeys {
  /** The notes taken down and not yet up: the physical key the part named, and the key den-kit passed on. */
  const notes = new Map<string, string>();
  const event = (
    type: 'keydown' | 'keyup',
    key: string,
    code: string,
    mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {},
    repeat = false,
  ): PartKeyEvent => ({
    type,
    key,
    code,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: false,
    repeat,
    bubbles: true,
    cancelable: true,
  });
  const take = (m: PartKeyMessage, context: PartKeyContext): PartKeyEvent | null => {
    if (!context.focused) return null;
    const type = m.kind === 'keyup' ? 'keyup' : 'keydown';
    if (type === 'keydown' && !context.active) return null;
    const key = typeof m.key === 'string' ? m.key : '',
      code = typeof m.code === 'string' ? m.code : '';
    const meta = m.meta === true,
      ctrl = m.ctrl === true,
      shift = m.shift === true,
      alt = m.alt === true,
      repeat = m.repeat === true;
    const id = code || key.toLowerCase();
    const held = notes.get(id);
    if (type === 'keyup' && held) {
      notes.delete(id);
      return event('keyup', held, NOTE_CODES[held]);
    }
    if (alt) return null;
    if (meta || ctrl) {
      const mods = { meta, ctrl, shift };
      if (code === 'KeyZ') return event(type, shift ? 'Z' : 'z', 'KeyZ', mods, repeat);
      if (code === 'KeyY' && !shift) return event(type, 'y', 'KeyY', mods, repeat);
      if (key === '.' && !shift) return event(type, '.', 'Period', mods, repeat);
      return null;
    }
    const note = noteKey(key);
    if (!note) return null;
    if (type === 'keydown') notes.set(id, note);
    // The Shift the person held stays. P always comes with it: on den-kit's page P alone picks up the
    // sketch pen and Shift+P plays the note.
    return event(type, note, NOTE_CODES[note], { shift: shift || note === 'p' }, repeat);
  };
  const keys = take as PartKeys;
  Object.defineProperty(keys, 'holding', { get: () => notes.size > 0 });
  keys.release = () => {
    const ups = [...new Set(notes.values())].map(k => event('keyup', k, NOTE_CODES[k]));
    notes.clear();
    return ups;
  };
  return keys;
}
