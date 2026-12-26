// The computer keys as a musical keyboard on the whole page: the key events the page hears, and
// the notes they play.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { computerKeys } from '../../../src/screen/computer-keys.ts';

/** A page that hears keys (the window), and the notes its computer keys play. */
function page(octaveStart: number | null = 60) {
  vi.useFakeTimers();
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    hasFocus: (): boolean => true,
    hidden: false,
  });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  const notes: Array<[number, number]> = [];
  let stops = 0;
  const keys = computerKeys({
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
  return { notes, send, stops: () => stops, keys, document, window };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('computer keys', () => {
  it('keep a chord across a move into a code part and end the remaining note when the part loses focus', () => {
    const { notes, send, document, window } = page();
    send('keydown', 'a', 'KeyA');
    send('keydown', 's', 'KeyS');
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(200);
    expect(notes).toEqual([
      [60, 100],
      [62, 100],
    ]);
    send('keyup', 's', 'KeyS');
    // When the frame has focus the outer window gets no second blur.
    document.hasFocus = () => false;
    vi.advanceTimersByTime(200);
    expect(notes).toEqual([
      [60, 100],
      [62, 100],
      [62, 0],
      [60, 0],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('end a note immediately when the window loses focus or the page is hidden', () => {
    const { notes, send, document, window } = page();
    send('keydown', 'a', 'KeyA');
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
    expect(notes).toEqual([
      [60, 100],
      [60, 0],
    ]);
    document.hasFocus = () => true;
    send('keydown', 'a', 'KeyA');
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(notes).toEqual([
      [60, 100],
      [60, 0],
      [60, 100],
      [60, 0],
    ]);
  });
  it('watch focus only while notes are held, including when the keyboard is removed', () => {
    const { notes, send, keys } = page();
    expect(vi.getTimerCount()).toBe(0);
    send('keydown', 'a', 'KeyA');
    send('keyup', 'a', 'KeyA');
    expect(vi.getTimerCount()).toBe(0);
    send('keydown', 's', 'KeyS');
    keys.stop();
    expect(notes.at(-1)).toEqual([62, 0]);
    expect(vi.getTimerCount()).toBe(0);
  });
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
