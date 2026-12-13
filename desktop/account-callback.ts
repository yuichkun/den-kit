// A single browser sign-in. Only the request carrying this attempt's state can finish it.
import { createServer } from 'node:http';

export async function browserCallback(
  build: (redirect: string) => string,
  open: (url: string) => Promise<void>,
  state: string,
  signal: AbortSignal,
) {
  type Grant = { code: string; client: string | null };
  let resolveGrant!: (value: Grant) => void;
  let rejectGrant!: (error: Error) => void;
  const grant = new Promise<Grant>((resolve, reject) => {
    resolveGrant = resolve;
    rejectGrant = reject;
  });
  const server = createServer((req, res) => {
    const u = URL.parse(req.url ?? '/', 'http://127.0.0.1');
    const headers = {
      'cache-control': 'no-store',
      'content-type': 'text/plain',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'",
    };
    if (
      !u ||
      req.method !== 'GET' ||
      req.headers.host !== new URL(redirect).host ||
      u.pathname !== '/auth/callback' ||
      u.searchParams.get('state') !== state
    ) {
      res.writeHead(400, headers).end('This sign-in attempt could not be recognized.');
      return;
    }
    const code = u.searchParams.get('code');
    if (!code || u.searchParams.has('error')) {
      res.writeHead(200, headers).end('Sign-in ended. Return to den-kit.');
      rejectGrant(Error('Authorization was declined.'));
      return;
    }
    res.writeHead(200, headers).end('Return to den-kit to continue.');
    resolveGrant({ code, client: u.searchParams.get('client_id') });
  });
  let redirect = '';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  try {
    if (!address || typeof address === 'string') throw Error('The callback could not start.');
    redirect = 'http://127.0.0.1:' + address.port + '/auth/callback';
    const abort = () => rejectGrant(Error('Authorization ended.'));
    const cancel = AbortSignal.any([signal, AbortSignal.timeout(3 * 60 * 1000)]);
    cancel.throwIfAborted();
    cancel.addEventListener('abort', abort, { once: true });
    try {
      const [result] = await Promise.all([grant, open(build(redirect))]);
      return { ...result, redirect };
    } finally {
      cancel.removeEventListener('abort', abort);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
