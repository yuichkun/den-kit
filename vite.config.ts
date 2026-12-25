import { browserServing } from './web/vite-host.ts';
import { defineConfig, lazyPlugins } from 'vite-plus';
import type { Plugin } from 'vite-plus';
import vue from '@vitejs/plugin-vue';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from 'vite-plus/test/browser-playwright';
import { THEMES as EDITOR_THEMES } from './src/editor/theme.ts';
import { THEMES } from './src/work/schema.ts';
import {
  compileWorkerPolicy,
  isCompileWorkerScript,
  WORKER_SCRIPTS,
} from './src/sound/compile/worker-policy.ts';
import {
  canvasWorkerPolicy,
  CANVAS_WORKER_SCRIPTS,
  isCanvasWorkerScript,
} from './src/screen/canvas-policy.ts';
import { buildCommit } from './scripts/build-commit.ts';
import { dataList } from './scripts/data-list.ts';
import { viteDebugIds } from './scripts/debug-ids.ts';
import { bundledPackages } from './scripts/licenses.ts';
import { build } from 'esbuild';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const kit = dirname(fileURLToPath(import.meta.url));
const den = dirname(dirname(fileURLToPath(import.meta.resolve('@denaudio/den'))));
const bridgePort = Number(process.env.KIT_BRIDGE_PORT ?? 5181);

/** Every public den entry, read from the root package exports (same source of truth as the playground). */
export function denModules(): string[] {
  const exports = JSON.parse(readFileSync(join(den, 'package.json'), 'utf8')).exports as Record<
    string,
    unknown
  >;
  return Object.keys(exports).map(key =>
    key === '.' ? '@denaudio/den' : `@denaudio/den/${key.slice(2)}`,
  );
}

let runtime: Promise<string> | undefined;
function workletRuntime() {
  runtime ??= build({
    stdin: {
      contents:
        "import { makeWorkletNamespaceFromMeta } from '@unworklet/core/worklet'; globalThis.__uwkMakeNs = makeWorkletNamespaceFromMeta;",
      resolveDir: kit,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: true,
  }).then(result => result.outputFiles[0]!.text);
  return runtime;
}

/** Type declarations for codebox checking: @unworklet/core plus the ES libs (no DOM: codebox runs in the worklet). */
function typeFiles() {
  const files: Record<string, string> = {};
  const core = realpathSync(join(kit, 'node_modules/@unworklet/core'));
  const pkg = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8'));
  files['/project/node_modules/@unworklet/core/package.json'] = readFileSync(
    join(core, 'package.json'),
    'utf8',
  );
  for (const entry of readdirSync(join(core, 'dist')))
    if (entry.endsWith('.d.mts'))
      files[`/project/node_modules/@unworklet/core/dist/${entry}`] = readFileSync(
        join(core, 'dist', entry),
        'utf8',
      );
  const lib = join(kit, 'node_modules/typescript/lib');
  for (const entry of readdirSync(lib))
    if (/^lib\.(es\d{4}|es5|decorators)[\w.]*\.d\.ts$/.test(entry))
      files[`/project/node_modules/typescript/lib/${entry}`] = readFileSync(
        join(lib, entry),
        'utf8',
      );
  return { files, packages: { '@unworklet/core': { version: pkg.version as string } } };
}

/**
 * The player den-kit puts in a work's playable build: its own build (vite.player.config.ts, made by vp run build),
 * served at /player/ by the dev server too, so a playable build can be made there.
 */
function builtPlayer(): Plugin {
  const folder = join(kit, 'dist/player');
  const TYPES: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.wasm': 'application/wasm',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
  };
  return {
    name: 'den-kit-built-player',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/player/', (req, res, next) => {
        const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
        const file = join(folder, path);
        if (!file.startsWith(`${folder}/`) || !existsSync(file) || !statSync(file).isFile()) {
          next();
          return;
        }
        res.setHeader(
          'content-type',
          TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream',
        );
        res.end(readFileSync(file));
      });
    },
  };
}

/**
 * The scripts of the workers that run code in a work, each with its Content Security Policy:
 * the compile worker (src/sound/compile/worker-policy.ts) and the canvas worker
 * (src/screen/canvas-policy.ts).
 */
function workerPolicies(): Plugin {
  const policy =
    (mode: 'build' | 'development') =>
    (req: IncomingMessage, res: ServerResponse, next: () => void) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const scheme = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
      const origin = `${scheme}://${req.headers.host}`;
      if (isCompileWorkerScript(path))
        res.setHeader('content-security-policy', compileWorkerPolicy(origin, WORKER_SCRIPTS[mode]));
      else if (isCanvasWorkerScript(path))
        res.setHeader(
          'content-security-policy',
          canvasWorkerPolicy(origin, CANVAS_WORKER_SCRIPTS[mode]),
        );
      next();
    };
  return {
    name: 'den-kit-worker-policies',
    configureServer(server) {
      server.middlewares.use(policy('development'));
    },
    configurePreviewServer(server) {
      server.middlewares.use(policy('build'));
    },
  };
}

