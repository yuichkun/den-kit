// Inert requests run through the same registry policy as a package install.
import { describe, it, expect, vi } from 'vite-plus/test';
import { registryFetch } from '../../../desktop/page/browserpod.ts';
describe('registry access', () => {
  it('opens only for the install and leaves redirects and credentials disabled', async () => {
    let installing = false;
    const output = vi.fn(async () => new Response('fixture'));
    const gate = registryFetch(
      () => installing,
      (url, init) => init.defaultFetch(url, init),
    );
    const registry = 'https://registry.npmjs.org/example';
    const init = { defaultFetch: output };
    expect((await gate(registry, init)).status).toBe(403);
    installing = true;
    expect(await (await gate(registry, init)).text()).toBe('fixture');
    expect((await gate('https://example.test/metadata', init)).status).toBe(403);
    expect(output).toHaveBeenCalledTimes(1);
    expect(output).toHaveBeenCalledWith(
      registry,
      expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
    );
  });
});
