import { afterEach, expect, it, vi } from 'vite-plus/test';
import { browserFetch } from '../../web/fetch.ts';

afterEach(() => vi.unstubAllGlobals());

it('requires support for public address checks and refuses embedded credentials', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('Request', class {});
  for (const url of ['file:///sample.wav', 'https://user:pass@example.com/x', 'bad url'])
    await expect(browserFetch.get(url, 1)).rejects.toThrow(/public HTTP/);
  await expect(browserFetch.get('https://example.com/img.png', 1)).rejects.toThrow(
    /cannot check public/,
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('uses CORS without credentials, redirects or referrers and limits the bytes read', async () => {
  vi.stubGlobal(
    'Request',
    class extends Request {
      readonly targetAddressSpace?: string;
      constructor(input: URL, init: RequestInit & { targetAddressSpace?: string }) {
        super(input, init);
        this.targetAddressSpace = init.targetAddressSpace;
      }
    },
  );
  const fetch = vi.fn(async (_req: Request) => new Response('audio'));
  vi.stubGlobal('fetch', fetch);
  await expect(browserFetch.get('https://example.com/test', 4)).rejects.toThrow(/too large/);
  expect(fetch.mock.calls[0]?.[0]).toMatchObject({
    url: 'https://example.com/test',
    method: 'GET',
    mode: 'cors',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    targetAddressSpace: 'public',
  });
});
