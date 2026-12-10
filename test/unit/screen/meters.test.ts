import { expect, it } from 'vite-plus/test';
import { soundLampLit } from '../../../src/screen/meters.ts';

it('reads the sound lamp threshold in dBFS, including its floor and full scale', () => {
  expect(soundLampLit(0, 0)).toBe(false);
  expect(soundLampLit(0.0009, 0)).toBe(false);
  expect(soundLampLit(0.001, 0)).toBe(true);
  expect(soundLampLit(0.031, 0.5)).toBe(false);
  expect(soundLampLit(0.032, 0.5)).toBe(true);
  expect(soundLampLit(0.99, 1)).toBe(false);
  expect(soundLampLit(1, 1)).toBe(true);
});
