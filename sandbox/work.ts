// Each work origin serves the same boot page and scripts. Only the service worker
// can answer requests for files in a work.
import { isolationHeaders } from './policy.ts';
import { BOOT_PATH, BOOT_SCRIPT, CLEAR_PATH, WORKER_PATH, isWorkLabel } from './paths.ts';

/** The den-kit page that embeds works. */
export interface WorkOrigins {
  /** The den-kit page's origin. */
  page: string;
}

export interface WorkFiles {
  /** A file relative to work-origin/ in the web bundle, or null. */
  file(path: string): Promise<Response | null>;
}

/** Answer a request to a work origin. */
export async function answerWork(
  request: Request,
  origins: WorkOrigins,
  files: WorkFiles,
): Promise<Response> {
  const { page } = origins;
  const url = new URL(request.url);
  const headers = new Headers({
    ...isolationHeaders,
    'content-security-policy': [
      "default-src 'none'",
      'script-src ' + url.origin + BOOT_SCRIPT,
      'worker-src ' + url.origin + WORKER_PATH,
      'connect-src ' + url.origin + CLEAR_PATH,
      "base-uri 'none'",
      "form-action 'none'",
      'frame-ancestors ' + page,
    ].join('; '),
    'referrer-policy': 'same-origin',
  });
  const empty = (status: number) => new Response(null, { status, headers });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('allow', 'GET, HEAD');
    return empty(405);
  }
  const [label, ...site] = url.hostname.split('.');
  if (
    !isWorkLabel(label) ||
    !site.length ||
    site.some(part => !/^[a-z0-9-]+$/.test(part)) ||
    url.origin === page ||
    url.search
  )
    return empty(404);

  const dest = request.headers.get('sec-fetch-dest');
  const from = request.headers.get('referer');
  const boot = from === url.origin + BOOT_PATH;
  const registration = request.headers.get('service-worker') === 'script';
  if (request.headers.has('upgrade')) return empty(403);
  switch (url.pathname) {
    case BOOT_PATH:
      if (registration || dest !== 'iframe' || !from || URL.parse(from)?.origin !== page)
        return empty(403);
      break;
    case BOOT_SCRIPT:
      if (registration || dest !== 'script' || !boot) return empty(403);
      break;
    case WORKER_PATH:
      // Chromium uses the worker script itself as the referrer for automatic updates.
      if (!registration || dest !== 'serviceworker' || (!boot && from !== url.href))
        return empty(403);
      break;
    case CLEAR_PATH:
      if (registration || dest !== 'empty' || !boot) return empty(403);
      headers.set('clear-site-data', '"storage"');
      return empty(204);
    default:
      return empty(404);
  }

  const file = await files.file(url.pathname.slice(1));
  if (!file?.ok) return empty(404);
  headers.set('content-type', url.pathname === BOOT_PATH ? 'text/html' : 'text/javascript');
  const head = request.method === 'HEAD';
  if (head) void file.body?.cancel();
  return new Response(head ? null : file.body, { headers });
}
