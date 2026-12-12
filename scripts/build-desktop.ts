import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCommit } from './build-commit.ts';
import { loadEnvFile } from '../bridge/env.ts';
import { BUNDLED_PACKAGES, desktopLicenses } from './licenses.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const staging = join(root, '.desktop-build');
const app = join(staging, 'app');
const resources = join(staging, 'resources');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const commit = buildCommit(root);
const usesOperatorKey = process.platform !== 'win32';
const env: NodeJS.ProcessEnv = usesOperatorKey ? { ...process.env } : {};
if (usesOperatorKey) loadEnvFile(join(root, '.env'), env);
if (usesOperatorKey && !env.BROWSERPOD_API_KEY?.trim())
  throw new Error(
    'BrowserPod is required. The operator must set BROWSERPOD_API_KEY before building a desktop app; users must not supply their own key.',
  );
rmSync(staging, { recursive: true, force: true });
mkdirSync(app, { recursive: true });
mkdirSync(resources, { recursive: true });
// The metafiles say which packages each bundle holds, for the license notices.
const main = await build({
  absWorkingDir: root,
  entryPoints: [join(root, 'desktop/main.ts')],
  outfile: join(app, 'main.cjs'),
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['electron'],
  target: 'node24',
  sourcemap: true,
  metafile: true,
});
const preload = await build({
  absWorkingDir: root,
  entryPoints: [join(root, 'desktop/preload.ts')],
  outfile: join(app, 'preload.cjs'),
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['electron'],
  target: 'node24',
  metafile: true,
});
const worker = await build({
  absWorkingDir: root,
  entryPoints: [join(root, 'desktop/ai-worker.ts')],
  outfile: join(app, 'ai-worker.mjs'),
  platform: 'node',
  format: 'esm',
  bundle: true,
  banner: {
    js: "import { createRequire as kitCreateRequire } from 'node:module'; const require=kitCreateRequire(import.meta.url);",
  },
  external: ['electron'],
  target: 'node24',
  metafile: true,
});
const keyPreload = await build({
  absWorkingDir: root,
  entryPoints: [join(root, 'desktop/key-preload.ts')],
  outfile: join(app, 'key-preload.cjs'),
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['electron'],
  target: 'node24',
  metafile: true,
});
// The builds' package lists are for the license notices, not for the app.
cpSync(join(root, 'dist'), join(app, 'renderer'), {
  recursive: true,
  filter: source => basename(source) !== BUNDLED_PACKAGES,
});
cpSync(join(root, 'build/icon.png'), join(resources, 'icon.png'));
writeFileSync(
  join(app, 'package.json'),
  JSON.stringify(
    {
      name: 'den-kit',
      version: pkg.version,
      denKitCommit: commit,
      description: pkg.description,
      author: pkg.author,
      license: pkg.license,
      main: 'main.cjs',
      dependencies: {},
    },
    null,
    2,
  ),
);
// Prevent the packager from walking up to the repository's development node_modules.
mkdirSync(join(app, 'node_modules'));

// Shipping the BrowserPod key breaks principle 1 in docs/principles.md.
writeFileSync(
  join(resources, 'operator.json'),
  JSON.stringify({ browserPodKey: env.BROWSERPOD_API_KEY || undefined }),
  { mode: 0o600 },
);
// Help → Licenses (scripts/licenses.ts).
writeFileSync(
  join(resources, 'licenses.html'),
  desktopLicenses({
    root,
    builds: [join(root, 'dist', BUNDLED_PACKAGES), join(root, 'dist/player', BUNDLED_PACKAGES)],
    metafiles: [main.metafile, preload.metafile, worker.metafile, keyPreload.metafile],
  }),
);
console.log('Desktop app and notices built.');
