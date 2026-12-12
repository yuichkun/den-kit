// The page publishes a build and its permissions together, uploading missing binary assets separately.
// Every page chooses its own capability and random origin for each work.
import type { Sandbox, Storage } from '../src/host/index.ts';
import { CONTROL_PATH, FILES_PATH, type Refusal } from '../sandbox/policy.ts';
const random = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), n =>
    n.toString(16).padStart(2, '0'),
  ).join('');
type Settings = Parameters<Sandbox['open']>[1];
export function browserSandbox(
  originFor: (label: string) => string,
  storage: Pick<Storage, 'readContent'>,
): Sandbox {
  const works = new Map<
    string,
    {
      label: string;
      secret: string;
      queue: Promise<unknown>;
      timer?: ReturnType<typeof setTimeout>;
      active: boolean;
      settings?: Settings;
    }
  >();
  const listeners = new Set<(report: Refusal & { work: string }) => void>();
  function state(work: string) {
    let w = works.get(work);
    if (!w) {
      w = { label: random(16), secret: random(32), queue: Promise.resolve(), active: false };
      works.set(work, w);
    }
    return w;
  }
  async function contents(table: Settings['build']) {
    const result = Object.create(null);
    for (const [path, f] of Object.entries(table)) {
      const bytes = await storage.readContent(f.hash);
      if (!bytes) continue;
      let raw = '';
      for (let i = 0; i < bytes.length; i += 32768)
        raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
      result[path] = { type: f.type, data: btoa(raw) };
    }
    return result;
  }
  function send(w: ReturnType<typeof state>, op: string, body?: BodyInit, hash?: string) {
    return fetch(CONTROL_PATH, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'content-type': hash ? 'application/octet-stream' : 'application/json',
        'x-work-label': w.label,
        'x-work-secret': w.secret,
        'x-work-operation': op,
        ...(hash ? { 'x-work-asset': hash } : {}),
      },
      body,
    });
  }
  async function publish(w: ReturnType<typeof state>, settings: Settings) {
    const files = { ...settings.files };
    const intended = new Set(Object.values(files).map(f => f.hash));
    const build = await contents(settings.build);
    const open = () => send(w, 'open', JSON.stringify({ origins: settings.origins, build, files }));
    let reply = await open();
    if (reply.status === 202) {
      const { missing } = await reply.json();
      if (!Array.isArray(missing) || missing.some(hash => !intended.has(hash)))
        throw Error('Invalid asset request.');
      for (const hash of new Set<string>(missing)) {
        const bytes = await storage.readContent(hash);
        if (!bytes) {
          for (const [path, f] of Object.entries(files)) if (f.hash === hash) delete files[path];
          continue;
        }
        const sent = await send(w, 'asset', new Blob([new Uint8Array(bytes)]), hash);
        if (!sent.ok) throw Error('Could not serve a project asset (' + sent.status + ').');
      }
      reply = await open();
    }
    if (!reply.ok) throw Error('Could not serve the project (' + reply.status + ').');
  }
  function poll(work: string, w: ReturnType<typeof state>) {
    clearTimeout(w.timer);
    if (!w.active) return;
    w.timer = setTimeout(async () => {
      try {
        const r = await send(w, 'reports');
        if (w.active && r.ok)
          for (const report of await r.json())
            for (const listener of listeners) listener({ work, ...report });
        if (w.active && r.status === 404 && w.settings) {
          const settings = w.settings;
          w.queue = w.queue
            .catch(() => {})
            .then(() => (w.active && w.settings === settings ? publish(w, settings) : undefined));
          await w.queue;
        }
      } catch {
        /* Try the connection again on the next poll. */
      } finally {
        poll(work, w);
      }
    }, 5000);
  }
  const origin = (work: string) => originFor(state(work).label);
  return {
    origin,
    fileUrl: (work, path) =>
      origin(work) + FILES_PATH + path.split('/').map(encodeURIComponent).join('/'),
    async open(work, settings) {
      const w = state(work);
      w.active = true;
      w.settings = settings;
      w.queue = w.queue.catch(() => {}).then(() => publish(w, settings));
      await w.queue;
      poll(work, w);
    },
    close(work) {
      const w = state(work);
      w.active = false;
      w.settings = undefined;
      clearTimeout(w.timer);
      w.queue = w.queue
        .catch(() => {})
        .then(() => send(w, 'close'))
        .catch(() => {});
    },
    onRefused(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
