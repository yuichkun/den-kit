import { expect, it, vi } from 'vite-plus/test';
import { getShare, publishShare, setBadge, stopShare } from '../../../src/editor/shares.ts';
import type { Account } from '../../../src/host/index.ts';
import type { PlayableBuild } from '../../../src/work/work-file.ts';

const doc = { id: 'patch-123', name: 'Tape Loop' };
const id = 'z2cd3456789a';
const share = { id, work_id: doc.id, live: true, badge: true };
const root = '/v1/shares';
const uploads = `${root}/${id}/uploads`;
const bytes = new Uint8Array([0, 255, 200, 1]).subarray(1, 3);
const cover = new Uint8Array([137, 80, 78, 71]);
const build = async () => ({ build: { 'build.json': bytes }, cover });
const empty = () => new Response(null, { status: 204 });
const start = () => Response.json({ upload_id: 'take1' }, { status: 201 });

it('only looks up this work and only shows a live link', async () => {
  const fetch = vi.fn<Account['fetch']>();
  for (const shares of [[], [{ ...share, live: false }], [share], [{ ...share, badge: false }]]) {
    fetch.mockResolvedValueOnce(Response.json({ shares }));
    expect(await getShare({ fetch }, doc.id)).toEqual(
      shares[0]?.live ? { id, badge: shares[0].badge } : null,
    );
  }
  for (const [path, init] of fetch.mock.calls) {
    expect(path).toBe(root + '?work_id=patch-123');
    expect(init?.method).toBe('GET');
  }
  for (const wrong of [{ work_id: 'another' }, { badge: undefined }]) {
    fetch.mockResolvedValueOnce(Response.json({ shares: [{ ...share, ...wrong }] }));
    await expect(getShare({ fetch }, doc.id)).rejects.toMatchObject({ status: 0 });
  }
});

it('gets the share before building and publishes the title after every file arrives', async () => {
  const files = {
    'index.html': bytes,
    'player/chunk.js': bytes,
    'build.json': bytes,
    'processor.js': bytes,
    'processor.wasm': bytes,
    'parts/index.html': bytes,
    'parts/assets/a#b%.js': bytes,
    'assets/@drums/kick drum+1.wav': bytes,
  };
  const fetch = vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    if (path === root) return Response.json({ share: { ...share, live: false } }, { status: 201 });
    if (path === uploads) return start();
    if (init?.method === 'PUT') return empty();
    return Response.json({ share });
  });
  const progress = vi.fn();
  const result = await publishShare(
    { fetch },
    {
      doc,
      id: null,
      badge: true,
      progress,
      build: async () => {
        expect(fetch).toHaveBeenCalledTimes(1);
        return { build: files, cover };
      },
    },
  );
  expect(result).toEqual({ id, badge: true, files: 7, bytes: 16 });
  const put = uploads + '/take1/files/';
  expect(fetch.mock.calls.map(([path, init]) => [init?.method, path, init?.body])).toEqual([
    ['POST', root, JSON.stringify({ work_id: doc.id })],
    ['POST', uploads, undefined],
    ['PUT', put + 'build.json', bytes],
    ['PUT', put + 'processor.js', bytes],
    ['PUT', put + 'processor.wasm', bytes],
    ['PUT', put + 'parts/index.html', bytes],
    ['PUT', put + 'parts/assets/a%23b%25.js', bytes],
    ['PUT', put + 'assets/%40drums/kick%20drum%2B1.wav', bytes],
    ['PUT', put + 'cover.png', cover],
    ['POST', uploads + '/take1/done', JSON.stringify({ title: doc.name })],
  ]);
  for (const call of [fetch.mock.calls[0], fetch.mock.calls.at(-1)!])
    expect(new Headers(call[1]?.headers).get('content-type')).toBe('application/json');
  expect(progress.mock.calls).toEqual(Array.from({ length: 8 }, (_, i) => [i, 7]));
});

it('hides the badge on a new link before the link can show anything', async () => {
  const fetch = vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    if (path === root) return Response.json({ share: { ...share, live: false } }, { status: 201 });
    if (path === uploads) return start();
    if (init?.method === 'PUT') return empty();
    return Response.json({ share: { ...share, badge: false } });
  });
  const made = await publishShare({ fetch }, { doc, id: null, badge: false, build });
  expect(made.badge).toBe(false);
  expect(fetch.mock.calls.slice(0, 3).map(([path, init]) => [init?.method, path])).toEqual([
    ['POST', root],
    ['PATCH', `${root}/${id}`],
    ['POST', uploads],
  ]);
});

