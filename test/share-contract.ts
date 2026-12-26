// Run the same requests through the Fetch handler or a Worker serving this fixture.
// No test runner or Node APIs are needed inside the Worker.
import type { ShareFiles, ShareOrigins } from '../sandbox/share.ts';

const etag = '"take-2"';
export const shareFiles: ShareFiles = {
  async player(path) {
    if (path === 'player/missing') return null;
    return new Response('release/' + path, {
      headers: { 'cache-control': 'public, max-age=3600' },
    });
  },
  async work(path, ifNoneMatch) {
    if (path === 'assets/missing') return null;
    if (ifNoneMatch === etag) return { status: 304, etag };
    const data = new TextEncoder().encode('upload/' + path);
    return {
      status: 200,
      contentType: 'application/octet-stream',
      body: new Response(data).body!,
      size: data.length,
      etag,
    };
  },
};

export async function shareContract(
  send: (request: Request) => Promise<Response>,
  origins: ShareOrigins,
) {
  const { page, player, parts } = origins;
  const frame = (referer: string) => ({ 'sec-fetch-dest': 'iframe', referer: referer + '/' });
  const get = (url: string, headers: Record<string, string> = {}, method = 'GET') =>
    send(new Request(url, { headers, method }));
  const check = (ok: boolean, message: string) => {
    if (!ok) throw Error(message);
  };
  for (const [url, expected, headers] of [
    [player + '/?parts=' + parts + '/parts/', 'release/index.html', frame(page)],
    [player + '/index.html', 'release/index.html', frame(page)],
    [
      player + '/player/main.js',
      'release/player/main.js',
      { referer: player, 'sec-fetch-dest': 'script' },
    ],
    [player + '/build.json', 'upload/build.json', {}],
    [player + '/processor.js', 'upload/processor.js', {}],
    [player + '/processor.wasm', 'upload/processor.wasm', {}],
    [player + '/assets/kick%20+%20hat.wav', 'upload/assets/kick + hat.wav', {}],
    [player + '/cover.png', 'upload/cover.png', {}],
    [parts + '/parts/?part=meter', 'upload/parts/index.html', frame(player)],
    [parts + '/parts/index.html', 'upload/parts/index.html', frame(player)],
    [parts + '/parts/assets/app.js', 'upload/parts/assets/app.js', {}],
  ] as const) {
    const response = await get(url, headers);
    const body = new TextDecoder().decode(await response.arrayBuffer());
    check(response.status === 200 && body === expected, 'Wrong file for ' + url);
    check(
      response.headers.get('origin-agent-cluster') === '?1',
      'Missing origin isolation on ' + url,
    );
    const head = await get(url, headers, 'HEAD');
    check(head.status === 200 && head.body === null, 'Wrong HEAD for ' + url);
    const allowlist = url.startsWith(parts + '/') ? '(response-origin)' : null;
    for (const r of [response, head])
      check(
        r.headers.get('connection-allowlist') === allowlist,
        'Wrong connection policy on ' + url,
      );
    if (expected.startsWith('upload/')) {
      check(
        head.headers.get('content-length') === String(expected.length),
        'Wrong size for ' + url,
      );
      check(
        response.headers.get('content-type') === 'application/octet-stream',
        'Wrong type for ' + url,
      );
      const same = await get(url, { ...headers, 'if-none-match': etag });
      check(same.status === 304 && same.body === null, 'Expected a 304 for ' + url);
      check(
        same.headers.get('connection-allowlist') === allowlist,
        'Wrong 304 connection policy on ' + url,
      );
      for (const r of [response, head, same])
        check(
          r.headers.get('cache-control') === 'no-cache' && r.headers.get('etag') === etag,
          'Wrong validators for ' + url,
        );
    }
  }
  for (const url of [
    player + '/parts/index.html',
    player + '/work.json',
    player + '/assets/',
    player + '/player/missing',
    player + '/assets/missing',
    player + '/player/%2Fsecret',
    player + '/assets/%5C',
    player + '/assets/%ZZ',
    parts + '/',
    parts + '/index.html',
    parts + '/build.json',
    parts + '/cover.png',
    parts + '/player/app.js',
    parts + '/assets/kick.wav',
    parts + '/parts//file',
  ])
    check((await get(url)).status === 404, 'Unexpected route ' + url);
  for (const [url, parent] of [
    [player + '/', page],
    [parts + '/parts/', player],
  ]) {
    check((await get(url, frame(parent), 'POST')).status === 405, 'Accepted POST on ' + url);
    for (const headers of [
      frame('https://other.example'),
      frame(parent === page ? player : page),
      { 'sec-fetch-dest': 'iframe' },
    ])
      check((await get(url, headers)).status === 403, 'Accepted the wrong parent on ' + url);
    for (const dest of ['document', 'object', 'embed', 'frame', 'serviceworker'])
      check(
        (await get(url, { ...frame(parent), 'sec-fetch-dest': dest })).status === 403,
        'Accepted ' + dest + ' on ' + url,
      );
  }
  for (const url of [player + '/player/main.js', parts + '/parts/main.js']) {
    for (const [name, value] of [
      ['service-worker', 'script'],
      ['sec-fetch-dest', 'serviceworker'],
    ])
      check(
        (await get(url, { [name]: value })).status === 403,
        'Allowed a service worker on ' + url,
      );
  }
}
