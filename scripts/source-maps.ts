// Gathers the source maps of a build for Sentry. scripts/debug-ids.ts says how a build marks the
// bundles a crash report can name. Run as
//
//   node scripts/source-maps.ts <build> <folder>
//
// this copies every marked bundle under <build>, with its source map, to the same path under
// <folder>. It stops when the build has no marked bundle, or when the source map of one is missing
// or belongs to another build. A release runs it on each of its builds and uploads the folders
// with Sentry's CLI (RELEASE.md), which reads the IDs from the files. The bundles without an ID
// stay behind: given them, the CLI would mark them and upload their source maps too.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/** The debug ID a bundle carries: Sentry's plugins end a marked bundle with it. */
export function debugIdOf(code: string): string | null {
  const id = /^\/\/# debugId=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\s*$/im.exec(
    code.slice(-512),
  );
  return id ? id[1].toLowerCase() : null;
}

export interface MarkedBundle {
  /** Where the bundle is in the build, with forward slashes. */
  path: string;
  debugId: string;
}

/** Copies the marked bundles of `build` and their source maps into `folder`, and lists them. */
export function gatherSourceMaps(build: string, folder: string): MarkedBundle[] {
  if (existsSync(folder) && readdirSync(folder).length > 0)
    throw new Error(`${folder} is not empty. Give the source maps a folder of their own.`);
  const found: MarkedBundle[] = [];
  for (const entry of readdirSync(build, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
    const bundle = join(entry.parentPath, entry.name);
    const debugId = debugIdOf(readFileSync(bundle, 'utf8'));
    if (!debugId) continue;
    const path = relative(build, bundle);
    let map: { debug_id?: unknown };
    try {
      map = JSON.parse(readFileSync(bundle + '.map', 'utf8'));
    } catch {
      throw new Error(`${path} carries a debug ID, and ${path}.map is not its source map.`);
    }
    if (typeof map.debug_id !== 'string' || map.debug_id.toLowerCase() !== debugId)
      throw new Error(`${path}.map is the source map of another build of ${path}.`);
    for (const file of [path, path + '.map']) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      copyFileSync(join(build, file), join(folder, file));
    }
    found.push({ path: path.split(sep).join('/'), debugId });
  }
  if (found.length === 0)
    throw new Error(
      `No bundle under ${build} carries a debug ID. Build it first (docs/development.md).`,
    );
  return found.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

if (import.meta.main) {
  const [build, folder] = process.argv.slice(2);
  try {
    if (!build || !folder) throw new Error('Usage: node scripts/source-maps.ts <build> <folder>');
    for (const { path, debugId } of gatherSourceMaps(resolve(build), resolve(folder)))
      console.log(`${debugId}  ${path}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
