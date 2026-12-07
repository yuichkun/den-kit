// The computer keys as a musical keyboard on the whole page: the key events the page hears, and
// the notes they play.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { computerKeys } from '../../../src/screen/computer-keys.ts';

/** A page that hears keys (the window), and the notes its computer keys play. */
function page(octaveStart: number | null = 60) {
  const window = new EventTarget();
  vi.stubGlobal('window', window);
  const notes: Array<[number, number]> = [];
  let stops = 0;
  computerKeys({
    octaveStart: octaveStart ?? undefined,
    onNote: (note, velocity) => notes.push([note, velocity]),
    onStopAll: () => stops++,
  });
  const send = (
    type: 'keydown' | 'keyup',
    key: string,
    code: string,
    { shift = false, taken = false, command = false } = {},
  ) => {
    const e = Object.assign(new Event(type, { cancelable: true }), {
      key,
      code,
      shiftKey: shift,
      repeat: false,
      metaKey: command,
      ctrlKey: false,
      altKey: false,
    });
    // A shortcut of the page heard it first.
    if (taken) e.preventDefault();
    window.dispatchEvent(e);
  };
  return { notes, send, stops: () => stops };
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
  it('start with A on C3 unless told otherwise, as on every page that has them', () => {
    const { notes, send } = page(null);
    send('keydown', 'a', 'KeyA');
    expect(notes).toEqual([[48, 100]]);
  });
  it('stop all sound on ⌘., and play no note for it', () => {
    const { notes, send, stops } = page();
    send('keydown', '.', 'Period', { command: true });
    expect(stops()).toBe(1);
    expect(notes).toEqual([]);
  });
});
