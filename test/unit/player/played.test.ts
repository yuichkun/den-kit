// The player's report of its first sound (src/player/played.ts): only to an address on the page's
// own origin that ?played= names, and only once for the page.
import { describe, expect, it } from 'vite-plus/test';
import { firstSoundReport, playedAddress } from '../../../src/player/played.ts';

const PAGE = 'https://player.test/?parts=https%3A%2F%2Fparts.test%2Fparts%2F';

describe('the address of the first sound report', () => {
  it('is the address ?played= names on the page origin', () => {
    expect(playedAddress(`${PAGE}&played=%2Fplayed`)).toBe('https://player.test/played');
    expect(playedAddress(`${PAGE}&played=https%3A%2F%2Fplayer.test%2Fplays%3Fa%3D1`)).toBe(
      'https://player.test/plays?a=1',
    );
  });

  it('is none without ?played=, or for an address on another origin or of another kind', () => {
    for (const played of [
      '',
      'https%3A%2F%2Fother.test%2Fplayed',
      '%2F%2Fother.test%2Fplayed',
      'http%3A%2F%2Fplayer.test%2Fplayed',
      'javascript%3Aalert(1)',
      'data%3Atext%2Fplain%2C1',
      'blob%3Ahttps%3A%2F%2Fplayer.test%2F1',
      'https%3A%2F%2F%5B',
    ])
      expect(playedAddress(`${PAGE}&played=${played}`), played).toBeNull();
    expect(playedAddress(PAGE)).toBeNull();
  });
});

describe('the first sound report', () => {
  it('is sent once for the page, however often the sound starts', () => {
    const sent: string[] = [];
    const report = firstSoundReport(`${PAGE}&played=%2Fplayed`, async address => {
      sent.push(address);
    });
    report();
    report();
    report();
    expect(sent).toEqual(['https://player.test/played']);
  });

  it('is not sent without an address', () => {
    const sent: string[] = [];
    firstSoundReport(PAGE, async address => {
      sent.push(address);
    })();
    expect(sent).toEqual([]);
  });
});
