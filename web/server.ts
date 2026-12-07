// The web host's files (web/page.ts, as `vp run build` makes them in dist/) on a
// server: what any place that serves them must do. It answers only for its own
// public origin, serves web.html at /, and sends the scripts of the workers that run
// code in a work with their policies: the compile worker's
// (src/sound/compile/worker-policy.ts), without which den-kit compiles no codebox, and
// the canvas worker's (src/screen/canvas-policy.ts), which keeps a canvas's drawing
// code from the network. `vp run web:serve` runs it; KIT_WEB_ORIGIN is the address
// people open (default http://127.0.0.1:5190), and it listens on that port, or on
// KIT_WEB_PORT behind a proxy that ends TLS.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compileWorkerPolicy,
  isCompileWorkerScript,
  WORKER_SCRIPTS,
} from '../src/sound/compile/worker-policy.ts';
import {
  canvasWorkerPolicy,
  CANVAS_WORKER_SCRIPTS,
  isCanvasWorkerScript,
} from '../src/screen/canvas-policy.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

/** Serves the build in `root` to people who open `origin` (https://kit.example). */
export function webServer(root: string, origin: string) {
  const base = resolve(root);
  const host = new URL(origin).host;
  return (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      if (req.headers.host !== host || !['GET', 'HEAD'].includes(req.method ?? '')) {
        res.writeHead(403).end();
        return;
      }
      let name: string;
      try {
        name = decodeURIComponent(new URL(req.url ?? '/', origin).pathname);
      } catch {
        res.writeHead(400).end();
        return;
      }
      const file = resolve(base, `.${name === '/' ? '/web.html' : name}`);
      if (!file.startsWith(base + sep)) {
        res.writeHead(403).end();
        return;
      }
      let size: number;
      try {
        const s = await stat(file);
        if (!s.isFile()) throw new Error('not a file');
        size = s.size;
      } catch {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-length': size,
        ...(isCompileWorkerScript(name)
          ? { 'content-security-policy': compileWorkerPolicy(origin, WORKER_SCRIPTS.build) }
          : isCanvasWorkerScript(name)
            ? { 'content-security-policy': canvasWorkerPolicy(origin, CANVAS_WORKER_SCRIPTS.build) }
            : {}),
        'x-content-type-options': 'nosniff',
        // A build names its files in assets/ after their contents; the pages name the files.
        'cache-control': name.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const origin = new URL(process.env.KIT_WEB_ORIGIN ?? 'http://127.0.0.1:5190').origin;
  const port = Number(
    process.env.KIT_WEB_PORT ?? (new URL(origin).port || (origin.startsWith('https:') ? 443 : 80)),
  );
  const dist = join(fileURLToPath(new URL('..', import.meta.url)), 'dist');
  createServer(webServer(dist, origin)).listen(port, process.env.KIT_WEB_BIND ?? '127.0.0.1', () =>
    console.log(`den-kit → ${origin}/ (listening on port ${port})`),
  );
}
