// Inert requests run through the same registry policy as a package install.
import type { FetchInit } from '@leaningtech/browserpod';
import { describe, it, expect, vi } from 'vite-plus/test';
import { registryFetch } from '../../../desktop/page/browserpod.ts';
describe('registry access', () => {
  it('opens only for the install and leaves redirects and credentials disabled', async () => {
    let installation: AbortController | undefined;
    const output = vi.fn(async () => new Response('fixture'));
    const adapt = vi.fn((url: string, init: FetchInit) => init.defaultFetch(url, init));
    const gate = registryFetch(() => installation?.signal, adapt);
    const registry = 'https://registry.npmjs.org/example';
    const init = { defaultFetch: output };
    const blocked = await gate(registry, init);
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get('x-den-kit-network')).toBe('blocked');
    installation = new AbortController();
    expect(await (await gate(registry, init)).text()).toBe('fixture');
    expect((await gate('https://example.test/metadata', init)).status).toBe(403);
    expect((await gate(registry, { ...init, method: 'POST' })).status).toBe(403);
    expect((await gate('https://user@registry.npmjs.org/example', init)).status).toBe(403);
    expect((await gate('http://registry.npmjs.org/example', init)).status).toBe(403);
    for (const host of [
      'user:password@registry.npmjs.org',
      'registry.npmjs.org.other.test',
      'registry.npmjs.org:444',
    ])
      expect((await gate(`https://${host}/example`, init)).status).toBe(403);
    expect(adapt).toHaveBeenCalledTimes(1);
    expect(output).toHaveBeenCalledTimes(1);
    expect(output).toHaveBeenCalledWith(
      registry,
      expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
    );
    expect((await gate(registry, { ...init, method: 'HEAD' })).status).toBe(200);
    installation.abort();
    expect((await gate(registry, init)).status).toBe(403);
    expect(output).toHaveBeenCalledTimes(2);
  });

  it('revokes pending fetches and prevents an old install from using the next one', async () => {
    let installation = new AbortController();
    const registry = 'https://registry.npmjs.org/example';
    const output = vi.fn(
      async (_input: RequestInfo | URL, _options?: RequestInit) => new Response('fixture'),
    );
    let delayed!: typeof fetch;
    const gate = registryFetch(
      () => installation.signal,
      (url, init) => {
        delayed = init.defaultFetch;
        return delayed(url, init);
      },
    );
    expect((await gate(registry, { defaultFetch: output })).status).toBe(200);
    const signal = output.mock.calls[0]![1]!.signal!;
    expect(signal.aborted).toBe(false);
    expect((await delayed('https://example.test/elsewhere')).status).toBe(403);
    expect((await delayed(registry, { method: 'POST' })).status).toBe(403);
    installation.abort();
    installation = new AbortController();
    expect(signal.aborted).toBe(true);
    expect((await delayed(registry)).status).toBe(403);
    expect(output).toHaveBeenCalledTimes(1);
    expect((await gate(registry, { defaultFetch: output })).status).toBe(200);
    expect(output).toHaveBeenCalledTimes(2);
  });
});
