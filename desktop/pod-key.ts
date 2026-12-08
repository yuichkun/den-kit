// Whether BrowserPod's start endpoint refuses the app's key. BrowserPod tells the
// page "WebSocket connection failed" both when it refuses the key and when it cannot
// be reached, because a page cannot see why a WebSocket failed. The main process
// sends the same handshake and reads the answer: 401 or 403 is a refused key.
import { randomBytes } from 'node:crypto';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** Where BrowserPod starts a pod (what the page connects to as wss://main.browserportal.io/init). */
export const POD_START_URL = 'https://main.browserportal.io/init';

/** refused: the endpoint refused the key. answered: it answered anything else. unreachable: no answer. */
export type PodKeyAnswer = 'refused' | 'answered' | 'unreachable';

export function checkPodKey(
  key: string,
  origin: string,
  { url = POD_START_URL, timeoutMs = 10_000 }: { url?: string; timeoutMs?: number } = {},
): Promise<PodKeyAnswer> {
  return new Promise(resolve => {
    const target = new URL(url);
    target.searchParams.set('apiKey', key);
    const req: ClientRequest = (target.protocol === 'http:' ? httpRequest : httpsRequest)(target, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        Origin: origin,
      },
      timeout: timeoutMs,
    });
    const done = (answer: PodKeyAnswer) => {
      req.destroy();
      resolve(answer);
    };
    // An accepted key opens a socket: it is closed at once.
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      done('answered');
    });
    req.on('response', res => {
      res.resume();
      done(res.statusCode === 401 || res.statusCode === 403 ? 'refused' : 'answered');
    });
    req.on('timeout', () => done('unreachable'));
    req.on('error', () => done('unreachable'));
    req.end();
  });
}
