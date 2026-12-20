// Package the browser build, the same player as a work export, the work origin
// files and the standalone Fetch handlers of the editor page, the work origins and shares.
// Check the ZIP before recording its digest.
import { deepStrictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { PLAYABLE_VERSION, playerFiles } from '../src/work/playable.ts';
import { readZip, writeZip, type ZipEntry } from '../src/work/zip.ts';
import { webChecksum, webZipName } from './release-publish.ts';
import { buildWorkFiles } from './work-files.ts';

const kit = fileURLToPath(new URL('../', import.meta.url));

/** A Fetch handler bundled from `source`, with its types, at `path` in the ZIP. */
async function handler(source: string, path: string): Promise<ZipEntry[]> {
  const file = join(kit, source);
  const module = await build({
    entryPoints: [file],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    write: false,
  });
  const types = ts.transpileDeclaration(readFileSync(file, 'utf8'), { fileName: file });
  if (types.diagnostics?.length) throw Error(String(types.diagnostics[0].messageText));
  return [
    { path: path + '.js', data: module.outputFiles[0].contents },
    { path: path + '.d.ts', data: Buffer.from(types.outputText) },
  ];
}

function manifest(version: string, files: ZipEntry[]) {
  return {
    format: 'den-kit/web',
    version: 1,
    denKit: version,
    playable: [PLAYABLE_VERSION],
    files: Object.fromEntries(
      files.map(({ path, data }) => [path, createHash('sha256').update(data).digest('hex')]),
    ),
  };
}

export async function packageWeb(web: string, out: string, version: string) {
  const entries: ZipEntry[] = [];
  for (const entry of readdirSync(web, { recursive: true, withFileTypes: true })) {
    // The build's source maps are for Sentry (scripts/debug-ids.ts): they do not ship.
    if (!entry.isFile() || entry.name.endsWith('.map')) continue;
    const file = join(entry.parentPath, entry.name);
    entries.push({
      path: 'web/' + relative(web, file).split(sep).join('/'),
      data: readFileSync(file),
    });
  }
  const byPath = new Map(entries.map(entry => [entry.path, entry.data]));
  const player = await playerFiles(async path => byPath.get('web/player/' + path) ?? null);
  if (!player) throw Error('The web build has no player.');
  for (const [path, data] of Object.entries(player))
    entries.push({ path: 'share-player/' + path, data });
  entries.push(
    ...(await handler('web/answer.ts', 'server/page')),
    ...(await handler('sandbox/share.ts', 'sandbox/share')),
    ...(await handler('sandbox/work.ts', 'sandbox/work')),
  );
  for (const [path, data] of Object.entries(await buildWorkFiles()))
    entries.push({ path: 'work-origin/' + path, data });
  entries.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const data = Buffer.from(JSON.stringify(manifest(version, entries), null, 2) + '\n');
  const zip = writeZip([...entries, { path: 'manifest.json', data }]);
  mkdirSync(out, { recursive: true });
  const name = webZipName(version);
  const path = join(out, name);
  writeFileSync(path, zip);
  const bytes = readFileSync(path);
  const files = readZip(bytes, {
    maxEntries: entries.length + 1,
    maxTotalBytes: bytes.length,
    maxEntryBytes: bytes.length,
  });
  const metadata = files.pop();
  if (metadata?.path !== 'manifest.json') throw Error('The web ZIP has no manifest.');
  const saved = JSON.parse(new TextDecoder().decode(metadata.data));
  deepStrictEqual(saved, manifest(version, files));
  for (const required of [
    'web/index.html',
    'server/page.js',
    'server/page.d.ts',
    'share-player/index.html',
    'sandbox/share.js',
    'sandbox/share.d.ts',
    'sandbox/work.js',
    'sandbox/work.d.ts',
    'work-origin/boot.html',
    'work-origin/boot.js',
    'work-origin/worker.js',
  ])
    if (!saved.files[required]) throw Error('The web ZIP lacks ' + required);
  writeFileSync(path + '.sha256', webChecksum(name, bytes));
  return path;
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync(join(kit, 'package.json'), 'utf8'));
  console.log(await packageWeb(join(kit, 'dist-web'), join(kit, 'release'), version));
}
