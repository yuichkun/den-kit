// The keys den-kit takes from a code part: only while the part has the focus, a key going down only
// with a person's recent input, and only the keys for playing notes, undo and redo, and stopping notes.
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { partKeys, type PartKeyMessage } from '../../../src/screen/part-keys.ts';

const person = { focused: true, active: true };
const down = (m: PartKeyMessage) => ({ kind: 'keydown', key: '', code: '', ...m });

describe('the keys den-kit takes from a code part', () => {
  let partKey = partKeys();
  beforeEach(() => {
    partKey = partKeys();
  });

  it('takes the computer keys that play notes and move the octave', () => {
    for (const [key, code] of [
      ['a', 'KeyA'],
      ['w', 'KeyW'],
      [';', 'Semicolon'],
      ['z', 'KeyZ'],
      ['x', 'KeyX'],
      ['A', 'KeyA'],
    ])
      expect(partKey(down({ key, code }), person)).toMatchObject({
        type: 'keydown',
        key: key.toLowerCase(),
        code,
        bubbles: true,
      });
    expect(partKey({ kind: 'keyup', key: 'a', code: 'KeyA' }, person)?.type).toBe('keyup');
  });

  it('takes undo, redo and the key that stops every note, with Cmd or Ctrl', () => {
    const undo = partKey(down({ key: 'z', code: 'KeyZ', meta: true }), person);
    expect(undo).toMatchObject({ type: 'keydown', code: 'KeyZ', metaKey: true, shiftKey: false });
    expect(
      partKey(down({ key: 'Z', code: 'KeyZ', meta: true, shift: true }), person),
    ).toMatchObject({ shiftKey: true });
    expect(partKey(down({ key: 'y', code: 'KeyY', ctrl: true }), person)).not.toBeNull();
    expect(partKey(down({ key: '.', code: 'Period', meta: true }), person)).not.toBeNull();
  });

  it("ignores den-kit's other shortcuts and keys", () => {
    for (const m of [
      { key: 'e', code: 'KeyE', meta: true }, // Plugin edit
      { key: 'e', code: 'KeyE', meta: true, alt: true },
      { key: 'j', code: 'KeyJ', meta: true }, // the AI panel
      { key: 'n', code: 'KeyN', meta: true, alt: true }, // New
      { key: 'z', code: 'KeyZ', meta: true, alt: true },
      { key: 'y', code: 'KeyY', ctrl: true, shift: true },
      { key: 'Backspace', code: 'Backspace' }, // deletes the selection
      { key: 'Delete', code: 'Delete' },
      { key: 'Escape', code: 'Escape' },
      { key: 'Enter', code: 'Enter' },
      { key: 'Tab', code: 'Tab' },
      { key: ' ', code: 'Space', shift: true },
      { key: 'a', code: 'KeyA', meta: true }, // select all
      { key: 'a', code: 'KeyA', alt: true },
      { key: 'v', code: 'KeyV', ctrl: true },
      { key: 'b', code: 'KeyB' },
    ])
      expect(partKey(down(m), person), JSON.stringify(m)).toBeNull();
  });

  it('ignores every key while the part does not have the focus', () => {
    const away = { focused: false, active: true };
    expect(partKey(down({ key: 'z', code: 'KeyZ', meta: true }), away)).toBeNull();
    expect(partKey(down({ key: 'a', code: 'KeyA' }), away)).toBeNull();
    expect(partKey({ kind: 'keyup', key: 'a', code: 'KeyA' }, away)).toBeNull();
  });

  it("ignores a key going down without a person's recent input, but lets a key come up", () => {
    const idle = { focused: true, active: false };
    expect(partKey(down({ key: 'z', code: 'KeyZ', meta: true }), idle)).toBeNull();
    expect(partKey(down({ key: 'a', code: 'KeyA' }), idle)).toBeNull();
    // A note held longer than the input counts as recent still ends.
    expect(partKey({ kind: 'keyup', key: 'a', code: 'KeyA' }, idle)?.type).toBe('keyup');
  });

  it('takes only the fields it knows, of their own types', () => {
    expect(
      partKey(down({ key: 'z', code: 'KeyZ', meta: 'yes', ctrl: 1 } as PartKeyMessage), person),
    ).toMatchObject({ metaKey: false, ctrlKey: false, type: 'keydown' }); // the octave key, not undo
    expect(partKey(down({ key: { toString: () => 'a' }, code: 'KeyA' }), person)).toBeNull();
  });

  it('lets a note it took come up under another name or with a modifier held, and only that one', () => {
    expect(partKey(down({ key: ';', code: 'Semicolon' }), person)).not.toBeNull();
    // Shift held meanwhile: ";" comes up as ":".
    expect(
      partKey({ kind: 'keyup', key: ':', code: 'Semicolon', shift: true }, person),
    ).toMatchObject({ type: 'keyup', key: ';', code: 'Semicolon', shiftKey: false });
    expect(partKey(down({ key: 'a', code: 'KeyA' }), person)).not.toBeNull();
    expect(partKey({ kind: 'keyup', key: 'a', code: 'KeyA', meta: true }, person)).not.toBeNull();
    // Once up, or never taken down, such a key is not taken.
    expect(partKey({ kind: 'keyup', key: 'a', code: 'KeyA', meta: true }, person)).toBeNull();
    expect(partKey({ kind: 'keyup', key: 'e', code: 'KeyE', meta: true }, person)).toBeNull();
  });

  it("passes on an event of den-kit's own making, not the fields the part sent", () => {
    // An allowed key named with another key's physical key, or with Shift for another shortcut.
    expect(partKey(down({ key: '.', code: 'KeyE', meta: true }), person)).toMatchObject({
      key: '.',
      code: 'Period',
    });
    expect(partKey(down({ key: 'a', code: 'Digit1', shift: true }), person)).toMatchObject({
      key: 'a',
      code: 'KeyA',
    });
    expect(
      partKey(down({ key: 'Z', code: 'KeyZ', meta: true, shift: true }), person),
    ).toMatchObject({ key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true, altKey: false });
    expect(partKey(down({ key: 'e', code: 'KeyZ', meta: true }), person)).toMatchObject({
      key: 'z',
      code: 'KeyZ',
    });
  });

  it('keeps the Shift of a note key, and passes P on as Shift+P so that it plays the note, not the pen', () => {
    expect(partKey(down({ key: 'A', code: 'KeyA', shift: true }), person)).toMatchObject({
      key: 'a',
      code: 'KeyA',
      shiftKey: true,
    });
    expect(partKey(down({ key: 'a', code: 'KeyA' }), person)).toMatchObject({ shiftKey: false });
    for (const shift of [false, true])
      expect(partKey(down({ key: 'p', code: 'KeyP', shift }), person)).toMatchObject({
        key: 'p',
        code: 'KeyP',
        shiftKey: true,
      });
  });

  it('gives the keyups that end the notes still held, for when the part loses the focus', () => {
    // An AZERTY keyboard: A is where Q is on a US one.
    partKey(down({ key: 'a', code: 'KeyQ' }), person);
    partKey(down({ key: 'z', code: 'KeyW' }), person);
    expect(partKey.holding).toBe(true);
    expect(partKey.release()).toEqual([
      expect.objectContaining({ type: 'keyup', key: 'a', code: 'KeyA' }),
      expect.objectContaining({ type: 'keyup', key: 'z', code: 'KeyZ' }),
    ]);
    expect(partKey.holding).toBe(false);
    expect(partKey.release()).toEqual([]);
    // Released already: its keyup from the part is a key no longer held.
    expect(partKey({ kind: 'keyup', key: 'a', code: 'KeyQ', meta: true }, person)).toBeNull();
  });
});
