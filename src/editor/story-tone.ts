/** A mono 16-bit WAV of a 220 Hz sine at 48 kHz, half a second unless `frames` says otherwise, silent before `from`. */
export function toneWav(
  amplitude: number | ((progress: number) => number),
  frames = 24000,
  from = 0,
): number[] {
  const rate = 48000;
  const view = new DataView(new ArrayBuffer(44 + frames * 2));
  const text = (at: number, s: string) =>
    [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, frames * 2, true);
  for (let i = from; i < frames; i++) {
    const level = typeof amplitude === 'number' ? amplitude : amplitude(i / frames);
    view.setInt16(
      44 + i * 2,
      Math.round(32767 * level * Math.sin((2 * Math.PI * 220 * i) / rate)),
      true,
    );
  }
  return Array.from(new Uint8Array(view.buffer));
}
