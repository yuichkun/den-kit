// `vp run doctor`: checks the local setup step by step and says how to fix each problem.
// Only --deep contacts the configured development AI provider. Its report omits provider output.
import { findPackageJSON } from 'node:module';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadEnvFile } from '../bridge/env.ts';
import { inNodeRange } from './node-range.ts';

const deep = process.argv.includes('--deep');
type Status = 'PASS' | 'WARN' | 'FAIL' | 'SKIP';
const kit = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
loadEnvFile(join(kit, '.env'));
const results: Array<{ status: Status; name: string; detail: string; fix?: string }> = [];
const report = (status: Status, name: string, detail: string, fix?: string) => {
  results.push({ status, name, detail, fix });
};
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

// 1. Node, in the range of package.json engines
const nodeRange = json(join(kit, 'package.json')).engines.node as string;
if (inNodeRange(process.versions.node, nodeRange))
  report('PASS', 'Node.js', `v${process.versions.node}`);
else
  report(
    'FAIL',
    'Node.js',
    `v${process.versions.node}`,
    `Install Node ${nodeRange} (package.json engines), such as the version in .node-version.`,
  );

// 2. Dependencies
const pinned = json(join(kit, 'package.json')).dependencies as Record<string, string>;
const core = join(kit, 'node_modules/@unworklet/core/package.json');
if (!existsSync(core))
  report(
    'FAIL',
    'den-kit dependencies',
    'missing node_modules at the repo root',
    'Run `vp install --frozen-lockfile` in the den-kit repo root.',
  );
else {
  const v = json(core).version;
  report(
    v === pinned['@unworklet/core'] ? 'PASS' : 'FAIL',
    '@unworklet/core',
    v,
    v === pinned['@unworklet/core']
      ? undefined
      : `den-kit is pinned to unworklet ${pinned['@unworklet/core']}: run \`vp install --frozen-lockfile\` at the repo root.`,
  );
}
try {
  const denEntry = fileURLToPath(import.meta.resolve('@denaudio/den'));
  const denPackage = json(join(dirname(denEntry), '..', 'package.json'));
  report(
    denPackage.version === pinned['@denaudio/den'] ? 'PASS' : 'FAIL',
    '@denaudio/den',
    denPackage.version,
    'Run `vp install --frozen-lockfile` in the den-kit repo root.',
  );
  const ownCore = realpathSync(findPackageJSON('@unworklet/core', import.meta.url)!);
  const denCore = realpathSync(
    findPackageJSON('@unworklet/core', import.meta.resolve('@denaudio/den'))!,
  );
  report(
    ownCore === denCore ? 'PASS' : 'FAIL',
    'single @unworklet/core',
    ownCore === denCore
      ? 'den and den-kit resolve the same installed module'
      : 'den and den-kit resolve different copies',
    'Run `vp install --frozen-lockfile` in the den-kit repo root.',
  );
} catch {
  report(
    'FAIL',
    '@denaudio/den',
    'the npm package or its core dependency is missing',
    'Run `vp install --frozen-lockfile` in the den-kit repo root.',
  );
}
for (const [name, path] of [
  ['vue', 'node_modules/vue/package.json'],
  ['@vue-flow/core', 'node_modules/@vue-flow/core/package.json'],
  ['vite-plus', 'node_modules/vite-plus/package.json'],
] as const) {
  report(
    existsSync(join(kit, path)) ? 'PASS' : 'FAIL',
    name,
    existsSync(join(kit, path)) ? json(join(kit, path)).version : 'not installed',
    'Run `vp install --frozen-lockfile` from the repo root.',
  );
}

// 3. Ports (editor and local bridge)
const portFree = (port: number) =>
  new Promise<boolean>(resolve => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
for (const [name, env, fallback] of [
  ['editor port', 'KIT_PORT', 5180],
  ['local bridge port', 'KIT_BRIDGE_PORT', 5181],
] as const) {
  const port = Number(process.env[env] ?? fallback);
  const free = await portFree(port);
  report(
    free ? 'PASS' : 'WARN',
    `${name} ${port}`,
    free ? 'free' : 'in use',
    free ? undefined : `Another dev may be running; stop it or set ${env}.`,
  );
}

if (deep) {
  try {
    const { checkDevelopmentAI } = await import('./doctor-ai.ts');
    await checkDevelopmentAI(process.env, report);
  } catch {
    report(
      'FAIL',
      'AI diagnostics',
      'The connection check could not run.',
      'Check dependencies, development AI settings and temporary storage.',
    );
  }
}

const width = Math.max(...results.map(r => r.name.length));
for (const r of results)
  console.log(
    `${r.status.padEnd(4)}  ${r.name.padEnd(width)}  ${r.detail}${r.fix && r.status !== 'PASS' ? `\n      → ${r.fix}` : ''}`,
  );
const failed = results.filter(r => r.status === 'FAIL').length;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
try {
  mkdirSync(join(kit, '.logs'), { recursive: true });
  writeFileSync(
    join(kit, '.logs', `doctor-${stamp}.json`),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        deep,
        node: process.versions.node,
        platform: `${process.platform}-${process.arch}`,
        results,
      },
      null,
      1,
    ),
  );
} catch {
  /* the report is optional */
}
console.log(
  failed ? `\n${failed} problem(s) to fix.` : '\nAll checks passed. Start with `vp run dev`.',
);
process.exit(failed ? 1 : 0);
