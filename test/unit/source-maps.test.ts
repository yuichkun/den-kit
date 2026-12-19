// The code a crash report can name: how a build marks it (scripts/debug-ids.ts), how a release
// gathers its source maps for Sentry (scripts/source-maps.ts), and what a desktop package holds of
// both (scripts/check-desktop-artifacts.ts).
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { build as viteBuild } from 'vite-plus';
import { build as esbuild } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkDebugIds } from '../../scripts/check-desktop-artifacts.ts';
import { esbuildDebugIds, viteDebugIds } from '../../scripts/debug-ids.ts';
import { debugIdOf, gatherSourceMaps } from '../../scripts/source-maps.ts';
import { packApp } from '../helpers/app-archive.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'den-kit-source-maps-'));
  roots.push(dir);
  return dir;
};
function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}
/** The files under a folder, with forward slashes. */
const filesIn = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry =>
      join(entry.parentPath, entry.name)
        .slice(root.length + 1)
        .replaceAll('\\', '/'),
    )
    .sort();

const ID = '0b9a44f0-5e5b-4b5b-9c3a-0e3f7a1d2c4b';
const OTHER = '6f1c5b1e-2a3d-4c4f-8e7a-9b0c1d2e3f4a';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A bundle as a build marks it, and the source map that goes with it. */
const marked = (id = ID) => `"use strict";\nconsole.log("den-kit");\n//# debugId=${id}\n`;
const mapOf = (id = ID) => JSON.stringify({ version: 3, sources: [], mappings: '', debug_id: id });

describe('a build', () => {
  it('marks the chunks of a page, writes their source maps beside them and leaves its workers alone', async () => {
    const root = temp();
    write(root, {
      'worker.js': 'postMessage("from a worker");',
      'main.js': [
        "import Worker from './worker.js?worker';",
        'new Worker().onmessage = event => console.log(event.data);',
      ].join('\n'),
      'index.html': '<script type="module" src="./main.js"></script>',
    });
    await viteBuild({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [viteDebugIds()],
      worker: { format: 'es' },
      build: { outDir: join(root, 'dist'), sourcemap: 'hidden' },
    });
    const dist = join(root, 'dist');
    const [, page] = /src="\/([^"]+)"/.exec(readFileSync(join(dist, 'index.html'), 'utf8'))!;
    const code = readFileSync(join(dist, page), 'utf8');
    const debugId = debugIdOf(code);
    expect(debugId).toMatch(UUID);
    expect(JSON.parse(readFileSync(join(dist, page + '.map'), 'utf8')).debug_id).toBe(debugId);
    expect(code).not.toContain('sourceMappingURL');
    // den-kit names its release when Sentry starts: the build writes none into the code.
    expect(code).not.toContain('SENTRY_RELEASE');
    const worker = filesIn(dist).find(file => /worker-[^/]+\.js$/.test(file))!;
    const workerCode = readFileSync(join(dist, worker), 'utf8');
    expect(workerCode).toContain('from a worker');
    expect(debugIdOf(workerCode)).toBeNull();
    expect(workerCode).not.toContain('_sentryDebugIds');
  });

  it('marks the bundle of a main process, which knows its ID when it runs and stays in strict mode', async () => {
    const root = temp();
    write(root, {
      'main.ts': [
        'const strict = (function (this: unknown) {',
        '  return this === undefined;',
        '})();',
        'const ids = Object.values((globalThis as { _sentryDebugIds?: object })._sentryDebugIds ?? {});',
        'console.log(JSON.stringify({ strict, ids }));',
      ].join('\n'),
    });
    const outfile = join(root, 'out', 'main.cjs');
    await esbuild({
      entryPoints: [join(root, 'main.ts')],
      outfile,
      platform: 'node',
      format: 'cjs',
      bundle: true,
      logLevel: 'silent',
      ...esbuildDebugIds(),
    });
    const code = readFileSync(outfile, 'utf8');
    const debugId = debugIdOf(code);
    expect(debugId).toMatch(UUID);
    expect(JSON.parse(readFileSync(outfile + '.map', 'utf8')).debug_id).toBe(debugId);
    expect(code).not.toContain('SENTRY_RELEASE');
    expect(JSON.parse(execFileSync(process.execPath, [outfile], { encoding: 'utf8' }))).toEqual({
      strict: true,
      ids: [debugId],
    });
  });
});

