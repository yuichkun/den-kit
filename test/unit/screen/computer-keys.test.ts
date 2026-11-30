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
  const send = (type: 'keydown' | 'keyup', key: string, code: string, shift = false) =>
    window.dispatchEvent(
      Object.assign(new Event(type), {
        key,
        code,
        shiftKey: shift,
        repeat: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
      }),
    );
  return { notes, send };
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('computer keys', () => {
  it('end a note when its key comes up under another name (Shift pressed meanwhile)', () => {
    const { notes, send } = page();
    send('keydown', ';', 'Semicolon');
    send('keydown', 'Shift', 'ShiftLeft', true);
    send('keyup', ':', 'Semicolon', true);
    expect(notes).toEqual([
      [76, 100],
      [76, 0],
    ]);
  });
});
