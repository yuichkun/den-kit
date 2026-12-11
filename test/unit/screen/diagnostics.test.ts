import { expect, it } from 'vite-plus/test';
import {
  canvasError,
  missingPartError,
  SCREEN_ERROR_LIMIT,
} from '../../../src/screen/diagnostics.ts';

it('uses the same 1,500-unit budget for screen errors', () => {
  expect(SCREEN_ERROR_LIMIT).toBe(1500);
});

it('fits the part name, path, separators and available names into one message', () => {
  const base = 'No part "pad" (src/parts/pad.ts).';
  const parts = ['bass', 'bell'];
  const message = base + ' Parts: bass, bell.';
  expect(missingPartError('pad', [])).toBe(base);
  for (let limit = 0; limit <= message.length + 1; limit++) {
    expect(missingPartError('pad', parts, limit)).toBe(message.slice(0, limit));
  }
});

it('cuts the canvas message at its limit and keeps the source line separately', () => {
  expect(canvasError('Draw 🎵', 2, 7)).toEqual({ error: 'Draw 🎵', line: 2 });
  expect(canvasError('Draw 🎵', 2, 6)).toEqual({ error: 'Draw ', line: 2 });
  expect(canvasError('Draw', 'unknown')).toEqual({ error: 'Draw', line: undefined });
});
