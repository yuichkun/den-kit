import { expect, it } from 'vite-plus/test';
import { codePictureLimit, readCodePicture } from '../../../src/screen/code-frames.ts';

const dot =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

it('keeps a small PNG and treats missing or non-string replies as no picture', () => {
  const limit = codePictureLimit({ width: 1, height: 1 });
  expect(readCodePicture(dot, limit)).toBe(dot);
  expect(readCodePicture(null, limit)).toBeNull();
  expect(readCodePicture({ length: dot.length }, limit)).toBeNull();
});

it('accepts a reply at the limit and drops it when it is one character over', () => {
  expect(readCodePicture(dot, dot.length)).toBe(dot);
  expect(readCodePicture(dot, dot.length - 1)).toBeNull();
});

it('treats plain text and an empty PNG data URL as no picture', () => {
  const limit = codePictureLimit({ width: 1, height: 1 });
  expect(readCodePicture('no picture', limit)).toBeNull();
  expect(readCodePicture('data:image/png;base64,', limit)).toBeNull();
});

it('counts the URL prefix and padded base64 for the rounded canvas dimensions', () => {
  expect(codePictureLimit({ width: 100, height: 50 })).toBe(28_122);
  expect(codePictureLimit({ width: 1.5, height: 2.5 })).toBe(1426);
  expect(codePictureLimit({ width: 0.2, height: 0.3 })).toBe(1394);
});

it('allows for encoding overhead at the largest supported part size', () => {
  expect(codePictureLimit({ width: 8000, height: 8000 })).toBe(344_757_462);
});
