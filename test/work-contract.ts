// Exercise the release handler and the loopback servers with the same Fetch requests.
import type { WorkFiles } from '../sandbox/work.ts';

export const workFixture: WorkFiles = {
  async file(path) {
    return new Response(path, {
      headers: {
        'content-security-policy': 'frame-src *',
        'cache-control': 'public',
        'content-type': 'text/plain',
      },
    });
  },
};

export async function workContract(
  send: (request: Request) => Promise<Response>,
  page: string,
  work: string,
) {
  const check = (ok: boolean, message: string) => {
    if (!ok) throw Error(message);
  };
  const get = (path: string, headers: Record<string, string>, method = 'GET') =>
    send(new Request(work + path, { headers, method }));
  const frame = { 'sec-fetch-dest': 'iframe', referer: page + '/' };
  const referer = work + '/boot.html';
  const script = { 'sec-fetch-dest': 'script', referer };
  const register = { 'sec-fetch-dest': 'serviceworker', 'service-worker': 'script', referer };
  const clear = { 'sec-fetch-dest': 'empty', referer };
  for (const [path, headers, type] of [
    ['/boot.html', frame, 'text/html'],
    ['/boot.js', script, 'text/javascript'],
    ['/worker.js', register, 'text/javascript'],
  ] as const) {
    const res = await get(path, headers);
    check(res.status === 200 && (await res.text()) === path.slice(1), 'Wrong file for ' + path);
    for (const [key, value] of Object.entries({
      'content-type': type,
      'cache-control': 'no-store',
      'origin-agent-cluster': '?1',
      'cross-origin-embedder-policy': 'require-corp',
      'cross-origin-resource-policy': 'cross-origin',
      'x-content-type-options': 'nosniff',
      'x-dns-prefetch-control': 'off',
      'referrer-policy': 'same-origin',
    }))
      check(res.headers.get(key) === value, 'Wrong ' + key + ' on ' + path);
    const csp = res.headers.get('content-security-policy')?.split('; ') ?? [];
    for (const rule of [
      "default-src 'none'",
      'script-src ' + work + '/boot.js',
      'worker-src ' + work + '/worker.js',
      'connect-src ' + work + '/clear',
      'frame-ancestors ' + page,
    ])
      check(csp.includes(rule), 'Missing ' + rule + ' on ' + path);
    const head = await get(path, headers, 'HEAD');
    check(head.status === 200 && head.body === null, 'Wrong HEAD on ' + path);
    check(!res.headers.has('clear-site-data'), 'Unexpected cleanup on ' + path);
  }

  for (const path of ['/', '/index.html', '/assets/part.js', '/boot%2Fjs', '/worker.js?x=1'])
    check((await get(path, register)).status === 404, 'Unexpected route ' + path);
  for (const method of ['POST', 'PUT', 'OPTIONS', 'DELETE']) {
    const res = await get('/boot.html', frame, method);
    check(res.status === 405 && res.headers.get('allow') === 'GET, HEAD', 'Accepted ' + method);
  }
  for (const dest of ['document', 'frame', 'object', 'embed', 'serviceworker'])
    check(
      (await get('/boot.html', { ...frame, 'sec-fetch-dest': dest })).status === 403,
      'Accepted ' + dest,
    );
  for (const from of ['', 'invalid', work + '/', 'https://other.example'])
    check(
      (await get('/boot.html', { ...frame, referer: from })).status === 403,
      'Accepted parent ' + from,
    );
  for (const path of ['/boot.html', '/boot.js', '/worker.js', '/clear'])
    check(
      (await get(path, { ...register, referer: work + '/' })).status === 403,
      'Accepted worker from a part on ' + path,
    );
  check((await get('/boot.js', register)).status === 403, 'Accepted boot script as a worker');
  check((await get('/worker.js', script)).status === 403, 'Accepted worker as a script');
  const update = await get('/worker.js', { ...register, referer: work + '/worker.js' });
  check(update.status === 200 && (await update.text()) === 'worker.js', 'Refused worker update');
  check(
    (await get('/worker.js', { ...register, 'service-worker': '' })).status === 403,
    'Missing worker header',
  );
  const refused = await get('/clear', { ...clear, referer: work + '/' });
  check(
    refused.status === 403 && !refused.headers.has('clear-site-data'),
    'Accepted cleanup from a part',
  );
  for (const method of ['GET', 'HEAD']) {
    const res = await get('/clear', clear, method);
    check(
      res.status === 204 && res.body === null && res.headers.get('clear-site-data') === '"storage"',
      'Missing cleanup on ' + method,
    );
  }
}
