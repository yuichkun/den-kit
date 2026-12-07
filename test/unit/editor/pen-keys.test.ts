// The keys the pen holds back from the patch and the plugin: the ones that edit
// them or open what adds to them. Drawing, viewing, playing and the app's own
// keys go on as usual.
import { describe, expect, it } from 'vite-plus/test';
import { heldByPen } from '../../../src/editor/keys.ts';

const key = (
  code: string,
  mods: Partial<Record<'meta' | 'ctrl' | 'shift' | 'alt', boolean>> = {},
) =>
  ({
    code,
    metaKey: !!mods.meta,
    ctrlKey: !!mods.ctrl,
    shiftKey: !!mods.shift,
    altKey: !!mods.alt,
  }) as KeyboardEvent;

describe('heldByPen', () => {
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
    ])
      expect(heldByPen(e), JSON.stringify(e)).toBe(false);
  });
});
