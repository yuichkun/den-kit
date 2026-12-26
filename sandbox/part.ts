// A fetch on the work's origin. Only the editor can embed a part. Each read
// gets the file and its policy together, even while the project is rebuilding.
import {
  FILES_PATH,
  REPORT_PATH,
  forbiddenDestination,
  limitedBytes,
  workHeaders,
  type Refusal,
} from './policy.ts';
import { WORKER_PATH } from './paths.ts';

export interface PartFile extends Pick<Policy, 'page' | 'origins' | 'proxiedWebRTC'> {
  bytes: Uint8Array;
  type: string;
  workers: string;
}

export type ReadPart = (path: string, asset: boolean) => Promise<PartFile | null>;

// Allow dedicated workers from the build, excluding the service worker script.
// A directory covers Vite's hashed modules without listing every chunk.
export function workerPaths(build: Record<string, { type: string }>) {
  const sources = new Set<string>();
  for (const [path, { type }] of Object.entries(build)) {
    if (!type.endsWith('/javascript') || '/' + path === WORKER_PATH) continue;
    const [first, rest] = path.split('/');
    if (!first || first === '.' || first === '..') continue;
    sources.add('/' + encodeURIComponent(first) + (rest === undefined ? '' : '/'));
  }
  return [...sources].sort();
}

// A part and its boot frame share an origin. Bind grants to the host name
// so even a forged reply from that origin cannot widen the worker's policy.
export interface Policy {
  page: string;
  origins: string[];
  paths: string[];
  proxiedWebRTC?: boolean;
}
export async function workLabel(nonce: string, { page, origins, paths, proxiedWebRTC }: Policy) {
  // An open editor can load a newer worker. Keep the four-field label for unproxied works.
  const fields = [nonce, page, origins, paths];
  if (proxiedWebRTC === true) fields.push('proxiedWebRTC');
  const input = new TextEncoder().encode(JSON.stringify(fields));
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest, 0, 16), n => n.toString(16).padStart(2, '0')).join('');
}

export interface FileReply {
  policy: Policy;
  nonce: string;
  bytes: Uint8Array;
  type: string;
}

export async function verifyFile(
  origin: string,
  reply: FileReply | null,
): Promise<PartFile | null> {
  if (!reply) return null;
  const { nonce, policy, bytes, type } = reply;
  const label = await workLabel(nonce, policy);
  if (new URL(origin).hostname.split('.')[0] !== label) return null;
  const { page, origins, paths } = policy;
  const workers = ['blob:', ...paths.map(path => origin + path)].join(' ');
  return { page, origins, proxiedWebRTC: policy.proxiedWebRTC === true, workers, bytes, type };
}

const empty = (status: number) => new Response(null, { status });

async function report(req: Request, refused: (report: Refusal) => void) {
  if (
    req.method !== 'POST' ||
    req.destination !== 'report' ||
    !req.headers.get('content-type')?.startsWith('application/csp-report')
  )
    return empty(403);
  try {
    const data = JSON.parse(new TextDecoder().decode(await limitedBytes(req.body, 8192)))[
      'csp-report'
    ];
    const effective = data?.['effective-directive'];
    const directive = typeof effective === 'string' ? effective : data?.['violated-directive'];
    if (typeof data?.['blocked-uri'] === 'string' && typeof directive === 'string')
      refused({ blocked: data['blocked-uri'].slice(0, 512), directive: directive.slice(0, 128) });
    return empty(204);
  } catch {
    return empty(400);
  }
}

export async function answerPart(req: Request, read: ReadPart, refused: (report: Refusal) => void) {
  const url = new URL(req.url);
  if (forbiddenDestination(req)) return empty(403);
  if (url.pathname === REPORT_PATH) return report(req, refused);
  if (req.method !== 'GET' && req.method !== 'HEAD') return empty(405);
  const frame = (req.destination || req.headers.get('sec-fetch-dest')) === 'iframe';
  const from = URL.parse(req.referrer || req.headers.get('referer') || '')?.origin;
  const asset = url.pathname.startsWith(FILES_PATH);
  if (frame ? asset || !from || from === url.origin : from !== url.origin) return empty(403);
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(asset ? FILES_PATH.length : 1));
  } catch {
    return empty(400);
  }
  if (!asset && (!path || path.endsWith('/'))) path += 'index.html';
  const file = await read(path, asset);
  if (!file) return empty(404);
  if (frame && from !== file.page) return empty(403);
  return new Response(req.method === 'HEAD' ? null : (file.bytes as BodyInit), {
    headers: {
      ...workHeaders(file.origins, file.page, file.workers, file.proxiedWebRTC),
      'allow-csp-from': file.page,
      'content-type': file.type,
      'content-length': String(file.bytes.byteLength),
    },
  });
}
