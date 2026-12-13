// The playable build: static files that play a work without the editor or a
// workspace, carried in the work file's build/ folder (work-file.ts). It holds the
// player (its page at index.html, and its files under player/), build.json (what the
// player reads: the work's document without its text files outside assets/, and the
// compiled sound's description), the compiled sound (processor.js and
// processor.wasm), the work's assets at their paths (under assets/), and the built
// code parts under parts/. The code parts are served from a second origin (the
// player is told where with ?parts=). Each kind of file has its own place, so a file
// from the work never takes the place of the player's or den-kit's own
// (putPlayableFile).
import { readOutput, type OutputSettings } from './output.ts';
import { ASSETS } from './files.ts';
import type { PatchDocument } from './schema.ts';
import type { PlayableBuild } from './work-file.ts';

export const PLAYABLE_FORMAT = 'den-kit/playable';
export const PLAYABLE_VERSION = 1;
/** What the player reads first. */
export const PLAYABLE_MANIFEST = 'build.json';
export const PROCESSOR_MODULE = 'processor.js';
export const PROCESSOR_WASM = 'processor.wasm';
/** The built code parts, served from their own origin. */
export const PARTS_FOLDER = 'parts/';
/** The player's page, the build's own page. */
export const PLAYER_PAGE = 'index.html';
/** The player's own files (vite.player.config.ts puts them here), a folder no file of the work is put in. */
export const PLAYER_FOLDER = 'player/';
/**
 * What a file in a playable build is: den-kit's own (the page, build.json, the compiled sound), the player's,
 * one of the work's assets, or a built code part.
 */
export type PlayableFileKind = 'den-kit' | 'player' | 'asset' | 'part';
const OWN_FILES: ReadonlySet<string> = new Set([
  PLAYER_PAGE,
  PLAYABLE_MANIFEST,
  PROCESSOR_MODULE,
  PROCESSOR_WASM,
]);
const KIND_NAMES: Record<PlayableFileKind, string> = {
  'den-kit': "den-kit's own files",
  player: "the player's files",
  asset: "the work's assets",
  part: 'the built code parts',
};
const IN_PLACE: Record<PlayableFileKind, (path: string) => boolean> = {
  'den-kit': path => OWN_FILES.has(path),
  player: path => path.startsWith(PLAYER_FOLDER),
  asset: path => path.startsWith(ASSETS),
  part: path => path.startsWith(PARTS_FOLDER),
};
// Names joined with "/", without a backslash or a control character, that no reader of the build resolves elsewhere.
export const isPlayablePath = (path: string) =>
  path
    .split('/')
    .every(
      name =>
        name !== '' &&
        name !== '.' &&
        name !== '..' &&
        [...name].every(c => c >= ' ' && c !== '\u007f' && c !== '\\'),
    );
/**
 * Put a file into a playable build at `path`, which must be a plain path in the place of its kind and not taken
 * yet: otherwise nothing is put, and the error says why (the build is not made).
 */
export function putPlayableFile(
  build: PlayableBuild,
  kind: PlayableFileKind,
  path: string,
  bytes: Uint8Array,
): void {
  if (!isPlayablePath(path) || !IN_PLACE[kind](path))
    throw new Error(`${JSON.stringify(path)} is not a place for ${KIND_NAMES[kind]}.`);
  if (Object.hasOwn(build, path)) throw new Error(`Two files would be at ${path}.`);
  build[path] = bytes;
}

/** The player's files, from den-kit's own player/ folder (its build manifest lists them). */
export async function playerFiles(
  read: (path: string) => Promise<Uint8Array | null>,
): Promise<PlayableBuild | null> {
  const manifest = (await read('manifest.json')
    .then(data => data && JSON.parse(new TextDecoder().decode(data)))
    .catch(() => null)) as Record<
    string,
    {
      file: string;
      css?: string[];
      assets?: string[];
      imports?: string[];
      dynamicImports?: string[];
    }
  > | null;
  if (!manifest) return null;
  const paths = new Set<string>(['player.html']);
  // A Set visits newly added imports once, even in a cycle.
  const chunks = new Set(['player.html']);
  for (const key of chunks) {
    const entry = manifest[key];
    if (!entry) return null;
    paths.add(entry.file);
    for (const p of [...(entry.css ?? []), ...(entry.assets ?? [])]) paths.add(p);
    for (const k of [...(entry.imports ?? []), ...(entry.dynamicImports ?? [])]) chunks.add(k);
  }
  const files: PlayableBuild = {};
  for (const path of paths) {
    if (path !== 'player.html' && (!isPlayablePath(path) || !IN_PLACE.player(path))) return null;
    const bytes = await read(path);
    if (!bytes) return null;
    // The player's page is the build's own page.
    if (path === 'player.html') putPlayableFile(files, 'den-kit', PLAYER_PAGE, bytes);
    else putPlayableFile(files, 'player', path, bytes);
  }
  return files;
}

export interface PlayableManifest {
  format: typeof PLAYABLE_FORMAT;
  version: number;
  output?: OutputSettings;
  /**
   * The work's document, for its screen and the parameters' values, without the text files outside
   * assets/: the code parts are in the build as built, and read only the files under assets/.
   */
  document: PatchDocument;
  /** The compiled sound: what the player loads into the audio worklet. */
  processor: {
    hash: string;
    meta: unknown;
    processorName: string;
    sampleRate: number;
    /** The length in frames of each audio asset it was compiled for, by path: the player sizes the same slots. */
    assetFrames?: Record<string, number>;
  };
  /** The build carries the code parts' pages (under parts/). */
  parts: boolean;
}

/** A playable build's manifest as read from build.json, or the reason it cannot be played. */
export function readPlayableManifest(
  value: unknown,
): (PlayableManifest & { output: OutputSettings }) | { error: string } {
  if (!value || typeof value !== 'object') return { error: 'build.json is not an object.' };
  const m = value as Partial<PlayableManifest>;
  if (m.format !== PLAYABLE_FORMAT) return { error: 'This is not a den-kit playable build.' };
  if (m.version !== PLAYABLE_VERSION)
    return {
      error: `This playable build is version ${m.version}; this player plays ${PLAYABLE_VERSION}.`,
    };
  const p = m.processor;
  if (
    !p ||
    typeof p.hash !== 'string' ||
    typeof p.processorName !== 'string' ||
    typeof p.sampleRate !== 'number' ||
    !p.meta
  )
    return { error: 'build.json does not describe the compiled sound.' };
  if (!m.document || typeof m.document !== 'object')
    return { error: 'build.json has no document.' };
  return {
    format: PLAYABLE_FORMAT,
    version: PLAYABLE_VERSION,
    document: m.document,
    output: readOutput(m.output),
    processor: p,
    parts: m.parts === true,
  };
}