describe('the source maps of a release', () => {
  it('are the marked bundles of a build with their source maps, at the paths the build has them', () => {
    const build = temp();
    const folder = join(temp(), 'source-maps');
    write(build, {
      'main.cjs': marked(),
      'main.cjs.map': mapOf(),
      'renderer/desktop.html': '<script type="module" src="/assets/page.js"></script>',
      'renderer/assets/page.js': marked(OTHER),
      'renderer/assets/page.js.map': mapOf(OTHER),
      // A worker's bundle: the build wrote its source map and gave it no ID.
      'renderer/assets/worker.js': 'postMessage("from a worker");',
      'renderer/assets/worker.js.map': JSON.stringify({ version: 3, sources: [], mappings: '' }),
    });
    expect(gatherSourceMaps(build, folder)).toEqual([
      { path: 'main.cjs', debugId: ID },
      { path: 'renderer/assets/page.js', debugId: OTHER },
    ]);
    expect(filesIn(folder)).toEqual([
      'main.cjs',
      'main.cjs.map',
      'renderer/assets/page.js',
      'renderer/assets/page.js.map',
    ]);
    for (const file of filesIn(folder))
      expect(readFileSync(join(folder, file)), file).toEqual(readFileSync(join(build, file)));
  });

  it('are not gathered from a build without marks, or with a source map that is not a bundle’s own', () => {
    const gather = (files: Record<string, string>) => {
      const build = temp();
      write(build, files);
      return () => gatherSourceMaps(build, join(temp(), 'source-maps'));
    };
    expect(gather({ 'main.cjs': '"use strict";', 'main.cjs.map': mapOf() })).toThrow(
      'No bundle under',
    );
    expect(gather({ 'main.cjs': marked() })).toThrow('main.cjs.map is not its source map');
    expect(gather({ 'main.cjs': marked(), 'main.cjs.map': 'not a source map' })).toThrow(
      'main.cjs.map is not its source map',
    );
    expect(gather({ 'main.cjs': marked(), 'main.cjs.map': mapOf(OTHER) })).toThrow(
      'the source map of another build',
    );
  });

  it('get a folder of their own', () => {
    const build = temp();
    const folder = temp();
    write(build, { 'main.cjs': marked(), 'main.cjs.map': mapOf() });
    write(folder, { 'left.js.map': mapOf(OTHER) });
    expect(() => gatherSourceMaps(build, folder)).toThrow('is not empty');
    expect(filesIn(folder)).toEqual(['left.js.map']);
  });
});

describe('a desktop package', () => {
  it.each(['den-kit.app/Contents/Resources', 'win-unpacked/resources'])(
    'in %s carries the debug IDs of its own code, in strict mode, without source maps',
    async layout => {
      const app = {
        'main.cjs': marked(),
        'renderer/desktop.html':
          '<!doctype html><script type="module" crossorigin src="/assets/page.js"></script>',
        'renderer/assets/page.js': marked(OTHER),
        // A worker's bundle, which carries no ID.
        'renderer/assets/worker.js': 'postMessage("from a worker");',
      };
      const check = async (files: Record<string, string>) => {
        const root = temp();
        const resources = join(root, layout);
        write(join(root, 'app'), files);
        mkdirSync(resources, { recursive: true });
        await packApp(join(root, 'app'), join(resources, 'app.asar'));
        return () => checkDebugIds(resources);
      };
      expect(await check(app)).not.toThrow();
      expect(await check({ ...app, 'main.cjs.map': mapOf() })).toThrow('source maps');
      expect(await check({ ...app, 'main.cjs': marked().replace('"use strict";\n', '') })).toThrow(
        'strict mode',
      );
      expect(await check({ ...app, 'main.cjs': '"use strict";\nconsole.log("den-kit");' })).toThrow(
        'main.cjs carries no debug ID',
      );
      expect(await check({ ...app, 'renderer/assets/page.js': 'console.log("den-kit");' })).toThrow(
        'renderer/assets/page.js carries no debug ID',
      );
      expect(await check({ ...app, 'renderer/desktop.html': '<!doctype html>' })).toThrow(
        'loads no script',
      );
    },
  );
});
