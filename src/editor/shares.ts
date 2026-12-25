// The account owns one link per work. A link shows only a finished upload.
// The host sends credentials. The server supplies the player and the link's page around it, which
// shows den-kit's badge unless the person hides it.
import type { Account } from '../host/index.ts';
import { isShareId } from '../host/share.ts';
import { isPlayablePath, PLAYER_FOLDER, PLAYER_PAGE } from '../work/playable.ts';
import type { PatchDocument } from '../work/schema.ts';
import type { PlayableBuild } from '../work/work-file.ts';
import { shareStep } from './share-step.ts';

type Client = Pick<Account, 'fetch'>;
interface Publication {
  doc: Pick<PatchDocument, 'id' | 'name'>;
  /** Null until the work has a live link. */
  id: string | null;
  /** Whether a new link's page shows the badge. `setBadge` changes a live one. */
  badge: boolean;
  build(): Promise<{ build: PlayableBuild; cover: Uint8Array }>;
  progress?(sent: number, total: number): void;
  signal?: AbortSignal;
}

const messages: Record<number, string> = {
  0: 'Could not confirm sharing. Check your connection and try again.',
  401: 'Sign in to share this work.',
  404: 'Could not find the share or upload. Check that you signed in with the account that shared this work and try again.',
  413: 'This work is too large to share. Reduce it to 2,000 files and 300 MiB in total, with at most 100 MiB per file.',
};

export class ShareError extends Error {
  readonly status: number;
  constructor(status: number, message = messages[status] ?? 'Sharing failed. Try again.') {
    super(message);
    this.status = status;
  }
}

async function request(account: Client, path: string, init: RequestInit) {
  const { signal, method } = init;
  try {
    return await shareStep(signal, method === 'PUT' ? 300_000 : 30_000, async current => {
      const response = await account.fetch('/v1/shares' + path, { ...init, signal: current });
      current.throwIfAborted();
      if (!response.ok) throw new ShareError(response.status);
      if (method !== 'PUT' && method !== 'DELETE') return response.json();
      if (response.status !== 204) throw new ShareError(0);
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ShareError) throw error;
    throw new ShareError(0);
  }
}

const json = (data: object) => ({
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

function readShare(share: unknown, work: string) {
  const data = share as Partial<Record<'id' | 'work_id' | 'live' | 'badge', unknown>> | null;
  if (
    !isShareId(data?.id) ||
    data.work_id !== work ||
    typeof data.live !== 'boolean' ||
    typeof data.badge !== 'boolean'
  )
    throw new ShareError(0);
  return { id: data.id, live: data.live, badge: data.badge };
}

/** The work's live link, or null. */
export async function getShare(account: Client, work: string, signal?: AbortSignal) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(work))
    throw new ShareError(
      400,
      'This work needs a new ID. Export it and import the copy to share it.',
    );
  const result = await request(account, '?work_id=' + encodeURIComponent(work), {
    method: 'GET',
    cache: 'no-store',
    signal,
  });
  if (!Array.isArray(result?.shares) || result.shares.length > 1) throw new ShareError(0);
  if (!result.shares.length) return null;
  const share = readShare(result.shares[0], work);
  return share.live ? { id: share.id, badge: share.badge } : null;
}

function uploadFiles(build: PlayableBuild, cover: Uint8Array) {
  const files = Object.entries(build).filter(
    ([path]) => path !== PLAYER_PAGE && !path.startsWith(PLAYER_FOLDER),
  );
  files.push(['cover.png', cover]);
  let total = 0;
  for (const [path, bytes] of files) {
    if (!isPlayablePath(path) || path.length > 256 || /[\p{Cc}\p{Cs}]/u.test(path))
      throw new ShareError(
        400,
        'A file name cannot be shared. Check file names and shorten long paths.',
      );
    total += bytes.byteLength;
    if (bytes.byteLength > 100 * 1024 * 1024 || total > 300 * 1024 * 1024 || files.length > 2000)
      throw new ShareError(413);
  }
  return { files, bytes: total };
}

export async function publishShare(
  account: Client,
  { doc, id, badge, build, progress, signal }: Publication,
) {
  const { id: work, name: title } = doc;
  if (!title || title.length > 200 || /\p{Cc}/u.test(title))
    throw new ShareError(400, 'Give your work a name of 1 to 200 characters on one line.');
  const post = (path: string, data?: Record<string, string>) =>
    request(account, path, { method: 'POST', signal, ...(data && json(data)) });
  if (id === null) {
    const made = readShare((await post('', { work_id: work }))?.share, work);
    id = made.id;
    // Before the link is live, so that nobody sees a badge the person hid.
    if (made.badge !== badge) await setBadge(account, id, badge, signal);
  }
  if (!isShareId(id)) throw new ShareError(0);
  signal?.throwIfAborted();
  const snapshot = await build();
  signal?.throwIfAborted();
  const { files, bytes: size } = uploadFiles(snapshot.build, snapshot.cover);
  const uploads = `/${id}/uploads`;
  const upload = (await post(uploads))?.upload_id;
  if (
    typeof upload !== 'string' ||
    upload.includes('/') ||
    !isPlayablePath(upload) ||
    /\p{Cs}/u.test(upload)
  )
    throw new ShareError(0);
  const base = uploads + '/' + encodeURIComponent(upload);
  let sent = 0;
  progress?.(sent, files.length);
  // Send one file at a time to bound the extra memory for copies across the host boundary.
  for (const [path, bytes] of files) {
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    await request(account, base + '/files/' + encoded, {
      method: 'PUT',
      body: new Uint8Array(bytes),
      signal,
    });
    sent++;
    progress?.(sent, files.length);
  }
  const result = await post(base + '/done', { title });
  const share = readShare(result?.share, work);
  if (!share.live || id !== share.id) throw new ShareError(0);
  return { id, badge: share.badge, files: files.length, bytes: size };
}

/** Shows or hides the badge on a link's page, which needs no new upload. */
export async function setBadge(account: Client, id: string, badge: boolean, signal?: AbortSignal) {
  if (!isShareId(id)) throw new ShareError(0);
  const result = await request(account, '/' + id, { method: 'PATCH', signal, ...json({ badge }) });
  if (result?.share?.badge !== badge) throw new ShareError(0);
}

export async function stopShare(account: Client, id: string, signal?: AbortSignal) {
  if (!isShareId(id)) throw new ShareError(0);
  await request(account, '/' + id, { method: 'DELETE', signal });
}
