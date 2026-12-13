/// <reference lib="webworker" />
// Look up the boot client for each fetch. A worker restarted by the browser
// needs no in-memory session and keeps no copy of the work.
import { BOOT_PATH, BOOT_SCRIPT, CLEAR_PATH } from './paths.ts';
import { answerPart, verifyFile, type FileReply } from './part.ts';

const scope = globalThis as unknown as ServiceWorkerGlobalScope;

async function answer(request: Request) {
  const clients = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const boots = clients.filter(client => client.url === scope.location.origin + BOOT_PATH);
  if (boots.length !== 1) return new Response(null, { status: 404 });
  const boot = boots[0];
  return answerPart(
    request,
    (path, asset) =>
      new Promise<FileReply | null>(resolve => {
        const { port1, port2 } = new MessageChannel();
        const finish = (file: FileReply | null) => {
          clearTimeout(timer);
          port1.close();
          resolve(file);
        };
        const timer = setTimeout(() => finish(null), 30_000);
        port1.onmessage = e => finish(e.data);
        boot.postMessage({ path, asset }, [port2]);
      }).then(file => verifyFile(scope.location.origin, file)),
    report => boot.postMessage({ report }),
  );
}

scope.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // Cross-origin requests follow the browser's CSP. A cleanup frame must
  // reach the fixed files even when the previous editor closed unexpectedly.
  if (url.origin !== scope.location.origin) return;
  if ([BOOT_PATH, BOOT_SCRIPT, CLEAR_PATH].includes(url.pathname)) {
    const { method, destination, referrer } = event.request;
    const boot = referrer === url.origin + BOOT_PATH;
    if (
      method === 'GET' &&
      !url.search &&
      ((url.pathname === BOOT_PATH && destination === 'iframe') ||
        (url.pathname === BOOT_SCRIPT && destination === 'script' && boot) ||
        (url.pathname === CLEAR_PATH && !destination && boot))
    )
      return;
    event.respondWith(new Response(null, { status: 403 }));
    return;
  }
  event.respondWith(answer(event.request));
});
