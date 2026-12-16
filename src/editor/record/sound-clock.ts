// When the sound of a recording was made, on the page's clock. The sound comes in pieces that each say when
// their first sample was made (src/sound/tap.ts). While the audio runs, one piece follows the other; when
// the browser or a host holds the audio, the next piece is made later than the samples before it end. A
// video picks its pictures by this clock, so that each picture is the one the page showed when its sound
// was made, also after the audio was held.

export interface SoundClock {
  /** A piece that begins at sample `from` of the recording was made at `madeAt`. Pieces come in order. */
  piece(from: number, madeAt: number): void;
  /**
   * When sample `at` of the recording was made. Asked for samples in rising order: what lies before the
   * sample asked for is let go of.
   */
  madeAt(at: number): number;
}

export function soundClock(sampleRate: number): SoundClock {
  /** Where each piece that may still be asked about begins, and when it was made; oldest first. */
  const pieces: { from: number; madeAt: number }[] = [];
  return {
    piece(from, madeAt) {
      pieces.push({ from, madeAt });
    },
    madeAt(at) {
      while (pieces.length > 1 && pieces[1]!.from <= at) pieces.shift();
      const piece = pieces[0];
      if (!piece) throw new Error('No sound has come in yet.');
      return piece.madeAt + ((at - piece.from) / sampleRate) * 1000;
    },
  };
}
