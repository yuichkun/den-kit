// The local servers of the browser editor. The development page and the work origins share a
// loopback listener: a work hostname always dispatches to the sandbox, including when its label is
// unknown. The preview of a web build answers through answerPage, as a deployment's server does.
// Both give the page their own origin for share links, the account service named by
// KIT_ACCOUNT_ORIGIN and the page that offers the desktop app named by KIT_APP_PAGE, if any, and
// what KIT_DATA_RECEIVER, KIT_DATA_CONTACT, KIT_DATA_POLICY, KIT_CRASH_REPORTS and
// KIT_CRASH_ENVIRONMENT say about the data den-kit may send.
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { Plugin } from 'vite-plus';
import { buildWorkFiles } from '../scripts/work-files.ts';
import { nodeFetch, nodeSandbox } from '../sandbox/node.ts';
import { answerPage, type PageFiles } from './answer.ts';
import { deploymentMeta } from './deployment.ts';
import { dataSettings } from '../consent/settings.ts';

const developmentPage = (port: number) => `http://127.0.0.1:${port}`;
/** The development server's work origins: a loopback name for each work, on the server's port. */
const developmentWork = (port: number) => `http://*.localhost:${port}`;
const account = () => process.env.KIT_ACCOUNT_ORIGIN || null;
const app = () => process.env.KIT_APP_PAGE || null;
const data = () =>
  dataSettings({
    receiver: process.env.KIT_DATA_RECEIVER,
    contact: process.env.KIT_DATA_CONTACT,
    policy: process.env.KIT_DATA_POLICY,
    crashReports: process.env.KIT_CRASH_REPORTS,
    crashEnvironment: process.env.KIT_CRASH_ENVIRONMENT,
  });
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

function builtFiles(directory: string): PageFiles {
  return {
    async file(path) {
      try {
        const type = TYPES[extname(path)] ?? 'application/octet-stream';
        return new Response(await readFile(join(directory, path)), {
          headers: { 'content-type': type },
        });
      } catch {
        return null;
      }
    },
  };
}

export function browserServing(): Plugin {
  let web = false;
  let index = '';
  let built = '';
  return {
    name: 'den-kit-browser-host',
    configResolved(config) {
      web = config.mode === 'web';
      index = resolve(config.root, 'index.html');
      built = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml(html, ctx) {
      const address = ctx.server?.httpServer?.address();
      if (!address || typeof address === 'string' || resolve(ctx.filename) !== index) return;
      const meta = deploymentMeta({
        work: developmentWork(address.port),
        account: account(),
        share: developmentPage(address.port),
        app: app(),
        data: data(),
      });
      return html.replace('</head>', meta + '</head>');
    },
    async configureServer(server) {
      const assets = await buildWorkFiles();
      const files = {
        async file(path: string) {
          return Object.hasOwn(assets, path) ? new Response(assets[path]) : null;
        },
      };
      server.httpServer?.prependListener('upgrade', (req, socket) => {
        if (req.headers.host !== '127.0.0.1:' + req.socket.localPort) socket.destroy();
      });
      server.middlewares.use((req, res, next) => {
        const port = req.socket.localPort!;
        const origin = developmentPage(port);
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
        if (host?.endsWith('.localhost:' + port)) {
          nodeSandbox(files, req, res);
        } else if (host !== '127.0.0.1:' + port) {
          res.writeHead(403).end();
        } else {
          if (
            path === '/' ||
            path === '/index.html' ||
            req.headers['sec-fetch-dest'] === 'document'
          )
            res.setHeader('content-security-policy', 'frame-src ' + developmentWork(port));
          next();
        }
      });
    },
    configurePreviewServer(server) {
      if (!web) return;
      const files = builtFiles(built);
      server.middlewares.use((req, res) => {
        const page = 'http://' + req.headers.host;
        const origins = {
          page,
          work: null,
          account: account(),
          share: page,
          app: app(),
          data: data(),
        };
        nodeFetch(request => answerPage(request, origins, files), req, res);
      });
    },
  };
}
