// The player's report that the work started to sound, for a server that counts plays, such as
// the server of shared works. When the page is opened with ?played= naming an address on its own
// origin, the player posts there, with nothing in it, the first time its sound starts. A page
// opened without it reports nowhere.

/** The address ?played= names, when it is on the page's own origin (http or https). */
export function playedAddress(page: string): string | null {
  const url = new URL(page);
  const named = url.searchParams.get('played');
  if (!named) return null;
  try {
    const address = new URL(named, url);
    return /^https?:$/.test(address.protocol) && address.origin === url.origin
      ? address.href
      : null;
  } catch {
    return null;
  }
}

/** A POST with nothing in it, which the browser finishes even when the page closes. */
const post = (address: string) => fetch(address, { method: 'POST', keepalive: true });

/**
 * Reports the first sound to the page's ?played= address: the function it returns sends the report
 * the first time it is called, and never again. A report that fails is dropped; the work plays all
 * the same.
 */
export function firstSoundReport(
  page: string,
  send: (address: string) => Promise<unknown> = post,
): () => void {
  let address = playedAddress(page);
  return () => {
    if (!address) return;
    void send(address).catch(() => undefined);
    address = null;
  };
}
