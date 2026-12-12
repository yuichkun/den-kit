// A browser imports a CORS-readable public asset directly. The address-space
// restriction must be understood by the browser before making the request.
import type { Fetch } from '../src/host/index.ts';
import { limitedBytes } from '../sandbox/policy.ts';
export const browserFetch: Fetch = {
  async get(input, maxBytes) {
    const url = new URL(input);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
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
    const r = await fetch(req);
    if (!r.ok) throw new Error('The asset could not be read (' + r.status + ').');
    const bytes = await limitedBytes(r.body, maxBytes);
    return {
      bytes,
      type: r.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream',
      url: r.url,
    };
  },
};
