// Only the embedding editor can provide the port. Each request carries its
// own reply port from the service worker straight through to that editor.
import { CLEAR_PATH, WORKER_PATH } from './paths.ts';

const workers = navigator.serviceWorker;
const page = URL.parse(document.referrer)?.origin;

async function clear() {
  const registrations = await workers.getRegistrations();
  await Promise.all(registrations.map(registration => registration.unregister()));
  localStorage.clear();
  sessionStorage.clear();
  const response = await fetch(CLEAR_PATH, { redirect: 'error', keepalive: true });
  if (!response.ok) throw Error('Could not clear the work origin.');
}

async function start(port: MessagePort, cleanup: boolean) {
  if (cleanup) {
    await clear();
    port.postMessage('cleared');
    return;
  }
  const registration = await workers.register(WORKER_PATH, { updateViaCache: 'none' });
  const active = (await workers.ready).active!;
  workers.addEventListener('message', event => {
    if (event.isTrusted && event.source === active) port.postMessage(event.data, [...event.ports]);
  });
  port.onmessage = async event => {
    if (event.data !== 'clear') return;
    removeEventListener('pagehide', leaving);
    try {
      await clear();
      port.postMessage('cleared');
    } catch {
      port.postMessage('failed');
    }
  };
  function leaving(event: PageTransitionEvent) {
    if (!event.persisted) {
      void registration.unregister();
      void fetch(CLEAR_PATH, { redirect: 'error', keepalive: true }).catch(() => {});
    }
  }
  addEventListener('pagehide', leaving);
  port.postMessage('ready');
}

function connect(event: MessageEvent) {
  if (!event.isTrusted || event.source !== parent || event.origin !== page || !event.ports[0])
    return;
  removeEventListener('message', connect);
  const port = event.ports[0];
  void start(port, event.data === 'clear').catch(() => port.postMessage('failed'));
}
addEventListener('message', connect);
