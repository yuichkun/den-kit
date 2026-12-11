// The development page and the work origins share a loopback listener. A work
// hostname always dispatches to the sandbox, including when its label is unknown.
import type { Plugin } from 'vite-plus';
import { sandboxService } from '../sandbox/service.ts';
import { nodeAssets } from '../sandbox/node-assets.ts';
import { nodeSandbox } from '../sandbox/node.ts';
import { CONTROL_PATH } from '../sandbox/policy.ts';
import {
  compileWorkerPolicy,
  isCompileWorkerScript,
  WORKER_SCRIPTS,
} from '../src/sound/compile/worker-policy.ts';
import {
  canvasWorkerPolicy,
  isCanvasWorkerScript,
  CANVAS_WORKER_SCRIPTS,
} from '../src/screen/canvas-policy.ts';
export function browserServing(): Plugin {
  let web = false;
  return {
    name: 'den-kit-browser-host',
    configResolved(config) {
      web = config.mode === 'web';
    },
    configureServer(server) {
      let handler: ReturnType<typeof sandboxService> | undefined;
      const assets = nodeAssets();
      server.httpServer?.once('close', () => {
        void Promise.resolve(handler?.dispose())
          .finally(() => assets.close())
          .catch(() => console.warn('Could not finish project asset cleanup.'));
      });
      server.httpServer?.prependListener('upgrade', (req, socket) => {
        if (req.headers.host !== '127.0.0.1:' + req.socket.localPort) socket.destroy();
      });
      server.middlewares.use((req, res, next) => {
        const port = req.socket.localPort!;
        const origin = 'http://127.0.0.1:' + port;
        const host = req.headers.host;
        const url = URL.parse(req.url ?? '/', origin);
        if (!url) {
          res.writeHead(400).end();
          return;
        }
        const path = url.pathname;
        if (host === 'localhost:' + port) {
          res.writeHead(307, { location: origin + path + url.search }).end();
          return;
        }
        if (host?.endsWith('.localhost:' + port) || path === CONTROL_PATH) {
          handler ??= sandboxService(
            {
              pageOrigin: origin,
              workOrigin: label => 'http://' + label + '.localhost:' + port,
            },
            assets,
          );
          nodeSandbox(handler, req, res);
        } else if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
          res.writeHead(403).end();
        } else {
          if (path === '/' || path === '/index.html')
            res.setHeader('content-security-policy', 'frame-src http://*.localhost:' + port);
          next();
        }
      });
    },
    generateBundle(_options, bundle) {
      if (!web) return;
      const origin = 'https://den-kit.app';
      const headers = [
        '/*',
        '  Cross-Origin-Opener-Policy: same-origin',
        '  Cross-Origin-Embedder-Policy: require-corp',
        '  X-Content-Type-Options: nosniff',
        '/',
        '  Content-Security-Policy: frame-src https://*.den-kit.com',
        '/index.html',
        '  Content-Security-Policy: frame-src https://*.den-kit.com',
      ];
      for (const name of Object.keys(bundle)) {
        const path = '/' + name;
        const csp = isCompileWorkerScript(path)
          ? compileWorkerPolicy(origin, WORKER_SCRIPTS.build)
          : isCanvasWorkerScript(path)
            ? canvasWorkerPolicy(origin, CANVAS_WORKER_SCRIPTS.build)
            : null;
        if (csp) headers.push(path, '  Content-Security-Policy: ' + csp);
      }
      this.emitFile({ type: 'asset', fileName: '_headers', source: headers.join('\n') + '\n' });
    },
  };
}