function kitVirtual(): Plugin {
  let serving = false;
  return {
    name: 'den-kit-virtual',
    enforce: 'pre',
    configResolved(config) {
      serving = config.command === 'serve';
    },
    // Stamp the browser editor at build time and on each development page load.
    transformIndexHtml(_, ctx) {
      if (resolve(ctx.filename) !== join(kit, 'index.html')) return;
      const { version } = JSON.parse(readFileSync(join(kit, 'package.json'), 'utf8'));
      return [
        {
          tag: 'meta',
          attrs: {
            name: 'den-kit-version',
            content: version,
            'data-commit': buildCommit(kit) ?? '',
          },
        },
        { tag: 'meta', attrs: { name: 'den-kit-data-list', content: dataList(kit) } },
      ];
    },
    resolveId(id) {
      if (id.startsWith('virtual:kit-')) return `\0${id}`;
    },
    async load(id) {
      // The development worker's policy allows screen modules. Bundle Acorn into its diagnostic
      // module here too, so the worker can load it without access to node_modules.
      if (serving && id === join(kit, 'src/screen/canvas-syntax.ts')) {
        const result = await build({
          entryPoints: [id],
          bundle: true,
          write: false,
          format: 'esm',
        });
        return result.outputFiles[0]!.text;
      }
      if (id === '\0virtual:kit-modules') {
        const modules = ['@unworklet/core', ...denModules()];
        return (
          modules.map((name, i) => `import * as m${i} from ${JSON.stringify(name)};`).join('\n') +
          `\nexport default {${modules.map((name, i) => `${JSON.stringify(name)}:m${i}`).join(',')}};`
        );
      }
      if (id === '\0virtual:kit-runtime')
        return `export default ${JSON.stringify(await workletRuntime())};`;
      if (id === '\0virtual:kit-types') return `export default ${JSON.stringify(typeFiles())};`;
      // Whether scripts/dev.ts (or the e2e harness) started the bridge, and its port. Not its token: any script on
      // this origin can import this module, so the page reads the token with fetch() (bridge/server.ts, TOKEN_PATH).
      if (id === '\0virtual:kit-bridge')
        return `export default ${JSON.stringify({ bridge: serving && !!process.env.KIT_BRIDGE_TOKEN, port: bridgePort })};`;
      if (id === '\0virtual:kit-workspace') {
        if (serving && process.env.KIT_FAKE_POD_URL)
          return `import {connectFakePod} from '/test/fakes/pod/client.ts'; export default {kind:'fake',create:work=>connectFakePod(${JSON.stringify(process.env.KIT_FAKE_POD_URL)},work)};`;
        if (serving && process.env.KIT_POD_OFF === '1')
          return "export default {absent:{reason:'Code tools are off.',fix:'Open den-kit with code tools enabled.'}};";
        return "export {framedWorkspace as default} from '/web/framed-workspace.ts';";
      }
      // The audio the development host's sound runs inside (src/host, HostAudio): the default export of the module
      // KIT_HOST_AUDIO names, bundled with what it imports so that it can live anywhere on the developer's computer.
      // Only from the dev server, which bundles it once: a build never carries it.
      if (id === '\0virtual:kit-host-audio') {
        const file = serving && process.env.KIT_HOST_AUDIO;
        if (!file) return 'export default null;';
        const result = await build({
          entryPoints: [resolve(kit, file)],
          bundle: true,
          write: false,
          platform: 'browser',
          format: 'esm',
          target: 'es2022',
        });
        return result.outputFiles[0]!.text;
      }
    },
  };
}

/**
 * The packages this build bundles, for the desktop app's license notices (scripts/licenses.ts), with
 * the two whose files kitVirtual puts in as text: TypeScript's lib files, and @unworklet/core's types
 * and worklet runtime.
 */
const packages = bundledPackages(kit, ['typescript', '@unworklet/core']);

const alias = [
  // See src/sound/compile/wavefile-default.ts (needed by @unworklet/offline in the render worker).
  { find: /^wavefile$/, replacement: join(kit, 'src/sound/compile/wavefile-default.ts') },
];

