import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCommit } from './build-commit.ts';
import { dataList } from './data-list.ts';
import { esbuildDebugIds } from './debug-ids.ts';
import { crashDsn, crashEnvironment, dataSettings } from '../consent/settings.ts';
import { BUNDLED_PACKAGES, desktopLicenses } from './licenses.ts';
import { buildWorkFiles } from './work-files.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const staging = join(root, '.desktop-build');
const app = join(staging, 'app');
const resources = join(staging, 'resources');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const commit = buildCommit(root);
// Who receives usage data and crash reports (consent/settings.ts). A build that names nobody sends
// nothing; one that names them wrongly stops here, instead of sending nothing without a word.
const {
  KIT_DATA_RECEIVER,
  KIT_DATA_CONTACT,
  KIT_DATA_POLICY,
  KIT_CRASH_REPORTS,
  KIT_CRASH_ENVIRONMENT,
} = process.env;
if (
  KIT_DATA_RECEIVER ||
  KIT_DATA_CONTACT ||
  KIT_DATA_POLICY ||
  KIT_CRASH_REPORTS ||
  KIT_CRASH_ENVIRONMENT
) {
  if (
    !dataSettings({
      receiver: KIT_DATA_RECEIVER,
      contact: KIT_DATA_CONTACT,
      policy: KIT_DATA_POLICY,
    })
  )
    throw new Error(
      'Sending data needs KIT_DATA_RECEIVER (who receives it, as den-kit names them to people), KIT_DATA_CONTACT (an email address for requests about the data) and KIT_DATA_POLICY (the https address of the privacy policy).',
    );
  if (KIT_CRASH_REPORTS && !crashDsn(KIT_CRASH_REPORTS))
    throw new Error(
      'KIT_CRASH_REPORTS must be a Sentry DSN: https://<public key>@<host>/<project number>.',
    );
  // Reports without the name of their environment could not be told apart from another
  // deployment's in the same Sentry project.
  if ((KIT_CRASH_REPORTS || KIT_CRASH_ENVIRONMENT) && !crashEnvironment(KIT_CRASH_ENVIRONMENT))
    throw new Error(
      "Crash reports need KIT_CRASH_REPORTS with KIT_CRASH_ENVIRONMENT, the name of the build's environment in Sentry, such as production: 1 to 64 letters, digits, '.', '_' or '-'.",
    );
  if (KIT_CRASH_ENVIRONMENT && !KIT_CRASH_REPORTS)
    throw new Error(
      'KIT_CRASH_ENVIRONMENT names where crash reports come from: set KIT_CRASH_REPORTS too.',
    );
}
rmSync(staging, { recursive: true, force: true });
mkdirSync(app, { recursive: true });
mkdirSync(resources, { recursive: true });
mkdirSync(join(app, 'work-origin'));
for (const [name, bytes] of Object.entries(await buildWorkFiles()))
  writeFileSync(join(app, 'work-origin', name), bytes);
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
  metafile: true,
  // The main process sends crash reports (desktop/crash-reports.ts).
  ...esbuildDebugIds(),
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
      denKitAppName: 'den-kit',
      denKitDataFolder: 'den-kit',
      denKitAccountApi: process.env.KIT_ACCOUNT_API || undefined,
      denKitWebOrigin: process.env.KIT_WEB_ORIGIN || undefined,
      denKitDataReceiver: KIT_DATA_RECEIVER || undefined,
      denKitDataContact: KIT_DATA_CONTACT || undefined,
      denKitDataPolicy: KIT_DATA_POLICY || undefined,
      denKitDataList: dataList(root),
      denKitCrashReports: KIT_CRASH_REPORTS || undefined,
      denKitCrashEnvironment: KIT_CRASH_ENVIRONMENT || undefined,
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
