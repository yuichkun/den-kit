import { describe, expect, it } from 'vite-plus/test';
import { soundClock } from '../../../../src/editor/record/sound-clock.ts';

describe('when the sound of a recording was made', () => {
  it('follows the pieces while the audio runs', () => {
    const clock = soundClock(48000);
    clock.piece(0, 1000);
    clock.piece(1024, 1000 + (1024 / 48000) * 1000);
    expect(clock.madeAt(0)).toBe(1000);
    expect(clock.madeAt(480)).toBeCloseTo(1010);
    expect(clock.madeAt(1024 + 480)).toBeCloseTo(1000 + (1504 / 48000) * 1000);
  });

  it('jumps where the audio was held, and goes on from the piece made after it', () => {
    const clock = soundClock(48000);
    clock.piece(0, 1000);
    // The audio was held for ten seconds after the first second of sound.
    clock.piece(48000, 12000);
    clock.piece(49024, 12000 + (1024 / 48000) * 1000);
    expect(clock.madeAt(47999)).toBeCloseTo(2000, 0);
    expect(clock.madeAt(48000)).toBe(12000);
    expect(clock.madeAt(48000 + 4800)).toBeCloseTo(12100);
  });

  it('answers for the sound past the last piece that came in, from that piece', () => {
    const clock = soundClock(48000);
    clock.piece(0, 500);
    expect(clock.madeAt(96000)).toBe(2500);
  });

  it('has nothing to say before any sound came in', () => {
    expect(() => soundClock(48000).madeAt(0)).toThrow('No sound has come in yet.');
  });
});
