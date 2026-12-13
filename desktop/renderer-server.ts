// The local server serves fixed files to work origins. The editor comes from 127.0.0.1 on the app's
// port, cross-origin isolated (COOP, COEP), with frames only from the works'
// sandbox origins, and the compile and canvas workers' scripts with their own policies.
import { nodeSandbox, workFiles } from '../sandbox/node.ts';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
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

/** Normal profiles keep a fixed origin; isolated checks can coexist with an open user app. */
export function appPort(env: NodeJS.ProcessEnv = process.env): number {
  const requested = Number(env.KIT_DESKTOP_CHECK_PORT);
  return env.KIT_DESKTOP_USER_DATA &&
    Number.isInteger(requested) &&
    requested >= 1024 &&
    requested <= 65535
    ? requested
    : 5247;
}
export const APP_PORT = appPort();
export const APP_ORIGIN = `http://127.0.0.1:${APP_PORT}`;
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

export function rendererServer(root: string, origin = APP_ORIGIN) {
  const { host, port } = new URL(origin);
  const base = resolve(root);
  const files = workFiles(resolve(root, '../work-origin'));
  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.host?.endsWith('.localhost:' + port)) {
      nodeSandbox(files, req, res);
      return;
    }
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
      const file = resolve(base, `.${name === '/' ? '/desktop.html' : name}`);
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
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
        // Frames come only from the works' sandbox origins. The
        // workers that run code in a work have their own policies.
        'content-security-policy': isCompileWorkerScript(name)
          ? compileWorkerPolicy(origin, WORKER_SCRIPTS.build)
          : isCanvasWorkerScript(name)
            ? canvasWorkerPolicy(origin, CANVAS_WORKER_SCRIPTS.build)
            : `frame-src http://*.localhost:${port}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-cache',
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
