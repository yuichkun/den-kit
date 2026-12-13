// The open work's playable build (src/work/playable.ts), made from one document of
// it and what the editor has: that document without its text files outside assets/
// (build.json), its compiled sound (nothing soloed), its assets, the player den-kit
// was built with (player/ next to den-kit's page), and, when the work has code parts,
// their build from the workspace (npm run build) while it holds that document's
// files. A part that cannot be made is left out and said so, and an asset whose
// contents are missing or cannot be read is left out and listed; the rest still
// plays. A sound that does not compile, or no player, stops the build. Every file
// goes in through putPlayableFile, so a file from the work that is not in its own
// place, or would take another file's place, stops the build too.
import { serializeDocument } from '../work/persistence.ts';
import {
  PARTS_FOLDER,
  PLAYABLE_FORMAT,
  PLAYABLE_MANIFEST,
  PLAYABLE_VERSION,
  playerFiles,
  PROCESSOR_MODULE,
  PROCESSOR_WASM,
  putPlayableFile,
  type PlayableManifest,
} from '../work/playable.ts';
import type { PlayableBuild } from '../work/work-file.ts';
import { ASSETS, isContent, textFiles } from '../work/files.ts';
import type { PatchDocument } from '../work/schema.ts';
import { assetsOf } from '../work/ui.ts';
import { generate } from '../sound/codegen.ts';
import type { KitSession } from './session.ts';

export async function buildPlayable(
  session: KitSession,
  doc: PatchDocument,
): Promise<{ build: PlayableBuild; notes: string[]; missing: string[] }> {
  const output = session.output.value;
  const notes: string[] = [];
  const missing: string[] = [];
  // Each slot's resident holds its sound, as in the editor; the player sizes them the same from the manifest.
  const assetFrames = await session.soundFramesOf(doc);
  const generated = generate(doc, session.catalog, { assetFrames: (_, path) => assetFrames[path] });
  const artifact = generated.source
    ? await session.compileApart(doc, generated).catch(() => null)
    : null;
  if (!artifact) throw new Error('The sound does not compile; fix it to make a playable build.');
  const base = new URL('player/', location.href);
  const player = await playerFiles(async path => {
    const response = await fetch(new URL(path, base));
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  });
  if (!player) throw new Error('This den-kit has no player to put in a playable build.');
  const build: PlayableBuild = { ...player };
  putPlayableFile(
    build,
    'den-kit',
    PROCESSOR_MODULE,
    new TextEncoder().encode(artifact.moduleSource),
  );
  putPlayableFile(build, 'den-kit', PROCESSOR_WASM, new Uint8Array(artifact.wasm));
  const assets = assetsOf(doc.files);
  for (const [path, file] of Object.entries(doc.files)) {
    const asset = assets[path];
    if (!isContent(file) || !asset) continue;
    // A read that fails counts as missing, as contents that are gone do.
    const bytes = await session.assets.read(asset).catch(() => null);
    if (bytes) putPlayableFile(build, 'asset', path, bytes);
    else missing.push(path);
  }
  let parts = false;
  if (Object.keys(textFiles(doc.files)).some(p => p.startsWith('src/parts/'))) {
    const built = await session.pod?.buildParts(doc).catch(() => null);
    if (built && built !== 'changed') {
      for (const [path, bytes] of Object.entries(built))
        putPlayableFile(build, 'part', PARTS_FOLDER + path, bytes);
      parts = true;
      // The editor shows them from this build too while the workspace does not run them.
      await session.codeParts?.keep(built, session.codeParts.builtFrom(doc), doc.id);
    } else
      notes.push(
        built === 'changed'
          ? 'The code parts are not in the playable build: the project changed while it was made (export again).'
          : 'The code parts are not in the playable build: they could not be built (start the project tools, then export again).',
      );
  }
  const manifest: PlayableManifest = {
    format: PLAYABLE_FORMAT,
    version: PLAYABLE_VERSION,
    output,
    document: JSON.parse(
      serializeDocument({
        ...doc,
        files: Object.fromEntries(
          Object.entries(doc.files).filter(
            ([path, file]) => isContent(file) || path.startsWith(ASSETS),
          ),
        ),
      }),
    ),
    processor: {
      hash: artifact.hash,
      meta: artifact.meta,
      processorName: artifact.processorName,
      sampleRate: artifact.sampleRate,
      assetFrames,
    },
    parts,
  };
  putPlayableFile(
    build,
    'den-kit',
    PLAYABLE_MANIFEST,
    new TextEncoder().encode(JSON.stringify(manifest)),
  );
  return { build, notes, missing };
}
