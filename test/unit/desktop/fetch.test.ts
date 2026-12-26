// Simulate asset redirects without making a request or resolving any names.
import { expect, it, vi } from 'vite-plus/test';
import { fetchPublic, type FetchNetwork } from '../../../desktop/fetch.ts';

vi.mock('node:https', () => ({
  request(url: URL, _options: unknown, respond: (response: unknown) => void) {
    const location = url.pathname === '/first' ? '/next' : 'https://cdn.example/file.wav';
    return {
      on() {},
      end() {
        respond(
          url.pathname === '/file.wav'
            ? {
                statusCode: 200,
                headers: {},
                async *[Symbol.asyncIterator]() {
                  yield Buffer.of(1);
                },
              }
            : { statusCode: 302, headers: { location }, resume() {} },
        );
      },
    };
  },
}));

it('checks every hop before looking up another origin and keeps manual imports working', async () => {
  const lookup = vi.fn<FetchNetwork['lookup']>(async () => [{ address: '192.0.2.1', family: 4 }]);
  const network = { lookup, isPublic: () => true };
  const start = 'https://sounds.example/first';
  await expect(fetchPublic(start, 100, network, 'same-origin')).rejects.toThrow('another site');
  expect(lookup.mock.calls).toEqual([['sounds.example'], ['sounds.example']]);
  expect((await fetchPublic(start, 100, network)).url).toBe('https://cdn.example/file.wav');
});
