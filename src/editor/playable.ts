// Export includes the local player and lists anything it could not include.
// A share uses the server's player and must be complete before upload.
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
import { assetsOf } from '../work/ui.ts';
import { currentAssets, generate } from '../sound/codegen.ts';
import { checkPluginFiles } from '../screen/checks.ts';
import { CompileFailure } from '../sound/compile/compile-client.ts';
import type { KitSession } from './session.ts';
import { shareStep } from './share-step.ts';
import { sharePicture } from './share-picture.ts';

export class BuildError extends Error {}

const stages = {
  sound: { text: 'Reading sound files', ms: 120_000 },
  compile: { text: 'Compiling sound', ms: 300_000 },
  files: { text: 'Reading files', ms: 300_000 },
  // First use can include starting code tools, installing dependencies and starting the builder.
  parts: { text: 'Building code parts', ms: 25 * 60_000 },
  preview: { text: 'Drawing the link preview', ms: 90_000 },
};

export interface PreparationProgress {
  step: number;
  total: number;
  stage: keyof typeof stages;
  text: string;
}

interface Preparation {
  signal: AbortSignal;
  progress(value: PreparationProgress): void;
}

async function localPlayer() {
  const base = new URL('player/', location.href);
  const player = await playerFiles(async path => {
    const response = await fetch(new URL(path, base));
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  });
  if (!player) throw new BuildError('Could not load the player. Reopen den-kit and try again.');
  return player;
}

const patchError = 'The sound could not compile. Check the patch for errors and try again.';

function compileError(cause: unknown) {
  if (cause instanceof CompileFailure) {
    if (cause.kind === 'timeout')
      return cause.issues.some(issue => issue.code === 'compile-timeout')
        ? 'Compiling sound timed out. Check for loops in your codeboxes and try again.'
        : 'Preparing the sound timed out. Check your connection and reopen den-kit to try again.';
    if (cause.kind === 'error') return patchError;
  }
  return 'Could not run the sound compiler. Check your connection and reopen den-kit to try again.';
}

/** The link request and sound file reads can outlast a knob edit or even the open work. */
export function playableSnapshot(session: KitSession) {
  const compiler = session.compiler;
  return {
    doc: session.doc.value,
    compiler,
    sound: compiler.cached(session.generated.value.hash),
  };
}

export type PlayableSnapshot = ReturnType<typeof playableSnapshot>;

export function buildPlayable(
  session: KitSession,
  snapshot: PlayableSnapshot,
): Promise<{ build: PlayableBuild; notes: string[]; missing: string[] }>;
export function buildPlayable(
  session: KitSession,
  snapshot: PlayableSnapshot,
  share: Preparation,
): Promise<{ build: PlayableBuild; cover: Uint8Array }>;
export async function buildPlayable(
  session: KitSession,
  snapshot: PlayableSnapshot,
  share?: Preparation,
) {
  const { doc } = snapshot;
  const output = session.output.value;
  const notes: string[] = [];
  const missing: string[] = [];
  const assetsByPath = assetsOf(doc.files);
  const assets = Object.values(assetsByPath);
  const needsParts = Object.keys(textFiles(doc.files)).some(p => p.startsWith('src/parts/'));
  const steps = [
    'sound',
    'compile',
    ...(assets.length ? ['files'] : []),
    ...(needsParts ? ['parts'] : []),
    'preview',
  ];
  function progress(stage: keyof typeof stages, text = stages[stage].text) {
    share?.signal.throwIfAborted();
    share?.progress({ stage, step: steps.indexOf(stage) + 1, total: steps.length, text });
  }
  async function prepare<T>(stage: keyof typeof stages, run: (signal?: AbortSignal) => Promise<T>) {
    if (!share) return run();
    progress(stage);
    const { text, ms } = stages[stage];
    try {
      return await shareStep(share.signal, ms, run);
    } catch (cause) {
      share.signal.throwIfAborted();
      if (cause instanceof BuildError) throw cause;
      const reason =
        cause instanceof Error && cause.name === 'TimeoutError' ? 'timed out' : 'failed';
      throw new BuildError(`${text} ${reason}. Try again.`);
    }
  }
  const assetFrames = await prepare('sound', signal => session.soundFramesOf(doc, signal));
  const generated = generate(doc, session.catalog, { assetFrames: (_, path) => assetFrames[path] });
  if (!generated.source)
    throw new BuildError(
      generated.issues.some(issue => issue.severity === 'error')
        ? patchError
        : 'There is no sound to compile. Connect a sound to Out and try again.',
    );
  if (share) {
    for (const { slot, path } of currentAssets(doc, session.catalog, generated)) {
      if (slot.kind === 'bytes' && !Object.hasOwn(assetsByPath, path))
        throw new BuildError(
          `A codebox needs "${path}". Add the missing file or fix the path and try again.`,
        );
      if (path && slot.kind !== 'bytes' && !assetFrames[path])
        throw new BuildError(
          `Could not read ${path} as audio. Check the sound file and try again.`,
        );
    }
    const [missingFile] = checkPluginFiles(doc, session.catalog);
    if (missingFile) throw new BuildError(`${missingFile.message} Restore the file and try again.`);
  }
  const artifact = await prepare('compile', async signal => {
    try {
      return await session.compileApart(snapshot, generated, signal);
    } catch (cause) {
      throw new BuildError(compileError(cause), { cause });
    }
  });
  const build: PlayableBuild = share ? {} : await localPlayer();
  putPlayableFile(
    build,
    'den-kit',
    PROCESSOR_MODULE,
    new TextEncoder().encode(artifact.moduleSource),
  );
  putPlayableFile(build, 'den-kit', PROCESSOR_WASM, new Uint8Array(artifact.wasm));
  if (assets.length)
    await prepare('files', async signal => {
      for (const [index, asset] of assets.entries()) {
        signal?.throwIfAborted();
        progress('files', `Reading file ${index + 1} of ${assets.length}`);
        const bytes = await session.assets.read(asset, signal).catch(() => null);
        if (bytes) putPlayableFile(build, 'asset', asset.id, bytes);
        else if (share)
          throw new BuildError(`Could not read ${asset.id}. Check the file and try again.`);
        else missing.push(asset.id);
      }
    });
  let parts = false;
  if (needsParts) {
    await prepare('parts', async signal => {
      const failed = 'Could not build the code parts. Open Code, check for errors and try again.';
      let built;
      try {
        built = await session.pod?.buildParts(doc);
      } catch (cause) {
        if (share) throw new BuildError(failed, { cause });
      }
      signal?.throwIfAborted();
      if (built && built !== 'changed' && (!share || built['index.html']?.byteLength)) {
        for (const [path, bytes] of Object.entries(built))
          putPlayableFile(build, 'part', PARTS_FOLDER + path, bytes);
        parts = true;
        // The editor shows them from this build too while the workspace does not run them.
        await session.codeParts?.keep(built, session.codeParts.builtFrom(doc), doc.id);
      } else if (share) {
        throw new BuildError(
          built === 'changed'
            ? 'The project changed during the build. Try again when the project is ready.'
            : failed,
        );
      } else
        notes.push(
          built === 'changed'
            ? 'The build omits code parts because the project changed while it was made. Try again when the project is ready.'
            : 'The build omits code parts. Start the code tools, check for errors and try again.',
        );
    });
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
  if (!share) return { build, notes, missing };
  const cover = await prepare('preview', signal => sharePicture(session, doc, parts, signal));
  return { build, cover };
}
