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

/** The computer keys that play notes or move the octave. */
function playsNote(key: string, code: string): boolean {
  return new Keyboard(() => null).keyDown({
    key,
    code,
    shift: false,
    repeat: false,
    command: false,
  });
}

/**
 * The keys den-kit takes from one code part: a function that gives the key event den-kit passes on to its
 * own page for a part's message, or null when it ignores it. A note's key that went down comes up whatever
 * it is called by then and whatever modifiers are held (Shift turns ";" into ":"), as the keyboard behavior
 * ends notes by the physical key.
 */
export function partKeys(): (m: PartKeyMessage, context: PartKeyContext) => PartKeyEvent | null {
  /** The physical keys of the notes taken down and not yet up. */
  const notes = new Set<string>();
  return (m, context) => {
    if (!context.focused) return null;
    const type = m.kind === 'keyup' ? 'keyup' : 'keydown';
    if (type === 'keydown' && !context.active) return null;
    const key = typeof m.key === 'string' ? m.key : '',
      code = typeof m.code === 'string' ? m.code : '';
    const meta = m.meta === true,
      ctrl = m.ctrl === true,
      shift = m.shift === true,
      alt = m.alt === true;
    const mod = meta || ctrl;
    const id = code || key.toLowerCase();
    const note = !mod && !alt && playsNote(key, code);
    const allowed =
      note ||
      (mod && !alt && (code === 'KeyZ' || (code === 'KeyY' && !shift) || key === '.')) ||
      (type === 'keyup' && notes.has(id));
    if (!allowed) return null;
    if (type === 'keyup') notes.delete(id);
    else if (note) notes.add(id);
    return {
      type,
      key,
      code,
      metaKey: meta,
      ctrlKey: ctrl,
      shiftKey: shift,
      altKey: alt,
      repeat: m.repeat === true,
      bubbles: true,
      cancelable: true,
    };
  };
}
