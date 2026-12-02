// The computer keys as a musical keyboard on the whole page: the key events the page hears, and
// the notes they play.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { computerKeys } from '../../../src/screen/computer-keys.ts';

/** A page that hears keys (the window), and the notes its computer keys play. */
function page() {
  const window = new EventTarget();
  vi.stubGlobal('window', window);
  const notes: Array<[number, number]> = [];
  computerKeys({ octaveStart: 60, onNote: (note, velocity) => notes.push([note, velocity]) });
  const send = (
    type: 'keydown' | 'keyup',
    key: string,
    code: string,
    { shift = false, taken = false } = {},
  ) => {
    const e = Object.assign(new Event(type, { cancelable: true }), {
      key,
      code,
      shiftKey: shift,
      repeat: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });
    // A shortcut of the page heard it first.
    if (taken) e.preventDefault();
    window.dispatchEvent(e);
  };
  return { notes, send };
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('computer keys', () => {
  it('end a note when its key comes up under another name (Shift pressed meanwhile)', () => {
    const { notes, send } = page();
    send('keydown', ';', 'Semicolon');
    send('keydown', 'Shift', 'ShiftLeft', { shift: true });
    send('keyup', ':', 'Semicolon', { shift: true });
    expect(notes).toEqual([
      [76, 100],
      [76, 0],
    ]);
  });
  it('leave a key alone that a shortcut of the page took first (P for the sketch pen)', () => {
    const { notes, send } = page();
    send('keydown', 'p', 'KeyP', { taken: true });
    send('keyup', 'p', 'KeyP');
    expect(notes).toEqual([]);
    send('keydown', 'p', 'KeyP');
    expect(notes).toEqual([[75, 100]]);
  });
});
