// The keys the pen holds back from the patch and the plugin: the ones that edit
// them or open what adds to them. Drawing, viewing, playing and the app's own
// keys go on as usual.
import { describe, expect, it } from 'vite-plus/test';
import { heldByPen } from '../../../src/editor/keys.ts';

/** What a US keyboard's key at `code` types, as `KeyboardEvent.key` says it. */
const typed = (code: string, shift: boolean) => {
  if (/^Key[A-Z]$/.test(code)) return shift ? code.slice(3) : code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code))
    return shift ? '!@#$%^&*()'['1234567890'.indexOf(code[5]!)]! : code[5]!;
  return { Space: ' ', BracketLeft: '[', BracketRight: ']', Equal: '=' }[code] ?? code;
};
const key = (
  code: string,
  mods: Partial<Record<'meta' | 'ctrl' | 'shift' | 'alt', boolean>> = {},
  value = typed(code, !!mods.shift),
) =>
  ({
    code,
    key: value,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
  }) as KeyboardEvent;

describe('heldByPen', () => {
  it('holds the letters that edit the view on an AZERTY keyboard', () => {
    expect(heldByPen(key('KeyQ', { ctrl: true }, 'a'))).toBe(true);
    expect(heldByPen(key('KeyA', { ctrl: true }, 'q'))).toBe(false);
    expect(heldByPen(key('KeyZ', { alt: true }, 'w'))).toBe(true);
    expect(heldByPen(key('KeyW', { alt: true }, 'z'))).toBe(false);
  });

  it('holds back the keys that edit the selection or add to the view', () => {
    for (const e of [
      key('Backspace'),
      key('Delete'),
      key('Tab'),
      key('Tab', { shift: true }),
      key('ArrowRight'),
      key('ArrowUp', { shift: true }),
      key('ArrowLeft', { alt: true }),
      key('Space', { shift: true }),
      key('KeyA', { meta: true }),
      key('KeyC', { meta: true }),
      key('KeyV', { ctrl: true }),
      key('KeyD', { meta: true }),
      key('KeyG', { meta: true }),
      key('KeyG', { meta: true, shift: true }),
      key('BracketRight', { meta: true, alt: true }),
      key('KeyL', { meta: true, shift: true }),
      key('KeyH', { meta: true, shift: true }),
      key('KeyH', { ctrl: true, alt: true }),
      key('KeyA', { alt: true }),
      // The keypad with Num Lock off: Delete and the arrows at the keypad's codes.
      key('NumpadDecimal', {}, 'Delete'),
      key('Numpad6', {}, 'ArrowRight'),
      key('Numpad8', { shift: true }, 'ArrowUp'),
      // A layout that types [ at another key.
      key('Digit8', { meta: true, alt: true }, '['),
    ])
      expect(heldByPen(e), JSON.stringify(e)).toBe(true);
  });

  it('lets the rest through: notes on the computer keys, zoom, undo, the app keys', () => {
    for (const e of [
      key('KeyA'),
      key('KeyD'),
      key('Space'),
      key('Escape'),
      key('KeyP'),
      key('KeyZ', { meta: true }),
      key('KeyZ', { meta: true, shift: true }),
      key('KeyK', { meta: true }),
      key('KeyJ', { meta: true }),
      key('KeyE', { meta: true, alt: true }),
      key('Equal', { meta: true }),
      key('Digit1', { shift: true }),
      key('Backspace', { meta: true }),
      key('Enter'),
      // The keypad with Num Lock on types digits.
      key('Numpad6', {}, '6'),
      key('NumpadDecimal', {}, '.'),
    ])
      expect(heldByPen(e), JSON.stringify(e)).toBe(false);
  });
});