const ISOLATION = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig(({ mode, command }) => ({
  root: kit,
  plugins: lazyPlugins(() => [
    kitVirtual(),
    browserServing(),
    builtPlayer(),
    workerPolicies(),
    vue({ template: { compilerOptions: { isCustomElement: tag => tag.startsWith('dk-') } } }),
    packages.plugin(),
    // Last, as Sentry's plugins ask. A build only: the dev server and the tests make no bundles.
    ...(command === 'build' ? viteDebugIds() : []),
  ]),
  resolve: { alias, dedupe: ['@unworklet/core'] },
  worker: { format: 'es', plugins: () => [kitVirtual(), packages.worker()] },
  server: {
    port: Number(process.env.KIT_PORT ?? 5180),
    strictPort: true,
    host: '127.0.0.1',
    // Cross-origin isolation: the pod (BrowserPod) needs SharedArrayBuffer.
    headers: ISOLATION,
    cors: false,
    fs: {
      allow: [kit],
      // Setting deny replaces Vite's defaults. Keep those protections and exclude
      // local logs and runtime homes in the checkout.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key,p12,pfx,cer,der}',
        '.npmrc',
        '.yarnrc.yml',
        '**/.git/**',
        '**/.logs/**',
        '**/.desktop-build/**',
        '**/release/**',
        '**/.claude/**',
        '**/.den-kit/**',
        '**/.*-home/**',
      ],
    },
    // Local tool data can contain project configs that would trigger an editor reload.
    watch: { ignored: ['**/.*-home/**'] },
    proxy: {
      '/__kit/ws': { target: `ws://127.0.0.1:${bridgePort}`, ws: true },
      '/__kit/token': { target: `http://127.0.0.1:${bridgePort}` },
    },
  },
  // Pre-bundle up front so the first visit does not trigger a reload.
  // BrowserPod is loaded only when a work first needs the pod: listed here so Vite prepares it at start
  // (found later, Vite would prepare it then and reload the page in the middle of the AI's first command).
  optimizeDeps: {
    include: [
      'vue',
      'acorn',
      '@vue-flow/core',
      '@vue-flow/background',
      '@unworklet/core',
      '@unworklet/core/worklet',
      '@unworklet/offline',
      'binaryen',
      'typescript',
      '@leaningtech/browserpod',
      ...denModules(),
    ],
    rolldownOptions: { transform: { target: 'es2022' } },
  },
  preview: { headers: ISOLATION },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 20000,
    reportCompressedSize: false,
    // Written beside the bundles for crash reports, without a comment that points to them (scripts/debug-ids.ts).
    sourcemap: 'hidden',
    // The browser and desktop builds have separate entry points.
    outDir: mode === 'web' ? 'dist-web' : 'dist',
    rolldownOptions: {
      input: mode === 'web' ? join(kit, 'index.html') : { desktop: join(kit, 'desktop.html') },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['test/unit/**/*.test.ts'], environment: 'node' },
      },
      // Every story of Storybook (.storybook) as a test, in Chromium: a control's once in each base
      // theme, and those of den-kit's own screens (tagged editor) once in each of its themes. When
      // Storybook runs them (its test panel and tools run one project), all of them run once, in
      // the first base theme and den-kit's default theme.
      ...(process.env.VITEST_STORYBOOK === 'true'
        ? [{ name: 'stories', initialGlobals: { theme: THEMES[0] } }]
        : [
            ...THEMES.map(theme => ({
              name: `stories-${theme}`,
              initialGlobals: { theme },
              tags: { exclude: ['editor'] },
            })),
            ...EDITOR_THEMES.map(({ id }) => ({
              name: `stories-${id}`,
              initialGlobals: { editorTheme: id },
              tags: { include: ['editor'] },
            })),
          ]
      ).map(({ name, ...run }) => ({
        optimizeDeps: { include: ['acorn'] },
        plugins: [storybookTest({ configDir: join(kit, '.storybook'), ...run })],
        // Another run (Storybook's) may hold the test port: take the next free one. `server`
        // above keeps only the editor to its own port.
        server: { strictPort: false },
        test: {
          name,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({ launchOptions: { executablePath: process.env.CHROMIUM_PATH } }),
            instances: [{ browser: 'chromium' as const }],
          },
        },
      })),
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          environment: 'node',
          maxWorkers: 1,
          testTimeout: 180000,
          hookTimeout: 180000,
        },
      },
    ],
  },
  // In templates, Vue removes white space that holds a line break between two elements and keeps other
  // white space as one space. So a space that shows between inline elements stays on one line
  // (<!-- prettier-ignore -->), and text shown with white-space: pre-wrap is bound with v-text.
  fmt: {
    singleQuote: true,
    semi: true,
    arrowParens: 'avoid',
    printWidth: 100,
    sortPackageJson: false,
    // The pod's own tooling files: npm writes package.json and package-lock.json there, and ESLint reads eslint.config.js.
    ignorePatterns: [
      'pod-template/package.json',
      'pod-template/package-lock.json',
      'pod-template/eslint.config.js',
    ],
  },
  // Types are checked by vue-tsc (the typecheck script): Oxlint's type-aware checks do not read .vue files.
  lint: {
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: { 'vite-plus/prefer-vite-plus-imports': 'error' },
    // The pod template runs on its own Vite, not Vite+.
    overrides: [
      { files: ['pod-template/**'], rules: { 'vite-plus/prefer-vite-plus-imports': 'off' } },
    ],
  },
}));
