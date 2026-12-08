// The main process asks BrowserPod's start endpoint about the app's key with the
// handshake the page sends: 401 or 403 is a refused key; an opened socket or any other
// answer is not; no answer is unreachable. The key and the page's origin are sent.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { checkPodKey } from '../../../desktop/pod-key.ts';

const servers: Array<{ close(): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** A start endpoint that answers with `status`, or opens the socket for 101 (or never answers for 0). */
async function endpoint(status: number) {
  const seen: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    seen.push(req);
    if (status) res.writeHead(status).end('Failed to boot');
  });
  server.on('upgrade', (req, socket) => {
    seen.push(req);
    if (status === 101)
      socket.end(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
      );
    else if (status) socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  servers.push({ close: () => server.close() });
  servers.push({ close: () => server.closeAllConnections() });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/init`, seen };
}

describe("BrowserPod's answer about the app's key", () => {
  it('is refused for 401 and 403, sent with the key and the origin as a WebSocket handshake', async () => {
    for (const status of [401, 403]) {
      const { url, seen } = await endpoint(status);
      expect(await checkPodKey('the-key', 'http://127.0.0.1:5247', { url }), String(status)).toBe(
        'refused',
      );
      expect(seen[0]!.url).toBe('/init?apiKey=the-key');
      expect(seen[0]!.headers.origin).toBe('http://127.0.0.1:5247');
      expect(seen[0]!.headers.upgrade).toBe('websocket');
    }
  });

  it('is answered when the socket opens or the endpoint says anything else', async () => {
    for (const status of [101, 400, 404, 500]) {
      const { url } = await endpoint(status);
      expect(await checkPodKey('k', 'http://127.0.0.1:5247', { url }), String(status)).toBe(
        'answered',
      );
    }
  });

  it('is unreachable when nothing answers in time or nothing listens', async () => {
    const { url } = await endpoint(0);
    expect(await checkPodKey('k', 'o', { url, timeoutMs: 100 })).toBe('unreachable');
    const closed = await endpoint(401);
    servers.splice(0).forEach(s => s.close());
    expect(await checkPodKey('k', 'o', { url: closed.url })).toBe('unreachable');
  });
});
