// The editor owns the file tables and the permissions. A fresh channel to a
// hidden frame connects each work's service worker to just that work.
import type { Allowed, Sandbox, Storage } from '../src/host/index.ts';
import { BOOT_PATH, isWorkLabel } from './paths.ts';
import { FILES_PATH, type Refusal } from './policy.ts';
import { workLabel, workerPaths, type FileReply, type Policy } from './part.ts';

type Settings = Parameters<Sandbox['open']>[1];
type ReadStorage = Pick<Storage, 'readContent'>;
type Listener = Parameters<Sandbox['onRefused']>[0];

const PREFIX = 'den-kit:work-origin:';

function connect(origin: string, cleanup: boolean, receive?: (event: MessageEvent) => void) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.referrerPolicy = 'origin';
  const { port1, port2 } = new MessageChannel();
  const remove = () => {
    port1.close();
    frame.remove();
  };
  function waitFor(message: string) {
    return new Promise<void>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        remove();
        reject(Error('Could not start or clear the code part service worker.'));
      };
      const timer = setTimeout(fail, 15_000);
      port1.onmessage = event => {
        if (event.data === 'failed') return fail();
        if (event.data === message) {
          clearTimeout(timer);
          port1.onmessage = receive ?? null;
          resolve();
        }
      };
    });
  }
  const ready = waitFor(cleanup ? 'cleared' : 'ready');
  frame.addEventListener(
    'load',
    () => {
      frame.contentWindow?.postMessage(cleanup ? 'clear' : 'start', origin, [port2]);
    },
    { once: true },
  );
  frame.src = origin + BOOT_PATH;
  document.body.append(frame);
  return {
    ready,
    async close() {
      try {
        await ready;
        if (!cleanup) {
          const done = waitFor('cleared');
          port1.postMessage('clear');
          await done;
        }
      } finally {
        remove();
      }
    },
  };
}

// Record the label before the worker can start. A second tab must never
// remove a live work's registration, even when the editor is still loading.
function recover(originFor: (label: string) => string) {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(PREFIX)) continue;
    const label = key.slice(PREFIX.length);
    if (!isWorkLabel(label)) continue;
    void navigator.locks
      .request(key, { ifAvailable: true }, async lock => {
        if (!lock || !localStorage.getItem(key)) return;
        await connect(originFor(label), true).close();
        localStorage.removeItem(key);
      })
      .catch(() => {});
  }
}

async function hold(label: string) {
  const key = PREFIX + label;
  return new Promise<() => void>((resolve, reject) => {
    void navigator.locks
      .request(key, () => {
        localStorage.setItem(key, '1');
        return new Promise<void>(release => resolve(release));
      })
      .catch(reject);
  });
}

export function workSandbox(
  originFor: (label: string) => string,
  storage: ReadStorage,
  /** A host supplying this callback enforces the work's WebRTC grants through its proxy. */
  permissions?: (origin: string, allowed: Allowed | null) => Promise<void>,
): Sandbox & { dispose(): Promise<void> } {
  const works = new Map<string, ReturnType<typeof openWork>>();
  const listeners = new Set<Listener>();
  const closing = new Set<Promise<void>>();
  recover(originFor);

  let disposed = false;
  function openWork(work: string, initial: Settings, policy: Policy) {
    const nonce = crypto.randomUUID();
    let origin = '';
    let settings = initial;
    let closed = false;
    const boot = workLabel(nonce, policy).then(async label => {
      origin = originFor(label);
      const release = await hold(label);
      try {
        const channel = connect(origin, false, ({ data, ports }) => {
          if (closed) return;
          if (data?.report) {
            const { blocked, directive } = data.report as Refusal;
            if (typeof blocked === 'string' && typeof directive === 'string')
              for (const listener of listeners) listener({ work, blocked, directive });
          } else if (ports[0]) {
            void sendFile(ports[0], data.path, data.asset).catch(() => ports[0].postMessage(null));
          }
        });
        await channel.ready;
        return { channel, release, label };
      } catch (error) {
        release();
        throw error;
      }
    });

    async function sendFile(port: MessagePort, path: string, asset: boolean) {
      function entry() {
        const files = asset ? settings.files : settings.build;
        return typeof path === 'string' && Object.hasOwn(files, path) ? files[path] : null;
      }
      const file = entry();
      const bytes = file && (await storage.readContent(file.hash));
      if (closed || !bytes || !file || entry()?.hash !== file.hash) return port.postMessage(null);
      // Browser storage can return a view of the editor's only copy.
      const reply: FileReply = { policy, nonce, type: file.type, bytes: new Uint8Array(bytes) };
      port.postMessage(reply, [reply.bytes.buffer]);
    }

    return {
      get origin() {
        return origin;
      },
      key: JSON.stringify(policy),
      async publish(next: Settings) {
        settings = next;
        await boot;
        if (!closed && next === settings)
          await permissions?.(origin, { origins: next.origins, devices: next.devices });
      },
      async close() {
        closed = true;
        const { channel, release, label } = await boot;
        try {
          await Promise.all([permissions?.(origin, null), channel.close()]);
          localStorage.removeItem(PREFIX + label);
        } finally {
          release();
        }
      },
    };
  }
  function close(work: string) {
    const state = works.get(work);
    if (!state) return;
    works.delete(work);
    // A failed cleanup stays in the journal for the next editor.
    const task = state
      .close()
      .catch(() => {})
      .finally(() => closing.delete(task));
    closing.add(task);
  }
  function origin(work: string) {
    const state = works.get(work);
    if (!state) throw Error('The work is closed.');
    return state.origin;
  }
  return {
    async open(work, settings) {
      if (disposed) throw Error('The editor is closing.');
      if (!Object.keys(settings.build).length) return close(work);
      const policy = {
        page: location.origin,
        origins: [...settings.origins],
        paths: workerPaths(settings.build),
        proxiedWebRTC: permissions !== undefined,
      };
      if (works.get(work)?.key !== JSON.stringify(policy)) close(work);
      const state = works.get(work) ?? openWork(work, settings, policy);
      works.set(work, state);
      try {
        await state.publish(settings);
      } catch (error) {
        if (works.get(work) === state) close(work);
        throw error;
      }
    },
    close,
    origin,
    fileUrl: (work, path) =>
      origin(work) + FILES_PATH + path.split('/').map(encodeURIComponent).join('/'),
    onRefused(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async dispose() {
      disposed = true;
      const origins = new Set(Array.from(works.values(), state => state.origin));
      for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[csp]')) {
        if (origins.has(URL.parse(frame.src)?.origin ?? '')) frame.remove();
      }
      for (const work of works.keys()) close(work);
      await Promise.all(closing);
    },
  };
}
