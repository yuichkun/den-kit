// A browser imports a CORS-readable public asset directly. The address-space
// restriction must be understood by the browser before making the request.
import type { Fetch } from '../src/host/index.ts';
import { limitedBytes } from '../sandbox/policy.ts';
export const browserFetch: Fetch = {
  async get(input, maxBytes) {
    const url = URL.parse(input);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Choose a public HTTP or HTTPS address.');
    const init: RequestInit & { targetAddressSpace: 'public' } = {
      targetAddressSpace: 'public',
      credentials: 'omit',
      mode: 'cors',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(30_000),
    };
    const req = new Request(url, init);
    if ((req as Request & { targetAddressSpace?: string }).targetAddressSpace !== 'public')
      throw new Error(
        'This browser cannot check public addresses. Import the file from your computer.',
      );
    const r = await fetch(req).catch(() => {
      throw new Error(
        'Could not read this URL. Check the address or import the file from your computer.',
      );
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw new Error('The asset could not be read (' + r.status + ').');
    }
    const bytes = await limitedBytes(r.body, maxBytes).catch(error => {
      if (error instanceof RangeError) throw new Error('The file is too large to import.');
      throw error;
    });
    return {
      bytes,
      type: r.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream',
      url: r.url,
    };
  },
};
