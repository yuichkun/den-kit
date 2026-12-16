import { describe, expect, it } from 'vite-plus/test';
import { interleave, wavFile, wavHeader } from '../../../../src/editor/record/wav.ts';

describe('a recording of the sound as a WAV file', () => {
  it('puts one sample of each channel after another', () => {
    const left = Float32Array.of(1, 2, 3);
    const right = Float32Array.of(-1, -2, -3);
    expect([...interleave([left, right])]).toEqual([1, -1, 2, -2, 3, -3]);
  });

  it('says what it holds: 32-bit float, its channels, its rate and its length', () => {
    const header = wavHeader(48000, 2, 48000);
    const view = new DataView(header.buffer);
    const text = (at: number) => String.fromCharCode(...header.subarray(at, at + 4));
    expect([text(0), text(8), text(12), text(38), text(50)]).toEqual([
      'RIFF',
      'WAVE',
      'fmt ',
      'fact',
      'data',
    ]);
    expect(view.getUint32(4, true)).toBe(header.length - 8 + 48000 * 8);
    expect(view.getUint16(20, true)).toBe(3);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(48000 * 8);
    expect(view.getUint16(32, true)).toBe(8);
    expect(view.getUint16(34, true)).toBe(32);
    expect(view.getUint32(46, true)).toBe(48000);
    expect(view.getUint32(54, true)).toBe(48000 * 8);
  });

  it('keeps every sample as it was, in the order the pieces came', async () => {
    const first = interleave([Float32Array.of(0.1, 0.2), Float32Array.of(-0.1, -0.2)]);
    const second = interleave([Float32Array.of(0.3), Float32Array.of(-0.3)]);
    const file = wavFile([first, second], 2, 48000);
    expect(file.type).toBe('audio/wav');
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect(new DataView(bytes.buffer).getUint32(46, true)).toBe(3);
    const samples = new Float32Array(bytes.slice(58).buffer);
    expect([...samples]).toEqual([...first, ...second]);
  });
});
