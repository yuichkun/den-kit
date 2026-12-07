// Which keys belong to an input method that is composing.
import { describe, expect, it } from 'vite-plus/test';
import { composing } from '../../../src/editor/keys.ts';

const key = (init: Partial<KeyboardEvent>) => init as KeyboardEvent;

describe('composing', () => {
  it('leaves keys pressed during a conversion to the input method', () => {
    expect(composing(key({ key: 'Escape', isComposing: true, keyCode: 27 }))).toBe(true);
    // Some browsers mark the key that ends a conversion only with keyCode 229.
    expect(composing(key({ key: 'Enter', isComposing: false, keyCode: 229 }))).toBe(true);
    expect(composing(key({ key: 'Escape', isComposing: false, keyCode: 27 }))).toBe(false);
  });
});
