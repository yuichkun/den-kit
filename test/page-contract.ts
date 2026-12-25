// Exercise the release's page handler and its source with the same Fetch requests.
import type { PageFiles, PageOrigins } from '../web/answer.ts';

export const pageOrigins: PageOrigins = {
  page: 'https://page.test',
  work: 'https://*.works.test',
  account: 'https://account.test',
  share: 'https://links.test',
  app: 'https://site.test/#download',
  data: null,
};

export const pageFiles: PageFiles = {
  async file(path, headers) {
    if (path === 'index.html')
      return new Response('<html><head><title>den-kit</title></head><body></body></html>', {
        headers: { 'content-type': 'text/html', etag: '"page"' },
      });
    if (!path.startsWith('assets/')) return null;
    if (headers.get('if-none-match') === '"asset"')
      return new Response(null, { status: 304, headers: { etag: '"asset"' } });
    return new Response(path, {
      headers: {
        'content-type': 'text/javascript',
        etag: '"asset"',
        'content-security-policy': 'frame-src *',
      },
    });
  },
};

export async function pageContract(send: (request: Request) => Promise<Response>) {
  const check = (ok: boolean, message: string) => {
    if (!ok) throw Error(message);
  };
  const { page, work, account, share, app } = pageOrigins;
  const get = (path: string, init?: RequestInit) => send(new Request(page + path, init));
  const isolated = (res: Response, path: string) => {
    for (const [key, value] of Object.entries({
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'x-content-type-options': 'nosniff',
    }))
      check(res.headers.get(key) === value, 'Wrong ' + key + ' on ' + path);
  };
  const meta = `<meta name="den-kit-work-origin" content="${work}"><meta name="den-kit-account-origin" content="${account}"><meta name="den-kit-share-origin" content="${share}"><meta name="den-kit-app-page" content="${app}"></head>`;
  for (const path of ['/', '/index.html']) {
    const res = await get(path);
    check(res.status === 200 && (await res.text()).includes(meta), 'No values in ' + path);
    check(res.headers.get('content-type') === 'text/html; charset=utf-8', 'Wrong type on ' + path);
    check(res.headers.get('content-security-policy') === 'frame-src ' + work, 'Wrong frames');
    check(res.headers.get('cache-control') === 'no-cache' && !res.headers.has('etag'), 'Cached');
    isolated(res, path);
    const head = await get(path, { method: 'HEAD' });
    check(head.status === 200 && head.body === null, 'Wrong HEAD on ' + path);
  }
  const asset = await get('/assets/app.js');
  check(asset.status === 200 && (await asset.text()) === 'assets/app.js', 'Wrong file');
  check(asset.headers.get('etag') === '"asset"', 'Lost the file headers');
  check(!asset.headers.has('content-security-policy'), 'Kept the file policy');
  isolated(asset, '/assets/app.js');
  const cached = await get('/assets/app.js', { headers: { 'if-none-match': '"asset"' } });
  check(cached.status === 304, 'No 304');
  isolated(cached, 'a 304');
  for (const [path, scripts] of [
    ['/assets/compiler.worker-X1.js', "'unsafe-eval' 'wasm-unsafe-eval'"],
    ['/assets/canvas.worker-X2.js', 'blob:'],
  ])
    check(
      (await get(path)).headers.get('content-security-policy') ===
        `default-src 'none'; script-src ${page}/assets/ ${scripts}`,
      'Wrong worker policy on ' + path,
    );
  check((await get('/', { method: 'POST' })).status === 405, 'Accepted a POST');
  for (const path of ['/missing.html', '/assets/', '/%2e%2e/secret', '/assets/a%2fb.js'])
    check((await get(path)).status === 404, 'Served ' + path);
}
