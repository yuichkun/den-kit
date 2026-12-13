// Serve a playable build across two origins. Only the release supplies the player.
// Uploaded assets stay data, and only the separate parts origin serves code part pages.
import { ASSETS } from '../src/work/files.ts';
import {
  isPlayablePath,
  PARTS_FOLDER,
  PLAYABLE_MANIFEST,
  PLAYER_FOLDER,
  PLAYER_PAGE,
  PROCESSOR_MODULE,
  PROCESSOR_WASM,
} from '../src/work/playable.ts';
import { canvasWorkerPolicy, isCanvasWorkerScript } from '../src/screen/canvas-policy.ts';
import { forbiddenDestination, sandboxHeaders } from './policy.ts';

export interface ShareOrigins {
  /** The page embedding the player. */
  page: string;
  player: string;
  parts: string;
}

export type WorkFile =
  | { status: 200; body: ReadableStream; contentType: string; size: number; etag: string }
  | { status: 304; etag: string };

export interface ShareFiles {
  /** An uploaded file, unchanged since ifNoneMatch, or missing. */
  work(path: string, ifNoneMatch: string | null): Promise<WorkFile | null>;
  /** A file relative to share-player/ in the release, with its decoded body. */
  player(path: string): Promise<Response | null>;
}

const COVER = 'cover.png';
const uploaded = new Set([PLAYABLE_MANIFEST, PROCESSOR_MODULE, PROCESSOR_WASM, COVER]);

function sharePath(pathname: string, at: 'player' | 'parts') {
  if (at === 'player' && pathname === '/') return PLAYER_PAGE;
  if (at === 'parts' && pathname === '/' + PARTS_FOLDER) return PARTS_FOLDER + 'index.html';
  try {
    if (/%2f/i.test(pathname)) return null;
    const path = decodeURIComponent(pathname.slice(1));
    if (!isPlayablePath(path)) return null;
    if (at === 'parts') return path.startsWith(PARTS_FOLDER) ? path : null;
    return path === PLAYER_PAGE ||
      path.startsWith(PLAYER_FOLDER) ||
      uploaded.has(path) ||
      path.startsWith(ASSETS)
      ? path
      : null;
  } catch {
    return null;
  }
}

/** Answer a request on one of a share's two work origins. */
export async function answerShare(
  request: Request,
  at: 'player' | 'parts',
  origins: ShareOrigins,
  files: ShareFiles,
): Promise<Response> {
  const url = new URL(request.url);
  const player = at === 'player';
  const parent = player ? origins.page : origins.player;
  // CSP checks every ancestor. The referrer check below also pins the immediate parent.
  const headers = new Headers(
    player
      ? sandboxHeaders([parent], {
          player: { scripts: origins.player + '/' + PLAYER_FOLDER, parts: origins.parts },
        })
      : sandboxHeaders([parent, origins.page]),
  );
  const empty = (status: number) => new Response(null, { status, headers });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('allow', 'GET, HEAD');
    return empty(405);
  }
  const path = sharePath(url.pathname, at);
  if (
    !path ||
    url.origin !== origins[at] ||
    url.origin === origins.page ||
    origins.player === origins.parts
  )
    return empty(404);
  if (forbiddenDestination(request)) return empty(403);
  const dest = request.headers.get('sec-fetch-dest');
  const from = request.headers.get('referer');
  const frame = path === PLAYER_PAGE || path === PARTS_FOLDER + 'index.html';
  if (dest === 'iframe' || frame) {
    if (!frame || dest !== 'iframe' || !from || URL.parse(from)?.origin !== parent)
      return empty(403);
  } else if (
    path !== COVER &&
    (dest || from) &&
    (!from || URL.parse(from)?.origin !== url.origin)
  ) {
    return empty(403);
  }

  const head = request.method === 'HEAD';
  headers.set('vary', 'Sec-Fetch-Dest, Referer, Service-Worker');
  headers.set('cache-control', 'no-cache');
  if (path === PLAYER_PAGE || path.startsWith(PLAYER_FOLDER)) {
    const file = await files.player(path);
    if (!file) return empty(404);
    for (const key of ['content-type', 'etag', 'last-modified']) {
      const value = file.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
    // A Fetch response can still name the encoded length after decoding the body.
    const length = file.headers.get('content-length');
    if (length && !file.headers.has('content-encoding')) headers.set('content-length', length);
    if (isCanvasWorkerScript('/' + path))
      headers.set(
        'content-security-policy',
        canvasWorkerPolicy(origins.player, ['/' + PLAYER_FOLDER]),
      );
    if (head) void file.body?.cancel();
    return new Response(head ? null : file.body, { status: file.status, headers });
  }
  const file = await files.work(path, request.headers.get('if-none-match'));
  if (!file) return empty(404);
  headers.set('etag', file.etag);
  if (file.status === 304) return empty(304);
  headers.set('content-type', file.contentType);
  headers.set('content-length', String(file.size));
  if (head) void file.body.cancel();
  return new Response(head ? null : file.body, { headers });
}
