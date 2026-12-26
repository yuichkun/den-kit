// The computer keys as a musical keyboard, for whoever shows one: the keyboard
// behavior's rule 8 (src/behaviors/index.ts), heard on the whole page. Keys typed into a text field, keys a
// shortcut of the page took first (it prevented their default, as P does for the sketch pen), and shortcuts
// with Cmd, Ctrl or Alt, are left alone; ⌘. (Ctrl+. on Windows and Linux) stops all sound, for whoever
// stops it. Every page starts them at the same note, so a playable build plays a work in the octave its
// author played it in.
import { Keyboard } from '../behaviors/index.ts';

/** The note the A key plays when the computer keys start: C3. */
export const COMPUTER_KEYS_START = 48;

/** The one shortcut that also works over dialogs. */
export const stopsSound = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === '.';

export interface ComputerKeys {
  /** The note the A key plays now. */
  readonly octaveStart: number;
  /** Stop listening, ending the notes the keys hold. */
  stop(): void;
}

export function computerKeys(options: {
  octaveStart?: number;
  onNote(note: number, velocity: number): void;
  onOctave?(octaveStart: number): void;
  /** ⌘. was pressed: stop all sound. */
  onStopAll?(): void;
}): ComputerKeys {
  // Only the computer keys play it: there is nothing to point at.
  const keyboard = new Keyboard(() => null, options.octaveStart ?? COMPUTER_KEYS_START);
  // Moving into a code part blurs this window but keeps focus in the document.
  // Leaving from the part blurs only its frame, so check while a note is held.
  const checkFocus = () => {
    if (document.hidden || !document.hasFocus()) keyboard.releaseAll();
  };
  let focusTimer: ReturnType<typeof setInterval> | undefined;
  keyboard.events.on(e => {
    if (e.type === 'begin') focusTimer = setInterval(checkFocus, 50);
    else if (e.type === 'end') clearInterval(focusTimer);
    else options.onNote(e.value.note, e.value.velocity);
  });
  const stopAll = (e: KeyboardEvent) => {
    if (!options.onStopAll || !stopsSound(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    options.onStopAll();
  };
  const down = (e: KeyboardEvent) => {
    const field = (e.target as HTMLElement | null)?.closest?.(
      'input, textarea, select, [contenteditable]',
    );
    if (e.defaultPrevented || (field && !field.matches('select[data-play-keys]'))) return;
    const before = keyboard.octaveStart;
    const played = keyboard.keyDown({
      key: e.key,
      code: e.code,
      shift: e.shiftKey,
      repeat: e.repeat,
      command: e.metaKey || e.ctrlKey || e.altKey,
    });
    // In Play, keep native select navigation but don't let a note type ahead to another option.
    if (field && played) e.preventDefault();
    if (keyboard.octaveStart !== before) options.onOctave?.(keyboard.octaveStart);
  };
  const up = (e: KeyboardEvent) => keyboard.keyUp({ key: e.key, code: e.code });
  window.addEventListener('keydown', stopAll, true);
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', checkFocus);
  document.addEventListener('visibilitychange', checkFocus);
  return {
    get octaveStart() {
      return keyboard.octaveStart;
    },
    stop() {
      window.removeEventListener('keydown', stopAll, true);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', checkFocus);
      document.removeEventListener('visibilitychange', checkFocus);
      keyboard.releaseAll();
    },
  };
}