it('changes the badge of a link without an upload, and only when the server confirms it', async () => {
  const fetch = vi
    .fn<Account['fetch']>()
    .mockResolvedValueOnce(Response.json({ share: { ...share, badge: false } }))
    .mockResolvedValueOnce(Response.json({ share: { ...share, badge: false } }));
  await setBadge({ fetch }, id, false);
  expect(fetch.mock.calls.map(([path, init]) => [init?.method, path, init?.body])).toEqual([
    ['PATCH', `${root}/${id}`, JSON.stringify({ badge: false })],
  ]);
  expect(new Headers(fetch.mock.calls[0]![1]?.headers).get('content-type')).toBe(
    'application/json',
  );
  await expect(setBadge({ fetch }, id, true)).rejects.toMatchObject({ status: 0 });
});

it('updates the same link with a fresh upload and never finishes a failed upload', async () => {
  const fetch = vi
    .fn<Account['fetch']>()
    .mockResolvedValueOnce(start())
    .mockRejectedValueOnce(Error('Network down'))
    .mockResolvedValueOnce(Response.json({ upload_id: 'take2' }, { status: 201 }))
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(Response.json({ share }));
  await expect(publishShare({ fetch }, { doc, id, badge: true, build })).rejects.toMatchObject({
    status: 0,
    message: expect.stringMatching(/connection.*try again/i),
  });
  const changed = { ...doc, name: 'Double Loop' };
  expect((await publishShare({ fetch }, { doc: changed, id, badge: true, build })).id).toBe(id);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    uploads,
    uploads + '/take1/files/build.json',
    uploads,
    uploads + '/take2/files/build.json',
    uploads + '/take2/files/cover.png',
    uploads + '/take2/done',
  ]);
  expect(fetch.mock.calls.at(-1)![1]?.body).toBe(JSON.stringify({ title: changed.name }));
});

it('never finishes a canceled upload', async () => {
  const controller = new AbortController();
  const fetch = vi.fn<Account['fetch']>().mockResolvedValueOnce(start()).mockResolvedValue(empty());
  await expect(
    publishShare(
      { fetch },
      {
        doc,
        id,
        badge: true,
        build,
        signal: controller.signal,
        progress(sent, total) {
          if (sent === total) controller.abort();
        },
      },
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch.mock.calls.at(-1)![1]?.method).toBe('PUT');
});

it('refuses unsafe upload IDs and waits for the server to confirm the live link', async () => {
  const fetch = vi
    .fn<Account['fetch']>()
    .mockResolvedValueOnce(Response.json({ upload_id: '..' }, { status: 201 }))
    .mockResolvedValueOnce(start())
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(Response.json({ share: { ...share, live: false } }));
  await expect(publishShare({ fetch }, { doc, id, badge: true, build })).rejects.toMatchObject({
    status: 0,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(publishShare({ fetch }, { doc, id, badge: true, build })).rejects.toMatchObject({
    status: 0,
  });
  expect(fetch.mock.calls.at(-1)![0]).toBe(uploads + '/take1/done');
});

it('reports a lost session and a rejected upload without disclosing service details', async () => {
  const fetch = vi
    .fn<Account['fetch']>()
    .mockResolvedValueOnce(new Response('private', { status: 401 }))
    .mockResolvedValueOnce(start())
    .mockResolvedValueOnce(new Response('private', { status: 413 }));
  await expect(getShare({ fetch }, doc.id)).rejects.toMatchObject({
    status: 401,
    message: expect.stringMatching(/sign in/i),
  });
  await expect(publishShare({ fetch }, { doc, id, badge: true, build })).rejects.toMatchObject({
    status: 413,
    message: expect.stringMatching(/300 MiB/),
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('checks paths and limits including the picture before starting an upload', async () => {
  const fetch = vi.fn<Account['fetch']>();
  const check = (files: PlayableBuild) =>
    publishShare({ fetch }, { doc, id, badge: true, build: async () => ({ build: files, cover }) });
  await expect(check({ 'parts/../other': bytes })).rejects.toMatchObject({ status: 400 });
  const large = new Uint8Array(100 * 1024 * 1024 + 1);
  await expect(check({ 'assets/video.mp4': large })).rejects.toMatchObject({ status: 413 });
  const full = large.subarray(1);
  await expect(
    check({ 'assets/a': full, 'assets/b': full, 'assets/c': full }),
  ).rejects.toMatchObject({ status: 413 });
  const many = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => ['assets/' + i, bytes]));
  await expect(check(many)).rejects.toMatchObject({ status: 413 });
  expect(fetch).not.toHaveBeenCalled();
});

it('confirms a stop only when the account deleted the share', async () => {
  const fetch = vi
    .fn<Account['fetch']>()
    .mockResolvedValueOnce(empty())
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  await stopShare({ fetch }, id);
  // Another account also gets a 404, even when the public link still works.
  await expect(stopShare({ fetch }, id)).rejects.toMatchObject({ status: 404 });
  expect(fetch.mock.calls.map(([path, init]) => [path, init?.method])).toEqual([
    [root + '/' + id, 'DELETE'],
    [root + '/' + id, 'DELETE'],
  ]);
});
