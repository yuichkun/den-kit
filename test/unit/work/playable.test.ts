// What the player reads first (build.json): a playable build is checked before it plays. Each
// kind of file has its own place in the build, and no file takes another's.
import { describe, expect, it } from 'vite-plus/test';
import {
  PARTS_FOLDER,
  PLAYABLE_FORMAT,
  PLAYER_FOLDER,
  PLAYER_PAGE,
  playerFiles,
  putPlayableFile,
  readPlayableManifest,
  type PlayableFileKind,
} from '../../../src/work/playable.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import type { PlayableBuild } from '../../../src/work/work-file.ts';

const processor = { hash: 'h', meta: {}, processorName: 'p', sampleRate: 48000 };

it('refuses a player with a missing import or a file outside its folder', async () => {
  for (const entry of [
    { file: 'player/main.js', imports: ['missing'] },
    { file: 'player/main.js', assets: ['player/../build.json'] },
    { file: 'assets/main.js' },
  ]) {
    const metadata = new TextEncoder().encode(JSON.stringify({ 'player.html': entry }));
    expect(
      await playerFiles(async path => (path === 'manifest.json' ? metadata : new Uint8Array())),
    ).toBeNull();
  }
});

describe('a playable build’s manifest', () => {
  it('is read when it is one, and refused with a reason otherwise', () => {
    const document = emptyDocument('A');
    expect(
      readPlayableManifest({
        format: PLAYABLE_FORMAT,
        version: 1,
        document,
        processor,
        parts: true,
      }),
    ).toMatchObject({ document, processor, parts: true });
    expect(readPlayableManifest({ format: 'something else' })).toEqual({
      error: 'This is not a den-kit playable build.',
    });
    expect(
      readPlayableManifest({ format: PLAYABLE_FORMAT, version: 2, document, processor }),
    ).toEqual({
      error: 'This playable build is version 2; this player plays 1.',
    });
    expect(readPlayableManifest({ format: PLAYABLE_FORMAT, version: 1, document })).toMatchObject({
      error: expect.stringMatching(/compiled sound/),
    });
    for (const output of [
      undefined,
      null,
      { clip: false },
      { clip: true, mute: 0 },
      { clip: false, mute: false },
    ]) {
      const manifest = readPlayableManifest({
        format: PLAYABLE_FORMAT,
        version: 1,
        document,
        processor,
        output,
      });
      expect(manifest).toMatchObject({
        output: output?.mute === false ? output : { clip: true, mute: true },
      });
    }
    expect(readPlayableManifest(null)).toMatchObject({ error: expect.any(String) });
  });
});

describe('a file put into a playable build', () => {
  const bytes = new Uint8Array([1]);
  it('goes in at a plain path in the place of its kind', () => {
    const build: PlayableBuild = {};
    putPlayableFile(build, 'den-kit', PLAYER_PAGE, bytes);
    putPlayableFile(build, 'den-kit', 'build.json', bytes);
    putPlayableFile(build, 'player', `${PLAYER_FOLDER}player-x.js`, bytes);
    putPlayableFile(build, 'asset', 'assets/player-x.js', bytes);
    putPlayableFile(build, 'part', `${PARTS_FOLDER}index.html`, bytes);
    expect(Object.keys(build)).toEqual([
      'index.html',
      'build.json',
      'player/player-x.js',
      'assets/player-x.js',
      'parts/index.html',
    ]);
  });
  it('never takes the place of another file, and nothing else goes in', () => {
    const build: PlayableBuild = { [`${PLAYER_FOLDER}player-x.js`]: bytes };
    const refused: [PlayableFileKind, string][] = [
      ['player', `${PLAYER_FOLDER}player-x.js`],
      // Outside the place of its kind.
      ['asset', `${PLAYER_FOLDER}player-x.js`],
      ['asset', 'index.html'],
      ['asset', 'build.json'],
      ['part', 'index.html'],
      ['den-kit', 'assets/a.js'],
      ['player', 'assets/player-x.js'],
      // Not a plain path.
      ['part', `${PARTS_FOLDER}../index.html`],
      ['part', `${PARTS_FOLDER}a/../../index.html`],
      ['asset', 'assets/./a.js'],
      ['asset', 'assets//a.js'],
      ['asset', 'assets/a\\..\\..\\index.html'],
      ['part', `${PARTS_FOLDER}a\n`],
      ['asset', '/assets/a.js'],
    ];
    for (const [kind, path] of refused)
      expect(() => putPlayableFile(build, kind, path, new Uint8Array([2])), path).toThrow();
    expect(build).toEqual({ [`${PLAYER_FOLDER}player-x.js`]: bytes });
  });
});
