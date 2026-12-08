// Whether BrowserPod's servers answer: a socket to its disk server that opens says yes;
// one that fails, never answers or cannot be made says no, and the socket is closed.
import { describe, expect, it } from 'vite-plus/test';
import { PROBE_URL, reachesBrowserPod } from '../../../desktop/page/browserpod.ts';

type Outcome = 'open' | 'error' | 'close' | 'silent' | 'throw';
function scope(outcome: Outcome) {
  const made: FakeSocket[] = [];
  class FakeSocket {
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    closed = false;
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      if (outcome === 'throw') throw new SyntaxError('blocked');
      made.push(this);
      if (outcome !== 'silent') setTimeout(() => this[`on${outcome}`]?.(), 1);
    }
    close() {
      this.closed = true;
    }
  }
  return { made, scope: { WebSocket: FakeSocket as unknown as typeof WebSocket } };
}

describe("whether BrowserPod's servers answer", () => {
  it('is yes when the socket opens, and the socket is closed', async () => {
    const { made, scope: s } = scope('open');
    expect(await reachesBrowserPod(s)).toBe(true);
    expect(made.map(m => [m.url, m.closed])).toEqual([[PROBE_URL, true]]);
  });

  it('is no when the socket fails, closes, never answers, or cannot be made', async () => {
    for (const outcome of ['error', 'close', 'silent', 'throw'] as const) {
      const { made, scope: s } = scope(outcome);
      expect(await reachesBrowserPod(s, 20), outcome).toBe(false);
      expect(
        made.every(m => m.closed),
        outcome,
      ).toBe(true);
    }
  });
});
