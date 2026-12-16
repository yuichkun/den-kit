import { describe, expect, it } from 'vite-plus/test';
import { click, delayOf } from '../../../../src/editor/record/aac-delay.ts';

/** The click as an encoder that puts `delay` samples before the sound gives it back. */
const late = (delay: number) => {
  const sound = click();
  const out = new Float32Array(sound.length + delay);
  out.set(sound, delay);
  return out;
};

describe("how late the sound comes out of the computer's AAC encoder", () => {
  it('is where the click comes out, past where it went in', () => {
    expect(delayOf(late(2112))).toBe(2112);
    expect(delayOf(late(1024))).toBe(1024);
  });

  it('is none when the click comes out where it went in, or does not come out at all', () => {
    expect(delayOf(click())).toBe(0);
    expect(delayOf(new Float32Array(8192))).toBe(0);
    expect(delayOf(new Float32Array(0))).toBe(0);
  });

  it('is none when what comes out says nothing believable', () => {
    expect(delayOf(late(4097))).toBe(0);
  });
});
